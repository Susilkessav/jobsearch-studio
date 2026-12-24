import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes} from '../../apps/server/src/auto.ts';
import {tracking} from '../../apps/server/src/tracking.ts';

// A made-up Auto-apply server and a fake extension: every call the run page makes, with nothing opened or pressed.
// The clock starts 12 hours ago, so moving it on never passes the real time the events are saved with.
export const SHA = 'a'.repeat(64);
// get: a fake for the one lookup the server makes (SmartRecruiters' one-click form); refused unless a test gives one.
export async function autoFixture(settings: object = {mode: 'on', standing: true}, get: (url: string) => Promise<any> = async () => { throw new Error('no network in tests'); }) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-auto-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const clock = {t: Date.now() - 12 * 3600000}, ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  const serve = () => { const a = Fastify(); autoRoutes(a, store, () => clock.t, () => 'key', get as any); tracking(a, store, () => clock.t, dir); return a; };
  let app = serve(), fills = 0;
  const post = async (url: string, payload: object = {}, headers: object = ext) => {
    const r = await app.inject({method: 'POST', url: `/api/v1${url}`, headers: headers as any, payload});
    return {status: r.statusCode, ...(r.json() as any)};
  };
  const put = (b: object) => app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: b});
  await put(settings);
  const fx = {
    db, store, clock, post, put,
    get: async (url: string) => (await app.inject({url: `/api/v1${url}`})).json() as any,
    add: async (company: string, url: string, title = 'Data Engineer') => {
      store.enqueue('import', 'manual', `${company} ${url}`, {title, company, location: 'US', text: 'Python', url});
      await new Worker(store).run(store.claim('t')!);
      const id = store.jobs().find(j => j.url === url)!.id;
      db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES (?,?,?,'t','f','manual','{}','x',1,1)").run(`r-${id}`, id, SHA);
      return id;
    },
    act: (id: string, action: string, b: object = {}) => post(`/jobs/${id}/auto`, {action, ...b}, {'content-type': 'application/json'}),
    next: (b: object = {}) => post('/auto/next', b),
    // A finished Fill and the check before Submit, as the run page sends them.
    ready: async (run: any, b: any = {}, fill: object = {}) => {
      const attempt = `fill-${++fills}`, url = b.url || run.url;
      const version = (db.prepare('SELECT id FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(run.jobId) as {id: string}).id;
      const fields = b.fields || [{id: 'first_name', label: 'First name', value: 'Ada'}];
      store.event(run.jobId, 'autofill', {attempt, url, jobVersionId: version, uploadedSha: SHA, summary: {scan: fields.map(({id, label}: any) => ({id, label}))}, ...fill});
      const r = await post(`/auto/${run.jobId}/ready`, {grant: run.grant || undefined, runId: run.runId, contract: 2, url, formUrl: b.frameUrl || url, fresh: true, attempt, formKey: '1'.repeat(64),
        requiredOpen: 0, needsYou: 0, failed: 0, captcha: false, uploadsVerified: true, fields, ...b});
      return {...r, attempt, url};
    },
    press: (run: any, dispatchId: string, b: object = {}) => post(`/auto/${run.jobId}/press`, {dispatchId, runId: run.runId, ...b}),
    report: (run: any, outcome: string, b: object = {}) => post(`/auto/${run.jobId}/report`, {outcome, ...(run.runId ? {runId: run.runId} : {}), ...b}),
    receipt: (jobId: string, armed: any) => post(`/jobs/${jobId}/submitted`, {evidence: 'confirmation_page', attempt: armed.attempt, url: `${armed.url}/confirmation`, text: 'Your application has been submitted.'}),
    row: (id: string) => db.prepare('SELECT * FROM auto_apply WHERE job_id=?').get(id) as any,
    run: (id: string) => db.prepare('SELECT * FROM auto_runs WHERE id=?').get(id) as any,
    dispatch: (id: string) => db.prepare('SELECT * FROM auto_dispatches WHERE id=?').get(id) as any,
    // A new server on the same database: what was only in memory is gone.
    restartServer: async () => { await app.close(); app = serve(); },
    close: async () => { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); },
  };
  return fx;
}
export type AutoFixture = Awaited<ReturnType<typeof autoFixture>>;
export const gh = (board: string, n = 1) => `https://job-boards.greenhouse.io/${board}/jobs/${n}`;
