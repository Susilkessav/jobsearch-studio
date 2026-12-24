// The model gateway (phase 14): every model call Studio makes goes through here, resume writing included. Each task
// runs on your local model unless you chose a hosted one for it (Settings → System → AI models), and then only when
// the level lets that task's data leave your Mac. A hosted call reserves its largest possible cost before it starts;
// one that would pass the month's cap, has no key, or fails runs locally instead, and the reason is recorded. Every
// call is recorded; a hosted call keeps the exact text sent. The key lives only in Keychain.
import {AsyncLocalStorage} from 'node:async_hooks';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {id} from './db.ts';
import {keychain} from './accounts.ts';
import {createHash} from 'node:crypto';
import {callContext, queued, resumeModelCall} from './model-queue.ts';

// personal: the task's prompt holds your facts or answers (sent only at the level "everything").
export const TASKS = {
  resume: {label: 'Resume polish', personal: true},
  cover: {label: 'Cover letters', personal: true},
  answers: {label: 'Form answer suggestions (you OK each)', personal: true},
  outreach: {label: 'Outreach notes and templates', personal: true},
  brief: {label: 'Company research and interview questions', personal: false},
  idea: {label: 'Product ideas for outreach (their public page only)', personal: false},
  recipe: {label: 'Recipes for new forms (page layouts, no values)', personal: false},
  posts: {label: 'Sorting hiring posts (public posts)', personal: false},
} as const;
export type Task = keyof typeof TASKS;
// USD per million tokens in / out, from Pollinations' model list (gen.pollinations.ai/models), read 2026. Re-check
// monthly: lineups and prices change. A model without a price can't be budgeted, so it isn't offered.
// comparison (docs/archive/MODEL-PLAN.md): Qwen4-35B for answers and outreach, Haiku 5.5 for letters, GPT-6 Luna for resumes.
export const PRICES_READ = Date.UTC(2026, 11, 7);
export const PRICES: Record<string, [number, number]> = {
  'qwen/qwen4-35b-a3b': [0.06, 0.36], 'openai/gpt-6-luna': [0.075, 0.375], 'anthropic/claude-haiku-5.5': [0.075, 0.375],
  'deepseek/deepseek-v4.1-flash': [0.15, 0.60], 'openai/gpt-6.1-terra': [0.75, 3.75], 'anthropic/claude-sonnet-5.5': [1.5, 7.5],
};
export const KEY_SERVICE = 'jobsearch-studio-app.pollinations';
// One set of Ollama options for every local call. A different context size makes Ollama reload the model, and
// without keep_alive it unloads after 5 idle minutes; resume polish (default size) and the rest (16k) took turns
// reloading qwen3:14b. Same options also let consecutive calls reuse the prompt prefix they share. Since the local
// model is only the fallback for hosted calls, so it leaves memory (~9 GB) after 5 idle minutes instead of 30.
export const OLLAMA_OPTIONS = {keep_alive: '5m', options: {num_ctx: 16384}};
export const ollamaBody = (b: Record<string, any>) => ({...b, stream: false, keep_alive: OLLAMA_OPTIONS.keep_alive, options: {...b.options, ...OLLAMA_OPTIONS.options}});
// Where a prompt's parts that repeat across calls end (jobPrompt: after you, after the posting). A local call sees the
// prompt with the marks removed (Ollama reuses a matching start by itself); a hosted call sends each part before a mark
// as its own block marked for Claude's prompt cache, so a repeat is read from cache at a tenth of the input price.
// Checked through Pollinations 2,926 of 2,943 tokens read from cache; an unmarked repeat isn't cached.
export const CACHE_BREAK = '\u0001cache\u0001';
export const unmarked = (prompt: string) => prompt.split(CACHE_BREAK).join('');
const MAX_OUT = 8000; // tokens a hosted answer may use; the reservation assumes all of them
type Level = 'off' | 'public' | 'everything';
type Settings = {level: Level; cap: number; tasks: Partial<Record<Task, string>>};
const DEFAULTS: Settings = {level: 'off', cap: 50, tasks: {}};
// Swappable in tests; the key is read from Keychain at each hosted call, never kept.
export const deps = {fetch: (u: string, i?: RequestInit) => fetch(u, i), key: () => keychain(KEY_SERVICE)?.secret || null,
  base: () => process.env.CLOUD_MODEL_URL || 'https://gen.pollinations.ai/v1', ollama: () => process.env.OLLAMA_URL || 'http://127.0.0.1:11434'};

let store: Store | null = null;
export const useModels = (s: Store | null) => { store = s; };
export function modelSettings(s: Store | null = store): Settings {
  const r = s?.db.prepare("SELECT value_json FROM app_settings WHERE key='models'").get() as {value_json: string} | undefined;
  return r ? {...DEFAULTS, ...JSON.parse(r.value_json)} : DEFAULTS;
}
const monthStart = (now = Date.now()) => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); };
const dayStart = (now = Date.now()) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const spentToday = (s: Store) => (s.db.prepare("SELECT coalesce(sum(cost_usd),0) c FROM model_calls WHERE provider='cloud' AND at>=?").get(dayStart()) as {c: number}).c;
const LOOP = 20;
export const spentThisMonth = (s: Store) => (s.db.prepare("SELECT coalesce(sum(cost_usd),0) c FROM model_calls WHERE provider='cloud' AND at>=?").get(monthStart()) as {c: number}).c;
// The benchmark gate: a task that sends your facts or answers moves to a hosted model only after that model passed
// its benchmark here (answers: the decision bench on your answered questions; writing: cover letters through the
// letter checks). The bench itself runs the candidate model through withModel, ignoring the task's setting.
// Outreach and resume have their own: templates through the outreach checks, and resume polish through the
// resume checks, so a model proves itself on the task it will do.
type BenchKind = 'answers' | 'writing' | 'outreach' | 'resume';
export const BENCH: Partial<Record<Task, BenchKind>> = {answers: 'answers', cover: 'writing', resume: 'resume', outreach: 'outreach'};
const forced = new AsyncLocalStorage<{task: Task; model: string}>();
export const withModel = <T>(task: Task, model: string, fn: () => Promise<T>) => forced.run({task, model}, fn);
const benches = (s: Store) => { const r = s.db.prepare("SELECT value_json v FROM app_settings WHERE key='model_bench'").get() as {v: string} | undefined; return r ? JSON.parse(r.v) : {}; };
// The answers bar: a model only ever answers what the rules leave open, and only as a
// suggestion you OK, so it's judged on those questions: more right than wrong, and never wrong while sure (0.9 or more).
// A run that kept its questions is judged by this bar, whenever it ran; an older run keeps the verdict it had.
type Q = {yours: string; rules: string | null; model: string | null; sure: number};
export function answersBar(questions: Q[]) {
  const open = questions.filter(q => q.rules == null), picked = open.filter(q => q.model != null);
  const right = picked.filter(q => q.model === q.yours).length, wrong = picked.length - right, sureWrong = picked.filter(q => q.model !== q.yours && q.sure >= 0.9).length;
  return {passed: right > wrong && sureWrong === 0, open: {cases: open.length, right, wrong, sureWrong, asks: open.length - picked.length}};
}
const verdict = (kind: string, v: any) => kind === 'answers' && Array.isArray(v?.questions) ? {...v, ...answersBar(v.questions)} : v;
export const benchPassed = (s: Store, task: Task, model: string) => !BENCH[task] || !!verdict(BENCH[task]!, benches(s)[`${BENCH[task]}|${model}`])?.passed;

// Where one call runs, and why it stays local when it does.
export function route(task: Task | undefined, prompt: string, s: Store | null = store, pick?: string) {
  const local = (note?: string) => ({where: 'local' as const, note});
  if (!s || !task) return local();
  const set = modelSettings(s), f = forced.getStore(), bench = f?.task === task, model = pick || (bench ? f!.model : set.tasks[task]);
  if (!model || model === 'local') return local();
  if (set.level === 'off') return local('hosted models are off');
  if (TASKS[task].personal && set.level !== 'everything') return local('this task sends your facts or answers; the level is public text only');
  const price = PRICES[model]; if (!price) return local(`no price known for ${model}`);
  if (!bench && !benchPassed(s, task, model)) return local(`${model} hasn't passed the ${BENCH[task]} benchmark yet (Settings → AI models)`);
  const max = (Math.ceil(prompt.length / 3) * price[0] + MAX_OUT * price[1]) / 1e6; // ~3 characters a token, on the high side
  // Calls in flight are already in the month's total at their largest cost (recorded before they're sent).
  if (spentThisMonth(s) + max > set.cap) return local(`this month's cap of $${set.cap} would be passed`);
  if (!bench) {
    const c = callContext();
    // Background work (prewrites, briefs, posts, the worker's tasks) stops using hosted models for the day once a fifth
    // of the month's cap is spent today; what you press still goes hosted.
    if (c.background && spentToday(s) + max > set.cap / 5) return local(`today's hosted budget for background work ($${(set.cap / 5).toFixed(2)}) is spent`);
    // A retry loop is the only way costs could run away: past 20 hosted calls for one job in an hour, it runs on your Mac.
    if (c.jobId && (s.db.prepare("SELECT count(*) n FROM model_calls WHERE job_id=? AND provider='cloud' AND at>?").get(c.jobId, Date.now() - 3600000) as {n: number}).n >= LOOP)
      return local(`more than ${LOOP} hosted calls for this job in the last hour`);
  }
  return {where: 'cloud' as const, model, price, max};
}

function record(s: Store | null, r: {task?: Task; provider: 'local' | 'cloud'; model?: string; chars: number; tin?: number; tout?: number; cost?: number; sent?: string; note?: string}) {
  const callId = id(), c = callContext();
  s?.db.prepare('INSERT INTO model_calls (id,at,task,provider,model,chars_in,tokens_in,tokens_out,cost_usd,sent,note,job_id,background) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(callId, Date.now(), r.task ?? null, r.provider, r.model ?? null, r.chars, r.tin ?? null, r.tout ?? null, r.cost ?? 0, r.sent ?? null, r.note ?? null, c.jobId, c.background ? 1 : 0);
  return callId;
}

// One call: the text back. `local` runs it on your Mac (callers pass their own Ollama request), inside the queue.
// One block per part; every part but the last is marked for the cache (at most 3 marks, Claude allows 4). A single part
// is sent as plain text, as before.
const blocks = (parts: string[]) => parts.length < 2 ? parts.join('') : parts.map((text, i) => ({type: 'text', text, ...(i < parts.length - 1 && i < 3 ? {cache_control: {type: 'ephemeral'}} : {})}));
// The same prompt for the same task while one is already running joins it instead of being asked twice (a cover
// letter opened in two places drafted twice). Benchmark calls are never joined: each must reach the model.
const inflight = new Map<string, Promise<string>>();
// Reused answers: company briefs, hiring-post sorting and a form's option picks (a caller passes reuse) give the
// same answer to the same prompt, so the same prompt to the same model within 7 days is answered from the last time,
// free. The prompt holds your facts and the posting, so a change to either asks again. Writing (resumes, letters,
// outreach, written answers) always asks fresh, so "write again" gives a new draft.
const REUSED = new Set<Task>(['brief', 'posts']), WEEK = 7 * 86400000;
export function modelChat(task: Task | undefined, marked: string, local: () => Promise<string>, opts: {json?: boolean; reuse?: boolean} = {}): Promise<string> {
  const parts = marked.split(CACHE_BREAK), prompt = parts.join(''), o = {...opts, parts};
  if (forced.getStore()) return chat(task, prompt, local, o);
  const s = store;
  if (!s || !task || !(REUSED.has(task) || opts.reuse)) return joined(task, prompt, local, o);
  const key = createHash('sha256').update(JSON.stringify([task, !!opts.json, (r => r.where === 'cloud' ? r.model : 'local')(route(task, prompt, s)), prompt])).digest('hex');
  const hit = s.db.prepare('SELECT text FROM model_cache WHERE key=? AND at>?').get(key, Date.now() - WEEK) as {text: string} | undefined;
  if (hit) { record(s, {task, provider: 'local', chars: prompt.length, note: 'reused: same prompt within 7 days'}); return Promise.resolve(hit.text); }
  return joined(task, prompt, local, o).then(text => {
    s.db.prepare('DELETE FROM model_cache WHERE at<?').run(Date.now() - WEEK);
    s.db.prepare('INSERT OR REPLACE INTO model_cache (key, task, text, at) VALUES (?,?,?,?)').run(key, task, text, Date.now());
    return text;
  });
}
function joined(task: Task | undefined, prompt: string, local: () => Promise<string>, o: {json?: boolean; parts: string[]}): Promise<string> {
  const opts = o;
  const key = `${task}|${opts.json ? 'json' : 'text'}|${prompt}`, running = inflight.get(key);
  if (running) return running;
  const p = chat(task, prompt, local, o).finally(() => inflight.delete(key));
  inflight.set(key, p); return p;
}
// A second hosted model, tried once when the chosen one refuses, times out or sends nothing back, before your Mac. Only
// when it has passed the same benchmark and fits the cap (route() checks both).
export const BACKUP: Record<string, string> = {
  'qwen/qwen4-35b-a3b': 'openai/gpt-6-luna', 'openai/gpt-6-luna': 'qwen/qwen4-35b-a3b', 'anthropic/claude-haiku-5.5': 'openai/gpt-6-luna',
};
// Haiku 5.5 through Pollinations: on a long prompt with cache marks it sometimes billed 4,000 output tokens and
// returned a few lines; the same prompt unmarked answered. It gets its prompt as plain text.
const NO_CACHE = new Set(['anthropic/claude-haiku-5.5']);
// At most 8 hosted calls at once across Studio (Phase B): lanes now run several tasks side by side, and a burst
// past the provider's rate limit would only be refused. The rest wait their turn.
export const HOSTED_SLOTS = 8;
let hostedActive = 0; const hostedWaiting: (() => void)[] = [];
const hostedSlot = async () => { if (hostedActive >= HOSTED_SLOTS) await new Promise<void>(r => hostedWaiting.push(r)); hostedActive++; };
const hostedFree = () => { hostedActive--; hostedWaiting.shift()?.(); };
async function chat(task: Task | undefined, prompt: string, local: () => Promise<string>, opts: {json?: boolean; parts?: string[]} = {}): Promise<string> {
  const s = store, first = route(task, prompt, s), bench = !!task && forced.getStore()?.task === task;
  // A benchmark measures the hosted model only: a local answer in its place would let a model pass untested.
  const runLocal = async (note?: string) => {
    if (bench) throw new Error(`the benchmark call didn't reach the hosted model (${note || 'routed locally'})`);
    const out = await queued(local); record(s, {task, provider: 'local', chars: prompt.length, note}); return out; };
  if (first.where === 'local') return runLocal(first.note);
  const secret = deps.key(); if (!secret) return runLocal('no key saved in Keychain');
  let r = first, failed = await hosted(r);
  const backup = !bench && BACKUP[r.model];
  if (typeof failed !== 'string' && backup) {
    const b = route(task, prompt, s, backup);
    if (b.where === 'cloud') { r = b; failed = await hosted(r); }
  }
  return typeof failed === 'string' ? failed : runLocal(`hosted call failed (${failed.why}); ran locally`);

  // One hosted call: the text, or why it failed (already recorded on the call).
  async function hosted(r: {model: string; price: [number, number]; max: number}): Promise<string | {why: string}> {
    // Recorded before it is sent, at its largest cost: if the answer is lost (a timeout, a dropped connection) the
    // provider may still have charged it, so it stays counted against the cap. A clear refusal (an error status, or a
    // reply that used no tokens) costs nothing.
    const callId = record(s, {task, provider: 'cloud', model: r.model, chars: prompt.length, cost: r.max, sent: prompt, note: 'sent; no answer yet'});
    const settle = (cost: number, note: string | null, tin?: number, tout?: number) =>
      s?.db.prepare('UPDATE model_calls SET cost_usd=?, note=?, tokens_in=?, tokens_out=? WHERE id=?').run(cost, note, tin ?? null, tout ?? null, callId);
    const parts = NO_CACHE.has(r.model) ? [prompt] : opts.parts || [prompt];
    // With the JSON reply option the cache was written on every call and never read (Pollinations: 4 of 4);
    // without it, repeats were read. So a prompt with cached parts asks for JSON in its own words only (every one says so).
    const cached = parts.length > 1;
    let res: Response;
    await hostedSlot();
    try {
      // reasoning_effort none: thinking models (Kimi, GLM, Qwen, DeepSeek) otherwise spent the whole answer
      // budget reasoning on Studio's long rule prompts and returned nothing; with it they answer in seconds.
      res = await deps.fetch(`${deps.base()}/chat/completions`, {method: 'POST', signal: AbortSignal.timeout(120000),
        headers: {'content-type': 'application/json', authorization: `Bearer ${secret}`},
        body: JSON.stringify({model: r.model, max_tokens: MAX_OUT, temperature: 0.3, reasoning_effort: 'none',
          messages: [{role: 'user', content: blocks(parts)}], ...(opts.json && !cached ? {response_format: {type: 'json_object'}} : {})})});
    } catch (e) { settle(r.max, `answer lost (${(e as Error).message}); counted at its largest cost`); return {why: (e as Error).message}; }
    finally { hostedFree(); }
    if (!res.ok) {
      const why = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
      settle(0, `refused: status ${res.status}${why ? `: ${why}` : ''}`); return {why: `the hosted model answered ${res.status}`};
    }
    let d: any;
    try { d = await res.json(); } catch { settle(r.max, 'answer unreadable; counted at its largest cost'); return {why: 'unreadable answer'}; }
    const text = String(d.choices?.[0]?.message?.content ?? '');
    // Pollinations answers "no credits" with status 200, its notice as the reply and no tokens used.
    if (!d.usage?.completion_tokens) { settle(0, 'refused: no tokens used'); return {why: `no answer: ${text.replace(/\s+/g, ' ').slice(0, 100)}`}; }
    // prompt_tokens leaves out what was read from or written to the cache: those are added at 0.1x and 1.25x the input price.
    const u = d.usage, tin = u.prompt_tokens ?? Math.ceil(prompt.length / 3), tout = u.completion_tokens;
    const read = u.cache_read_input_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0, wrote = u.cache_creation_input_tokens ?? 0;
    settle(((tin + 0.1 * read + 1.25 * wrote) * r.price[0] + tout * r.price[1]) / 1e6, read || wrote ? `cache: ${read} read, ${wrote} written` : null, tin + read + wrote, tout);
    if (!opts.json) return text;
    const bare = text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '');
    // Without the JSON option a model may add a line around the object: keep the outermost {…}.
    return cached && !/^\s*[[{]/.test(bare) && bare.includes('{') ? bare.slice(bare.indexOf('{'), bare.lastIndexOf('}') + 1) : bare;
  }
}

// What Today says about hosted models: at 80% of the month's cap, and when the prices are over 35 days old
// (lineups and prices change monthly: re-check them and re-run the benchmarks).
export function modelNotice(s: Store, now = Date.now()) {
  const set = modelSettings(s); if (set.level === 'off') return null;
  const spent = spentThisMonth(s);
  if (set.cap > 0 && spent >= 0.8 * set.cap) return `Hosted models have used $${spent.toFixed(2)} of this month's $${set.cap} cap. Past it, everything runs on your Mac.`;
  if (now - PRICES_READ > 35 * 86400000) return `Model prices were last checked ${new Date(PRICES_READ).toLocaleDateString()}. Re-check them and re-run the benchmarks (docs/archive/MODEL-PLAN.md).`;
  return null;
}
// The jobs every writing benchmark uses: open, with a full posting, each from a different company (the first three
// open jobs were three roles at one company, so a model was tested on one kind of posting).
export const benchJobs = (s: Store, count = 3) => {
  const seen = new Set<string>();
  return (s.jobs() as any[]).filter(j => j.userState !== 'dismissed' && (j.description || '').length > 400)
    .filter(j => { const k = String(j.company || '').trim().toLowerCase(); return !seen.has(k) && !!seen.add(k); }).slice(0, count);
};
const ROOT_DIR = fileURLToPath(new URL('../../../', import.meta.url));
export function modelRoutes(app: FastifyInstance, s: Store) {
  useModels(s);
  app.get('/api/v1/models', async () => {
    const set = modelSettings(s), since = monthStart();
    const recent = s.db.prepare('SELECT id, at, task, provider, model, tokens_in, tokens_out, cost_usd, note, sent IS NOT NULL AS hasSent FROM model_calls ORDER BY at DESC LIMIT 30').all();
    const byTask = s.db.prepare('SELECT task, provider, count(*) n, sum(cost_usd) cost FROM model_calls WHERE at>=? GROUP BY task, provider').all(since);
    const b = benches(s);
    const submitted = (s.db.prepare("SELECT count(DISTINCT job_id) n FROM job_events WHERE kind='submitted' AND created_at>=?").get(since) as {n: number}).n;
    const reused = (s.db.prepare("SELECT count(*) n FROM model_calls WHERE note LIKE 'reused:%' AND at>=?").get(since) as {n: number}).n;
    const spent = spentThisMonth(s);
    return {level: set.level, cap: set.cap, spent, today: spentToday(s), perApplication: submitted ? spent / submitted : null, submitted, reused,
      notice: modelNotice(s), pricesRead: PRICES_READ, key: !!deps.key(), keyService: KEY_SERVICE,
      tasks: Object.entries(TASKS).map(([k, t]) => { const model = set.tasks[k as Task] || 'local', kind = BENCH[k as Task];
        return {id: k, ...t, model, bench: kind || null, benchResult: kind && model !== 'local' ? verdict(kind, b[`${kind}|${model}`]) || null : null}; }),
      models: Object.entries(PRICES).map(([m, [i, o]]) => ({id: m, in: i, out: o})), byTask, recent,
      // The newest answers benchmark that kept its questions (older runs kept totals only).
      benchQuestions: Object.entries(b).filter(([k, v]: [string, any]) => k.startsWith('answers|') && Array.isArray(v.questions))
        .sort((x: any, y: any) => y[1].at - x[1].at).slice(0, 1).map(([k, v]: [string, any]) => ({model: k.split('|')[1], at: v.at, questions: v.questions}))};
  });
  app.put('/api/v1/models', {schema: {body: {type: 'object', additionalProperties: false, properties: {
    level: {enum: ['off', 'public', 'everything']}, cap: {type: 'number', minimum: 0, maximum: 1000},
    task: {enum: Object.keys(TASKS)}, model: {type: 'string', maxLength: 100}}}}}, async req => {
    const b = req.body as any, set = modelSettings(s);
    if (b.task && b.model !== 'local' && !PRICES[b.model]) throw Object.assign(new Error('Pick a model from the list (each has a known price).'), {statusCode: 400});
    const next = {...set, ...(b.level ? {level: b.level} : {}), ...(b.cap !== undefined ? {cap: b.cap} : {}), tasks: b.task ? {...set.tasks, [b.task]: b.model} : set.tasks};
    s.db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('models', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify(next));
    return {ok: true};
  });
  // Run a benchmark for a hosted model (it sends your facts and answers, so only at the level "everything"; about a
  // cent). Answers: your answered questions replayed on a copy of the database, your answer to each wording held out;
  // it passes with no confident wrong answer and more right than today's rules alone. Writing: three cover letters for
  // your recent jobs, each through the letter checks; it passes when every one does.
  app.post('/api/v1/models/bench', {schema: {body: {type: 'object', additionalProperties: false, required: ['kind', 'model'], properties: {
    kind: {enum: ['answers', 'writing', 'outreach', 'resume']}, model: {type: 'string', maxLength: 100}}}}}, async req => {
    const {kind, model} = req.body as {kind: BenchKind; model: string}, fail = (m: string, c = 409): never => { throw Object.assign(new Error(m), {statusCode: c}); };
    if (!PRICES[model]) fail('Pick a model from the list.', 400);
    if (modelSettings(s).level !== 'everything') fail('The benchmark sends your facts and answers: set "What may leave your Mac" to Everything first.');
    if (!deps.key()) fail('No key saved in Keychain.');
    let result: any;
    if (kind === 'answers') {
      const b = await import('../../../ops/decision-bench.ts'), {database} = await import('./db.ts'), {Store: S} = await import('./store.ts');
      const dir = mkdtempSync(join(tmpdir(), 'bench-')), copy = join(dir, 'c.sqlite');
      await s.db.backup(copy); const db = database(copy);
      try {
        const kb = (await import('./answers.ts')).kbForModels(); // the same as the real form suggestions
        const out = await b.run(db, [b.rulesToday(new S(db)), b.hostedModel(model, kb)]), [rules, hosted] = Object.values(out.scores) as any[];
        // Each question: your answer, what the rules and the model picked, and how sure the model was (kept on your Mac).
        const [rr, hr] = Object.values(out.results) as {truth: string; label: string; d: {choice: string | null; p: number}}[][];
        const questions = hr.map((h, i) => ({label: h.label, yours: h.truth, rules: rr[i]?.d.choice ?? null, model: h.d.choice, sure: Math.round(h.d.p * 100) / 100}));
        result = {rules, hosted, cases: out.cases.length, questions, ...answersBar(questions)};
      } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
    } else if (kind === 'outreach') {
      // On a copy, so the benchmark's templates never replace the ones your jobs already have.
      const dir = mkdtempSync(join(tmpdir(), 'bench-')), copy = join(dir, 'c.sqlite');
      await s.db.backup(copy);
      const {database} = await import('./db.ts'), {Store: S} = await import('./store.ts'), {default: Fastify} = await import('fastify');
      const {outreach} = await import('./outreach.ts'), {ollamaJson} = await import('./answers.ts');
      const db = database(copy), sc = new S(db), bench = Fastify();
      outreach(bench, sc, {ask: p => withModel('outreach', model, () => ollamaJson(deps.ollama(), 'qwen3:14b', p, 'outreach'))});
      try {
        const jobs = benchJobs(sc), out = [];
        for (const j of jobs) { const r = await bench.inject({method: 'POST', url: `/api/v1/jobs/${j.id}/outreach/templates`, payload: {}});
          const t = r.statusCode === 200 ? r.json().templates : null;
          out.push({company: j.company, kinds: Array.isArray(t) ? t.length : 0, error: Array.isArray(t) ? null : (r.json().message || r.json().error || `status ${r.statusCode}`)}); }
        result = {passed: out.every(o => o.kinds > 0), jobs: out};
      } finally { await bench.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
    } else if (kind === 'resume') {
      // The resume writer is its own program: it talks to a stand-in for Ollama here that sends every call to the model
      // under test. Passes when both drafts pass every check and every polish call reached the model.
      const {createServer} = await import('node:http'), {spawn} = await import('node:child_process'), {writeFileSync, mkdirSync} = await import('node:fs');
      let missed = 0;
      const proxy = createServer(async (rq, rs) => {
        let raw = ''; for await (const c of rq) raw += c;
        if (rq.url === '/api/tags') { rs.end(JSON.stringify({models: [{name: 'qwen3:14b'}]})); return; }
        try { const b = JSON.parse(raw), prompt = (b.messages || []).map((m: any) => String(m.content || '')).join('\n\n');
          const content = await withModel('resume', model, () => modelChat('resume', prompt, async () => '', {json: b.format === 'json'}));
          rs.end(JSON.stringify({model: b.model, message: {role: 'assistant', content}, done: true}));
        } catch (e) { missed++; rs.statusCode = 502; rs.end(JSON.stringify({error: (e as Error).message})); }
      });
      await new Promise<void>(ok => proxy.listen(0, '127.0.0.1', () => ok()));
      const dir = mkdtempSync(join(tmpdir(), 'bench-')), drafts = [];
      try {
        // Until two drafts were actually reworded (a draft whose bullets already used the posting's terms asks the
        // model nothing, so it proved nothing), from up to 6 jobs at different companies.
        for (const j of benchJobs(s, 6)) {
          if (drafts.filter(d => d.tried > 0).length >= 2) break;
          const out = join(dir, j.id); mkdirSync(out); writeFileSync(join(out, 'jd.txt'), `${j.title}\n${j.company}\n${j.location || ''}\n\n${j.description}`);
          const said = await new Promise<string>(ok => { let o = ''; const p = spawn(process.execPath, [join(ROOT_DIR, 'resume', 'generate.js'), join(out, 'jd.txt'), out],
            {cwd: ROOT_DIR, env: {...process.env, OLLAMA_URL: `http://127.0.0.1:${(proxy.address() as any).port}`}}); p.stdout.on('data', d => o += d); p.on('close', () => ok(o)); });
          let sum: any = null; try { sum = JSON.parse(said.trim().split('\n').at(-1)!); } catch {}
          drafts.push({company: j.company, ok: !!sum?.ok, tried: sum?.polish?.tried ?? 0, accepted: sum?.polish?.accepted ?? 0});
        }
      } finally { proxy.close(); rmSync(dir, {recursive: true, force: true}); }
      result = {passed: !missed && drafts.every(d => d.ok) && drafts.filter(d => d.tried > 0).length >= 2, missed, drafts};
    } else {
      const {draftLetter, checkLetter} = await import('./cover.ts');
      const jobs = benchJobs(s);
      if (jobs.length < 3) fail('The writing benchmark needs three jobs with a full posting; one or two letters prove too little.');
      const letters = [];
      for (const j of jobs) { const d: any = await withModel('cover', model, () => draftLetter(j)).catch(e => ({text: '', error: e.message}));
        letters.push({company: j.company, fails: d.text ? checkLetter(d.text, j.description, j.company).fails : [d.error || 'no letter']}); }
      result = {passed: letters.every(l => !l.fails.length), letters};
    }
    const all = benches(s); all[`${kind}|${model}`] = {...result, at: Date.now()};
    s.db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('model_bench', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify(all));
    return result;
  });
  // Exactly what one hosted call sent.
  app.get('/api/v1/models/calls/:id', async req => s.db.prepare('SELECT id, at, task, model, sent FROM model_calls WHERE id=?').get((req.params as any).id) || {});
  // Resume writing runs as its own process: it talks to this stand-in for Ollama, so its calls share your Mac's queue
  // and follow the "Resume polish" choice like every other call.
  app.get('/api/v1/model-proxy/api/tags', async (_req, reply) => { const r = await fetch(`${deps.ollama()}/api/tags`, {signal: AbortSignal.timeout(3000)}).catch(() => null);
    return r?.ok ? r.json() : reply.code(503).send({error: 'Ollama is not running'}); });
  app.post('/api/v1/model-proxy/api/chat', {bodyLimit: 4 * 1024 * 1024}, async req => {
    const b = req.body as any, prompt = (b.messages || []).map((m: any) => String(m.content || '')).join('\n\n');
    const content = await resumeModelCall(req.headers['x-studio-resume-writer'], () => modelChat('resume', prompt, async () => {
      const r = await fetch(`${deps.ollama()}/api/chat`, {method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(120000), body: JSON.stringify(ollamaBody(b))});
      if (!r.ok) throw Object.assign(new Error(`Ollama ${r.status}`), {statusCode: 502});
      return (await r.json()).message.content;
    }, {json: b.format === 'json'}));
    return {model: b.model, message: {role: 'assistant', content}, done: true};
  });
}
