// Phase 14, the model gateway: local unless you chose a hosted model for the task; personal tasks only at the level
// "everything"; the month's cap is checked against the call's largest cost before it starts; a failed or keyless call
// runs locally; every call is recorded, a hosted one with the exact text sent; resume writing's own process reaches
// the same gateway through the Ollama stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {deps, modelChat, modelNotice, modelRoutes, spentThisMonth, useModels, withModel} from '../../apps/server/src/models.ts';
import {background} from '../../apps/server/src/model-queue.ts';

test('Model gateway: routing, privacy level, cap, fallback, log, and the resume stand-in', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); modelRoutes(app, store);
  const saved = {...deps}, sent: any[] = [], ollamaBodies: any[] = [];
  let cloudFails = false;
  deps.key = () => 'sk_test';
  deps.fetch = (async (_u: string, i?: RequestInit) => { const b = JSON.parse(String(i!.body)); sent.push(b);
    if (cloudFails) return new Response('busy', {status: 503});
    return Response.json({choices: [{message: {content: '```json\n{"ok":"cloud"}\n```'}}], usage: {prompt_tokens: 1000, completion_tokens: 200}}); }) as any;
  const ollama = createServer((req, res) => { let body = ''; req.on('data', c => body += c); req.on('end', () => {
    if (req.url === '/api/tags') return void res.end('{"models":[]}');
    ollamaBodies.push(JSON.parse(body));
    res.end(JSON.stringify({message: {role: 'assistant', content: `local:${JSON.parse(body).messages[0].content.slice(0, 5)}`}}));
  }); });
  await new Promise<void>(r => ollama.listen(0, '127.0.0.1', r)); deps.ollama = () => `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  const put = (b: object) => app.inject({method: 'PUT', url: '/api/v1/models', payload: b});
  const local = async () => '{"ok":"local"}';
  try {
    assert.equal(await modelChat('brief', 'Acme posting', local, {json: true}), '{"ok":"local"}', 'default: your Mac');
    await put({task: 'brief', model: 'anthropic/claude-haiku-5.5'});
    assert.equal(await modelChat('brief', 'Acme posting', local, {json: true}), '{"ok":"local"}', 'chosen, but the level is off');
    await put({level: 'public'});
    assert.equal(await modelChat('brief', 'Acme posting', local, {json: true}), '{"ok":"cloud"}', 'public text may go; the fences are stripped');
    assert.equal(sent.at(-1).model, 'anthropic/claude-haiku-5.5');
    await put({task: 'cover', model: 'anthropic/claude-sonnet-5.5'});
    assert.equal(await modelChat('cover', 'Your facts', local), '{"ok":"local"}', 'a letter holds your facts: not at "public"');
    await put({cap: 0.001});
    assert.equal(await modelChat('brief', 'Acme posting, over the cap', local), '{"ok":"local"}', 'its largest cost would pass the cap');
    await put({cap: 50});
    // A "top up" notice as the reply, with no tokens used, is a failed call.
    const real = deps.fetch; deps.fetch = (async () => Response.json({choices: [{message: {content: 'The account behind this API key doesn\'t have enough credits.'}}], usage: {prompt_tokens: 0, completion_tokens: 0}})) as any;
    assert.equal(await modelChat('brief', 'Acme posting, no credits', local), '{"ok":"local"}', 'no credits: runs locally');
    deps.fetch = real; cloudFails = true;
    assert.equal(await modelChat('brief', 'Acme posting, busy', local), '{"ok":"local"}', 'a failed hosted call runs locally');
    assert.equal((await put({task: 'brief', model: 'made/up-model'})).statusCode, 400, 'only models with a known price');
    const m = (await app.inject({url: '/api/v1/models'})).json();
    assert.equal(m.spent.toFixed(4), (1000 * 0.075 / 1e6 + 200 * 0.375 / 1e6).toFixed(4), 'cost from the reported usage');
    // Each refused hosted attempt is its own row (costing nothing): the chosen model, then its backup (Haiku's is GPT-6
    // Luna), then the local run that replaced them. A refusal keeps the provider's words.
    assert.deepEqual(m.recent.map((c: any) => c.note || c.provider).slice(0, 8), ['hosted call failed (the hosted model answered 503); ran locally',
      'refused: status 503: busy', 'refused: status 503: busy',
      "hosted call failed (no answer: The account behind this API key doesn't have enough credits.); ran locally", 'refused: no tokens used', 'refused: no tokens used',
      "this month's cap of $0.001 would be passed", 'this task sends your facts or answers; the level is public text only']);
    const cloud = m.recent.find((c: any) => c.provider === 'cloud' && !c.note);
    assert.equal((await app.inject({url: `/api/v1/models/calls/${cloud.id}`})).json().sent, 'Acme posting', 'exactly what was sent');
    // A lost answer (the connection dropped after sending) stays counted at its largest cost; the call ran locally.
    const before = spentThisMonth(store), kept = deps.fetch;
    deps.fetch = (async () => { throw new Error('socket hang up'); }) as any;
    assert.equal(await modelChat('brief', 'Acme posting, connection lost', local), '{"ok":"local"}');
    const lost = db.prepare("SELECT cost_usd c, note FROM model_calls WHERE provider='cloud' ORDER BY at DESC, rowid DESC LIMIT 1").get() as any;
    assert.ok(lost.c > 0 && spentThisMonth(store) > before, 'still counted against the cap');
    assert.match(lost.note, /answer lost .*counted at its largest cost/);
    // A benchmark never accepts a local answer in place of the hosted model's.
    await assert.rejects(withModel('brief', 'anthropic/claude-haiku-5.5', () => modelChat('brief', 'Acme posting', local)), /didn't reach the hosted model/);
    deps.fetch = kept;
    // The benchmark gate: a task that sends your facts waits for its model to pass, even at the level "everything".
    cloudFails = false; await put({level: 'everything'});
    assert.equal(await modelChat('cover', 'Your facts', local), '{"ok":"local"}', 'not benchmarked yet');
    assert.match((await app.inject({url: '/api/v1/models'})).json().recent[0].note, /hasn't passed the writing benchmark/);
    db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('model_bench', ?)").run(JSON.stringify({'writing|anthropic/claude-sonnet-5.5': {passed: true, at: 1}}));
    assert.equal(await modelChat('cover', 'Your facts', local, {json: true}), '{"ok":"cloud"}', 'passed: it may go');
    await put({level: 'public'});
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/models/bench', payload: {kind: 'answers', model: 'anthropic/claude-haiku-5.5'}})).statusCode, 409, 'the bench sends your facts: level everything first');
    await put({level: 'everything'});
    const bench = await app.inject({method: 'POST', url: '/api/v1/models/bench', payload: {kind: 'answers', model: 'anthropic/claude-haiku-5.5'}});
    assert.deepEqual([bench.statusCode, bench.json().passed, bench.json().cases], [200, false, 0], 'runs on a copy; nothing answered yet, so nothing to beat the rules with');
    // With one answered question, the run keeps it: your answer, the rules' pick and the model's (here it asked you).
    db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES ('pa1','which shift do you prefer','Which shift do you prefer?','Day','user',1,1)").run();
    store.enqueue('import', 'manual', 'j', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python.'});
    await new Worker(store).run(store.claim('t')!);
    store.event(store.jobs()[0].id, 'form_schema', {fields: [{id: 'q1', label: 'Which shift do you prefer?', type: 'select', options: ['Day', 'Night'], required: true}]});
    const b2 = (await app.inject({method: 'POST', url: '/api/v1/models/bench', payload: {kind: 'answers', model: 'anthropic/claude-haiku-5.5'}})).json();
    assert.deepEqual(b2.questions.map((q: any) => [q.label, q.yours, q.model]), [['Which shift do you prefer?', 'Day', null]]);
    assert.equal((await app.inject({url: '/api/v1/models'})).json().benchQuestions[0].questions.length, 1, 'shown in Settings');
    await put({level: 'public'});
    // Resume writing's process talks to the stand-in: same queue, same choice (local here).
    assert.deepEqual((await app.inject({url: '/api/v1/model-proxy/api/tags'})).json(), {models: []});
    const r = (await app.inject({method: 'POST', url: '/api/v1/model-proxy/api/chat', payload: {model: 'qwen3:14b', messages: [{role: 'user', content: 'Rewrite this bullet'}]}})).json();
    assert.equal(r.message.content, 'local:Rewri');
    // Same context size and keep-alive as every other local call, so Ollama never reloads the model between them.
    assert.deepEqual([ollamaBodies.at(-1).options.num_ctx, ollamaBodies.at(-1).keep_alive], [16384, '5m']);
    assert.equal((db.prepare("SELECT task FROM model_calls ORDER BY at DESC, rowid DESC LIMIT 1").get() as any).task, 'resume');
  } finally { Object.assign(deps, saved); useModels(null); ollama.close(); await app.close(); db.close(); }
});

test('The answers bar: judged on the questions the rules leave open; more right than wrong, never wrong while sure', async () => {
  const {answersBar} = await import('../../apps/server/src/models.ts');
  const q = (yours: string, rules: string | null, model: string | null, sure = 0.5) => ({yours, rules, model, sure});
  // Haiku's run, in short: its misses were on questions the rules answer, or low-confidence.
  const haiku = [q('Yes', 'Yes', 'Yes', 0.97), q('1-3', null, null), q('Graduate', 'Graduate', '1-3', 0.6), q('Computer Science', null, 'Computer Science', 0.7),
    q('Not at a hedge fund', null, 'Not at a hedge fund', 0.95), q('Seattle', 'San Francisco', 'Any office', 0.8)];
  assert.deepEqual(answersBar(haiku), {passed: true, open: {cases: 3, right: 2, wrong: 0, sureWrong: 0, asks: 1}});
  assert.equal(answersBar([...haiku, q('No', null, 'Yes', 0.92)]).passed, false, 'one sure wrong answer on an open question fails it');
  assert.equal(answersBar([q('A', null, 'B', 0.3), q('C', null, 'C', 0.4)]).passed, false, 'not more right than wrong');
  assert.equal(answersBar([q('A', 'A', 'A', 1)]).passed, false, 'nothing the rules leave open: nothing to add');
});

test('modelChat: the same call while one runs is joined, not asked twice; and KB files are re-read when they change', async () => {
  const {modelChat} = await import('../../apps/server/src/models.ts');
  let calls = 0; const slow = async () => { calls++; await new Promise(r => setTimeout(r, 30)); return 'ok'; };
  const [a, b, c] = await Promise.all([modelChat('cover', 'same', slow), modelChat('cover', 'same', slow), modelChat('cover', 'other', slow)]);
  assert.deepEqual([a, b, c, calls], ['ok', 'ok', 'ok', 2]);
  await modelChat('cover', 'same', slow); assert.equal(calls, 3, 'a finished call is not reused');
  const {kbText, KB} = await import('../../apps/server/src/studio.ts'), {writeFileSync, rmSync} = await import('node:fs'), {join} = await import('node:path');
  const name = `.kb-test-${process.pid}.txt`;
  try { writeFileSync(join(KB, name), 'one'); assert.equal(kbText(name), 'one'); writeFileSync(join(KB, name), 'second'); assert.equal(kbText(name), 'second'); }
  finally { rmSync(join(KB, name), {force: true}); }
});

test('Hosted calls: the stable parts of a prompt go as blocks marked for the prompt cache, and cached tokens are counted', async () => {
  const {CACHE_BREAK} = await import('../../apps/server/src/models.ts');
  const db = database(':memory:'), store = new Store(db), app = Fastify(); modelRoutes(app, store);
  const saved = {...deps}, sent: any[] = [];
  deps.key = () => 'sk_test';
  deps.fetch = (async (_u: string, i?: RequestInit) => { sent.push(JSON.parse(String(i!.body)));
    return Response.json({choices: [{message: {content: reply}}], usage: {prompt_tokens: 16, completion_tokens: 100, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0}}); }) as any;
  let reply = '{"ok":"cloud"}';
  try {
    await app.inject({method: 'PUT', url: '/api/v1/models', payload: {level: 'public'}});
    await app.inject({method: 'PUT', url: '/api/v1/models', payload: {task: 'brief', model: 'anthropic/claude-sonnet-5.5'}});
    let localSaw = '';
    assert.equal(await modelChat('brief', `About you\n\n${CACHE_BREAK}The posting\n\n${CACHE_BREAK}The ask`, async () => { localSaw = 'called'; return ''; }, {json: true}), '{"ok":"cloud"}');
    assert.deepEqual(sent[0].messages[0].content, [
      {type: 'text', text: 'About you\n\n', cache_control: {type: 'ephemeral'}}, {type: 'text', text: 'The posting\n\n', cache_control: {type: 'ephemeral'}}, {type: 'text', text: 'The ask'}]);
    const row = db.prepare("SELECT cost_usd c, tokens_in t, note, sent FROM model_calls WHERE provider='cloud'").get() as any;
    assert.equal(row.c.toFixed(7), ((16 + 0.1 * 3000) * 1.5 / 1e6 + 100 * 7.5 / 1e6).toFixed(7), 'cache reads at a tenth of the input price');
    assert.deepEqual([row.t, row.note, row.sent], [3016, 'cache: 3000 read, 0 written', 'About you\n\nThe posting\n\nThe ask'], 'the log keeps the text without marks');
    assert.equal(sent[0].response_format, undefined, 'no JSON option with cached parts: it stopped the cache being read');
    await modelChat('brief', 'One part only', async () => '', {json: true});
    assert.equal(sent[1].messages[0].content, 'One part only', 'an unmarked prompt is sent as plain text, as before');
    assert.deepEqual(sent[1].response_format, {type: 'json_object'});
    reply = 'Here is the JSON:\n{"ok":"wrapped"}\nDone.';
    assert.equal(await modelChat('brief', `Part${CACHE_BREAK}Ask`, async () => '', {json: true}), '{"ok":"wrapped"}', 'a line around the object is dropped');
    assert.equal(localSaw, '');
  } finally { Object.assign(deps, saved); useModels(null); await app.close(); db.close(); }
});

// thinking models answer only with reasoning off; a refusal keeps the provider's words; a failed model tries its
// backup hosted model before your Mac; Haiku 5.5 gets plain text (cache marks made it bill 4,000 tokens for a few lines).
test('Hosted calls: reasoning off, refusal text kept, backup model before local, Haiku without cache marks', async () => {
  const {CACHE_BREAK} = await import('../../apps/server/src/models.ts');
  const db = database(':memory:'), store = new Store(db), app = Fastify(); modelRoutes(app, store);
  const saved = {...deps}, sent: any[] = [], refuse = new Set<string>();
  deps.key = () => 'sk_test';
  deps.fetch = (async (_u: string, i?: RequestInit) => { const b = JSON.parse(String(i!.body)); sent.push(b);
    if (refuse.has(b.model)) return Response.json({error: {message: 'The model exhausted its output token limit'}}, {status: 400});
    return Response.json({choices: [{message: {content: `from ${b.model}`}}], usage: {prompt_tokens: 10, completion_tokens: 5}}); }) as any;
  try {
    await app.inject({method: 'PUT', url: '/api/v1/models', payload: {level: 'public'}});
    await app.inject({method: 'PUT', url: '/api/v1/models', payload: {task: 'brief', model: 'qwen/qwen4-35b-a3b'}});
    let local = 0; const onMac = async () => { local++; return 'from your Mac'; };
    assert.equal(await modelChat('brief', 'Acme', onMac), 'from qwen/qwen4-35b-a3b');
    assert.equal(sent[0].reasoning_effort, 'none', 'reasoning off on every hosted call');
    refuse.add('qwen/qwen4-35b-a3b');
    assert.equal(await modelChat('brief', 'Acme 2', onMac), 'from openai/gpt-6-luna', 'the backup answers before your Mac');
    const note = (db.prepare("SELECT note FROM model_calls WHERE model='qwen/qwen4-35b-a3b' AND note LIKE 'refused%'").get() as any).note;
    assert.match(note, /refused: status 400: .*exhausted its output token limit/, "the provider's reason is kept");
    refuse.add('openai/gpt-6-luna');
    assert.equal(await modelChat('brief', 'Acme 3', onMac), 'from your Mac', 'both hosted models failed: your Mac');
    assert.equal(local, 1);
    await app.inject({method: 'PUT', url: '/api/v1/models', payload: {task: 'brief', model: 'anthropic/claude-haiku-5.5'}});
    sent.length = 0;
    await modelChat('brief', `About you${CACHE_BREAK}The ask`, onMac);
    assert.equal(sent[0].messages[0].content, 'About youThe ask', 'Haiku gets one plain block');
    // A benchmark never uses the backup: it must measure the model under test.
    refuse.add('anthropic/claude-haiku-5.5'); sent.length = 0;
    await assert.rejects(withModel('brief', 'anthropic/claude-haiku-5.5', () => modelChat('brief', 'bench', onMac)));
    assert.deepEqual(sent.map(b => b.model), ['anthropic/claude-haiku-5.5']);
  } finally { Object.assign(deps, saved); useModels(null); await app.close(); db.close(); }
});

// cost controls: the same answers prompt within 7 days is reused free (writing always asks fresh); background work
// stops going hosted for the day at a fifth of the cap; past 20 hosted calls for one job in an hour it runs on your Mac;
// Today says so at 80% of the cap.
test('Cost controls: reused answers, the daily background limit, the loop guard and the 80% notice', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); modelRoutes(app, store);
  const saved = {...deps}; let hosted = 0;
  deps.key = () => 'sk_test';
  deps.fetch = (async () => { hosted++; return Response.json({choices: [{message: {content: `answer ${hosted}`}}], usage: {prompt_tokens: 10, completion_tokens: 5}}); }) as any;
  const put = (b: object) => app.inject({method: 'PUT', url: '/api/v1/models', payload: b});
  const onMac = async () => 'from your Mac';
  try {
    await put({level: 'public', cap: 10}); await put({task: 'brief', model: 'openai/gpt-6-luna'}); await put({task: 'idea', model: 'openai/gpt-6-luna'});
    assert.equal(await modelChat('brief', 'Acme brief', onMac), 'answer 1');
    assert.equal(await modelChat('brief', 'Acme brief', onMac), 'answer 1', 'the same prompt is reused');
    assert.equal(hosted, 1);
    assert.equal(await modelChat('brief', 'Acme brief, posting changed', onMac), 'answer 2', 'a changed prompt asks again');
    await modelChat('idea', 'Same idea', onMac); await modelChat('idea', 'Same idea', onMac);
    assert.equal(hosted, 4, 'writing-type tasks always ask fresh');
    // The daily limit: $2 of a $10 cap spent today stops background work going hosted; what you press still goes.
    db.prepare("INSERT INTO model_calls (id,at,task,provider,model,chars_in,cost_usd) VALUES ('spent',?,'brief','cloud','x',1,2)").run(Date.now());
    assert.equal(await background('Writing a brief', () => modelChat('idea', 'Background idea', onMac)), 'from your Mac');
    assert.equal(await modelChat('idea', 'Pressed idea', onMac), 'answer 5');
    db.prepare("DELETE FROM model_calls WHERE id='spent'").run();
    // The loop guard: 20 hosted calls for one job in the last hour.
    for (let i = 0; i < 20; i++) db.prepare("INSERT INTO model_calls (id,at,task,provider,model,chars_in,job_id) VALUES (?,?,'idea','cloud','x',1,'job-1')").run('l' + i, Date.now());
    assert.equal(await background('Looping', () => modelChat('idea', 'Loop', onMac), 'job-1'), 'from your Mac');
    assert.match((db.prepare("SELECT note FROM model_calls WHERE provider='local' ORDER BY at DESC, rowid DESC LIMIT 1").get() as any).note, /more than 20 hosted calls for this job/);
    assert.equal(modelNotice(store), null);
    db.prepare("INSERT INTO model_calls (id,at,task,provider,model,chars_in,cost_usd) VALUES ('big',?,'brief','cloud','x',1,8.5)").run(Date.now());
    assert.match(modelNotice(store)!, /used \$8\.5\d of this month's \$10 cap/);
  } finally { Object.assign(deps, saved); useModels(null); await app.close(); db.close(); }
});

test('Writing benchmarks use jobs from three different companies', async () => {
  const {benchJobs} = await import('../../apps/server/src/models.ts');
  const desc = 'A full posting. '.repeat(40);
  const jobs = [['a', 'Acme'], ['b', 'acme '], ['c', 'Beta'], ['d', 'Gamma'], ['e', 'Delta']].map(([id, company]) => ({id, company, description: desc, userState: 'seen'}));
  assert.deepEqual(benchJobs({jobs: () => jobs} as any).map((j: any) => j.id), ['a', 'c', 'd']);
});
