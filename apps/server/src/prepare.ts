// Phase 25, "Prepare these applications": the jobs you pick, each prepared the way Prepare does it today (triage, the
// resume queued, the form read, known answers, its open questions drafted, a cover letter from your letter bank when
// the form takes one, or a model draft when it requires one and the bank has none), then one summary of where each
// stands. The slow work runs in Studio's own queues, so nothing waits inside a worker: the summary is read from what
// each job's records say now, and a restart loses nothing. It approves nothing but a bank letter (your approved words),
// and it starts only for jobs you picked (your Prepare setting decides everything else).
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {id} from './db.ts';
import {triage} from './studio.ts';
import {openRows} from './forms.ts';

const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
type Step = {resume: string; questions: string[]; cover: string};
export type Prepared = {jobId: string; company: string; title: string; verdict: string | null; status: 'working' | 'needs you' | 'ready for review' | 'skipped'; steps: Step; why: string[]};

// Concurrent presses can come from separate tabs or routes. A later request still gets its own batch membership.
const preparing = new WeakMap<Store, Map<string, Promise<void>>>();
async function once(store: Store, jobId: string, prepare: () => Promise<void>) {
  const active = preparing.get(store) || new Map<string, Promise<void>>();
  preparing.set(store, active);
  const work = (active.get(jobId) || Promise.resolve()).catch(() => {}).then(prepare);
  active.set(jobId, work);
  try { await work; } finally { if (active.get(jobId) === work) active.delete(jobId); }
}

// batch: add these jobs to an earlier batch (the Inbox sends a long pick 10 at a time as one batch).
export async function prepareJobs(app: FastifyInstance, store: Store, jobIds: string[], data?: string, batch: string = id()) {
  for (const jobId of new Set(jobIds)) await once(store, jobId, async () => {
    if (!store.job(jobId)) return;
    // Sent again within minutes (the Inbox puts back picks a failed send didn't finish): already prepared.
    const recent = store.db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='prepare_batch' AND created_at>=? ORDER BY rowid DESC LIMIT 1")
      .get(jobId, Date.now() - 10 * 60000) as {d: string} | undefined;
    if (recent) {
      const previous = JSON.parse(recent.d);
      if (previous.batch !== batch) store.event(jobId, 'prepare_batch', {...previous, batch});
      return;
    }
    // Every Apply you press (the Inbox, the job page, the Prepare batch) is your pick (owner's decision,
    // AGENTS.md): its resume is drafted Truthful and approved by rule when every bullet is in your approved wording and
    // every check passes (lanes.ts approveByRule reads deck_pick, its name from the old Deck), as lane C's are.
    store.event(jobId, 'resume_mode', {mode: 'truthful', by: 'your Apply'}); store.event(jobId, 'deck_pick', {});
    try {
      const t: any = await triage(store, jobId, data, true);
      store.event(jobId, 'prepare_batch', {batch, verdict: t.verdict});
      // Started the moment you Apply: the job leaves Jobs → To apply and is in Pipeline's Being prepared at
      // once, as it is in the Deck, instead of only when its resume is drafted minutes later behind the model queue.
      if (t.verdict !== 'SKIP') store.event(jobId, 'prepare_queued', {batch});
      // A letter whenever the form takes one (phase 4): from your approved letter bank, with this job's names.
      // With no bank letter yet, a form that requires one gets a model draft for your review, as before. Neither is
      // awaited (a PDF to compile, or a minute of the model).
      const c = (await app.inject({url: `/api/v1/jobs/${jobId}/cover`})).json();
      if (/^APPLY/.test(t.verdict) && c.asked !== 'no' && !c.text) void app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/cover/bank`, payload: {}}).then(r => {
        if (!r.json()?.ok && c.asked === 'required' && !c.aiBan && !c.writing) return app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/cover/draft`, payload: {}});
      }).catch(() => {});
    } catch (e) { store.event(jobId, 'prepare_batch', {batch, error: (e as Error).message}); }
  });
  return batch;
}

export async function batchStatus(app: FastifyInstance, store: Store, batch: string) {
  const rows = store.db.prepare("SELECT job_id, details_json d FROM job_events WHERE kind='prepare_batch' AND json_extract(details_json,'$.batch')=? ORDER BY rowid").all(batch) as {job_id: string; d: string}[];
  if (!rows.length) fail('No such batch.', 404);
  const jobs = await statusOf(app, store, [...new Map(rows.map(r => [r.job_id, r])).values()]);
  const n = (s: string) => jobs.filter(j => j.status === s).length;
  const say = [n('ready for review') && `${n('ready for review')} ready for review`, n('needs you') && `${n('needs you')} need${n('needs you') === 1 ? 's' : ''} you`,
    n('working') && `${n('working')} still being prepared`, n('skipped') && `${n('skipped')} skipped`].filter(Boolean).join(', ');
  return {batch, summary: say, jobs};
}

// Where each prepared job stands, from its prepare_batch event (one row each) and its own records now. The deck's
// progress lanes read the same thing (deck.ts).
export async function statusOf(app: FastifyInstance, store: Store, rows: {job_id: string; d: string}[]) {
  const db = store.db;
  const latest = (jobId: string, kind: string) => { const r = db.prepare('SELECT details_json d FROM job_events WHERE job_id=? AND kind=? ORDER BY rowid DESC LIMIT 1').get(jobId, kind) as {d: string} | undefined; return r ? JSON.parse(r.d) : null; };
  const jobs: Prepared[] = [];
  for (const r of rows) {
    const j: any = store.job(r.job_id), b = JSON.parse(r.d), why: string[] = [];
    const verdict = latest(r.job_id, 'triage')?.verdict || b.verdict || null;
    const base = {jobId: r.job_id, company: j?.company || '?', title: j?.title || '?', verdict};
    if (b.error || !/^APPLY/.test(verdict || '')) {
      jobs.push({...base, status: 'skipped', steps: {resume: '', questions: [], cover: ''}, why: [b.error || `The fit check says ${verdict}`]});
      continue;
    }
    const task = db.prepare("SELECT state, last_error_json e FROM tasks WHERE kind='tailor' AND entity_id=? ORDER BY created_at DESC LIMIT 1").get(r.job_id) as {state: string; e: string | null} | undefined;
    const drafted = latest(r.job_id, 'resume_drafted'), linked = db.prepare('SELECT 1 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL').get(r.job_id);
    const resume = linked ? 'approved' : task && ['queued', 'running'].includes(task.state) ? 'being written'
      : task?.state === 'failed' ? `failed: ${task.e ? JSON.parse(task.e).message : 'unknown'}` : drafted ? (drafted.ok ? 'ready for review' : `${(drafted.fails || []).length} failing check(s)`) : 'not started';
    const open = await openRows(store, r.job_id).catch(() => [] as any[]);
    const questions = [...new Set(open.map((x: any) => String(x.label)))].slice(0, 8);
    // Where the letter stands, cheaply; its checks only when they decide something (a required letter not approved).
    let c = (await app.inject({url: `/api/v1/jobs/${r.job_id}/cover?brief=1`})).json();
    if (!c.approved && c.asked === 'required' && c.text && !c.writing) c = (await app.inject({url: `/api/v1/jobs/${r.job_id}/cover`})).json();
    const cover = c.approved ? 'approved' : c.asked !== 'required' ? 'not asked' : c.writing ? 'being written' : c.text ? (c.checks?.fails?.length ? 'failing checks' : 'ready for review') : 'needed';
    if (resume === 'being written' || cover === 'being written') why.push('still being written');
    if (/failed|failing|not started/.test(resume)) why.push(`resume ${resume}`);
    if (questions.length) why.push(`${questions.length} question(s) for you`);
    if (/needed|failing/.test(cover)) why.push(`cover letter ${cover}`);
    const status = why.includes('still being written') ? 'working' : why.length ? 'needs you' : 'ready for review';
    jobs.push({...base, status, steps: {resume, questions, cover}, why});
  }
  return jobs;
}

export function prepareRoutes(app: FastifyInstance, store: Store) {
  app.post('/api/v1/prepare', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobIds'], properties: {
    jobIds: {type: 'array', minItems: 1, maxItems: 10, items: {type: 'string', maxLength: 64}}, batch: {type: 'string', maxLength: 64}}}}}, async req => {
    const b = req.body as {jobIds: string[]; batch?: string};
    if (b.batch && !store.db.prepare("SELECT 1 FROM job_events WHERE kind='prepare_batch' AND json_extract(details_json,'$.batch')=?").get(b.batch)) fail('No such batch.', 404);
    const batch = await prepareJobs(app, store, [...new Set(b.jobIds)], undefined, b.batch);
    const result = await batchStatus(app, store, batch);
    store.db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('prepare_batch', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify(batch));
    return result;
  });
  app.get('/api/v1/prepare/latest', async () => { const r = store.db.prepare("SELECT value_json v FROM app_settings WHERE key='prepare_batch'").get() as {v: string} | undefined;
    return r ? batchStatus(app, store, JSON.parse(r.v)) : {batch: null, summary: '', jobs: []}; });
  app.get('/api/v1/prepare/:batch', async req => batchStatus(app, store, (req.params as any).batch));
}
