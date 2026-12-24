// Steady applying phase 5 (docs/archive/STEADY-APPLYING.md): the flip card shows only what you haven't approved before
// (bullets reworded from their approved wording, a letter, new answers), and one press approves what it showed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {cover} from '../../apps/server/src/cover.ts';
import {flipRoutes, reworded} from '../../apps/server/src/flip.ts';
import {kbJson} from '../../apps/server/src/studio.ts';

test('reworded: a bullet in its approved wording is not shown; a reworded one is, beside the approved one', () => {
  const fact = (kbJson('facts.json').facts as any[]).find(f => f.bullets?.length), approved = String(fact.bullets[0].text || fact.bullets[0]);
  const tex = `\\item ${approved} % f:${fact.id}\n\\item Rebuilt it all in \\textbf{Rust} overnight. % f:${fact.id}\n\\item Text with no approved wording. % f:not.a.fact\n`;
  const r = reworded(tex);
  assert.equal(r.length, 2, JSON.stringify(r));
  assert.deepEqual([r[0].fact, r[0].now, r[0].approved.length > 0], [fact.id, 'Rebuilt it all in Rust overnight.', true]);
  assert.equal(r[1].fact, 'not.a.fact', 'unknown tags need review too');
});

test('wording approval follows combined tags and catches untagged or changed bullets', () => {
  const facts = kbJson('facts.json').facts as any[];
  const fact = facts.find(f => f.bullets?.some((b: any) => b.tag?.includes(',')));
  const bullet = fact.bullets.find((b: any) => b.tag?.includes(','));
  assert.deepEqual(reworded(`\\item ${bullet.text} % f:${bullet.tag}\n`), []);
  assert.deepEqual(reworded(`\\item ${bullet.text} % f: ${bullet.tag.split(',').reverse().join(', ')}\n`), []);
  assert.equal(reworded(`\\item Reworded the work without changing its facts. % f:${bullet.tag}\n`).length, 1);
  assert.equal(reworded(`  \\item Reworded the work. % f:${bullet.tag}\n`).length, 1, 'indentation cannot hide a bullet');
  assert.equal(reworded(`\\item ${bullet.text} % f:${bullet.tag}\nAdded another claim.\n\\end{itemize}`).length, 1);
  assert.equal(reworded(`\\item ${bullet.text}\n`).length, 1, 'missing tags cannot bypass approval');
  const single = facts.find(f => f.bullets?.some((b: any) => typeof b === 'string'));
  const text = single.bullets.find((b: any) => typeof b === 'string');
  assert.equal(reworded(`\\item ${text} % f:${single.id},not.a.fact\n`).length, 1);
});

const LETTER = [
  "Initech's plan to run its reporting on Airflow pipelines written in Python and SQL is the data work I want to own next. I finished an MS in Data Analytics and Policy at Example State, and at Copperfern I cut failed loads 31% across 9 nightly Airflow workflows.",
  "Those failures looked random until I compared 5 weeks of failed runs by depot, hour and error. The pattern pointed at a clock change and not at slow depots, so I stored scan times in UTC and the lost parcel scans came back. Later I moved 7 PySpark pipelines to Databricks for 18M+ parcel scans a day, and I learned to treat schema checks and retries as part of the pipeline from the first commit.",
  "Your team wants pipelines in Python and SQL that stay reliable as the data grows, and that is the work I have been doing every week. I would welcome a conversation about the role and how I could help. Thank you for reading.",
].join('\n\n');

test('a card for a letter waiting on you; one press approves it and the card is gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flip-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), app = Fastify();
  cover(app, store, {draft: async () => ({text: LETTER, checks: {} as any, facts: []})}, dir); flipRoutes(app, store);
  try {
    store.enqueue('import', 'manual', 'x', {title: 'Data Engineer I', company: 'Initech', location: 'Chicago, IL', text: 'Data Engineer I. Airflow pipelines in Python and SQL.'});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','waiting_resume',1,1)").run(jobId);
    const put = (await app.inject({method: 'PUT', url: `/api/v1/jobs/${jobId}/cover`, payload: {text: LETTER, baseSha: null}})).json();
    let cards = (await app.inject({url: '/api/v1/flip'})).json().cards;
    assert.equal(cards.length, 1); assert.equal(cards[0].letter.textSha, put.textSha); assert.equal(cards[0].resume, null, 'no draft to approve');
    // at most `limit` cards are built, with `more` saying there are others; q narrows by company and title.
    assert.deepEqual([(await app.inject({url: '/api/v1/flip?q=initech'})).json().cards.length, (await app.inject({url: '/api/v1/flip?q=globex'})).json().cards.length], [1, 0]);
    const one = (await app.inject({url: '/api/v1/flip?limit=1'})).json(); assert.equal(one.more, false, 'nothing past the one card');
    const r = (await app.inject({method: 'POST', url: `/api/v1/flip/${jobId}/approve`, payload: {letterSha: put.textSha, run: false}})).json();
    assert.deepEqual(r.approved, ['letter']);
    cards = (await app.inject({url: '/api/v1/flip'})).json().cards;
    assert.equal(cards.length, 0, 'approved: nothing left on the card');
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/flip/${jobId}/approve`, payload: {letterSha: 'a'.repeat(64), run: false}})).statusCode, 409, 'a text you never saw is refused');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('combined approval resumes after a failed letter and restart without writing the resume or scheduling twice', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'combined', {title: 'Engineer', company: 'Example', location: 'US', text: 'Python.'});
  await new Worker(store).run(store.claim('test')!);
  const jobId = store.jobs()[0].id, texSha256 = 'a'.repeat(64), letterSha = 'b'.repeat(64);
  let checks = 0, links = 0, schedules = 0, failLetter = true, letterApproved = false;
  const start = () => {
    const app = Fastify();
    app.post('/api/v1/jobs/:id/resume/check', async () => { checks++; return {token: 'proof'}; });
    app.post('/api/v1/jobs/:id/resume/link', async req => {
      assert.equal((req.body as any).reviewToken, 'proof'); links++;
      db.prepare(`INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at)
        VALUES ('artifact',?,?,'pdf','facts','manual','{}','artifact/',1,1)`).run(jobId, texSha256);
      return {ok: true};
    });
    app.get('/api/v1/jobs/:id/cover', async () => ({textSha: letterSha, approved: letterApproved}));
    app.post('/api/v1/jobs/:id/cover/approve', async (_req, reply) => {
      if (failLetter) return reply.code(422).send({message: 'Fixture letter failed'});
      letterApproved = true;
      return {ok: true};
    });
    app.post('/api/v1/jobs/:id/auto', async () => { schedules++; return {ok: true}; });
    flipRoutes(app, store);
    return app;
  };
  let app = start();
  const url = `/api/v1/flip/${jobId}/approve`;
  try {
    const first = (await app.inject({method: 'POST', url, payload: {texSha256, letterSha}})).json();
    assert.deepEqual([first.ok, first.approved, first.step, schedules], [false, ['resume'], 'letter', 0]);
    await app.close();
    app = start();
    const pending = (await app.inject('/api/v1/flip')).json().cards[0].progress;
    assert.equal(pending.id, first.resumeId);
    failLetter = false;
    const next = () => app.inject({method: 'POST', url, payload: {resumeId: pending.id}});
    assert.deepEqual((await next()).json().approved, ['resume', 'letter']);
    assert.equal((await next()).json().ran, true);
    assert.deepEqual([checks, links, schedules], [1, 1, 1]);
  } finally { await app.close(); db.close(); }
});
