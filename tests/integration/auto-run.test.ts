// Auto-apply phases 1–2 (docs/archive/AUTO-APPLY-AGENTS.md): a job's site is sorted before it runs (a LinkedIn page or
// a job board is left for you, never queued for a run that can only fail); Schedule and Run now set the time you chose,
// only with an approved resume, never on a blocked site, never more than 30 days out; a run's steps are recorded in
// order (repeats dropped, only while it runs, only from the extension) and end with its outcome.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes, autoTick, siteOf} from '../../apps/server/src/auto.ts';
import {samePosting} from '../../apps/server/src/posting-match.ts';

test('Which sites a run can work on', () => {
  assert.equal(siteOf('https://www.linkedin.com/jobs/view/123').kind, 'blocked');
  assert.match(siteOf('https://www.learn4good.com/jobs/x').block!, /lists other employers' jobs/);
  assert.equal(siteOf(null).kind, 'blocked');
  assert.equal(siteOf('https://job-boards.greenhouse.io/acme/jobs/1').kind, 'tested');
  assert.equal(siteOf('https://acme.wd1.myworkdayjobs.com/External/job/X').kind, 'workday');
  assert.equal(siteOf('https://jobs.ashbyhq.com/acme/1').kind, 'partial');
  assert.equal(siteOf('https://careers.acme.com/jobs/1').kind, 'unknown');
  // one employer: a Greenhouse form may be embedded on the company's careers page. Since (1.9) the link alone
  // doesn't make it Tested: the page has to show that form (greenhouse-embed.test.ts). The embed frame is the same
  // posting as that page (same Greenhouse job id; the page names no board).
  assert.equal(siteOf('https://careers.formlabs.com/job/8402093/apply/?gh_jid=8402093').kind, 'partial');
  assert.ok(samePosting('https://careers.formlabs.com/job/8402093/apply/?gh_jid=8402093', 'https://job-boards.greenhouse.io/embed/job_app?for=formlabs&validityToken=x&token=8402093'));
  assert.ok(samePosting('https://careers.formlabs.com/job/8402093/apply/?gh_jid=8402093', 'https://job-boards.greenhouse.io/formlabs/jobs/8402093'));
  assert.ok(!samePosting('https://careers.formlabs.com/job/8402093/apply/?gh_jid=8402093', 'https://job-boards.greenhouse.io/embed/job_app?for=formlabs&token=8402094'), 'another job id');
  assert.ok(!samePosting('https://job-boards.greenhouse.io/acme/jobs/1', 'https://job-boards.greenhouse.io/other/jobs/1'), 'two boards that name themselves still must agree');
});

test('Schedule, Run now, the LinkedIn guard and the run steps', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (company: string, url: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python', url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  const gh = await add('Acme', 'https://job-boards.greenhouse.io/acme/jobs/1'), li = await add('Lino', 'https://www.linkedin.com/jobs/view/42');
  let t = Date.now();
  const app = Fastify(); autoRoutes(app, store, () => t, () => 'key');
  const ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  const act = (id: string, payload: object) => app.inject({method: 'POST', url: `/api/v1/jobs/${id}/auto`, payload});
  const row = (id: string) => db.prepare('SELECT state, due_at, reason FROM auto_apply WHERE job_id=?').get(id) as any;
  const run = async (id: string) => (await app.inject({url: `/api/v1/jobs/${id}/auto/run`})).json();
  const step = (id: string, text: string, headers: Record<string, string> = ext) => app.inject({method: 'POST', url: `/api/v1/auto/${id}/step`, headers, payload: {text}});
  try {
    // No approved resume yet: refused, and nothing queued.
    let r = await act(gh, {action: 'schedule'});
    assert.equal(r.statusCode, 409); assert.match(r.json().message, /Approve the resume first/); assert.equal(row(gh), undefined);
    db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES ('a',?,?,'tex','facts','manual','{}','artifacts/a',1,1)").run(gh, 'a'.repeat(64));
    db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES ('b',?,?,'tex','facts','manual','{}','artifacts/b',1,1)").run(li, 'b'.repeat(64));
    assert.equal((await act(gh, {action: 'schedule', at: t + 40 * 86400000})).statusCode, 400, 'more than 30 days out');
    // Schedule at a time you pick; Run now is the same with no time.
    r = await act(gh, {action: 'schedule', at: t + 3600000});
    assert.equal(r.statusCode, 200); assert.deepEqual([row(gh).state, row(gh).due_at], ['scheduled', t + 3600000]);
    assert.equal((await run(gh)).due, t + 3600000);
    await act(gh, {action: 'schedule'}); assert.equal(row(gh).due_at, t, 'Run now');
    // A LinkedIn job: Schedule refuses it, and one already queued is left for you on the next tick.
    r = await act(li, {action: 'schedule'});
    assert.equal(r.statusCode, 409); assert.match(r.json().message, /LinkedIn job page/);
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,due_at,created_at,updated_at) VALUES (?,'APPLY','scheduled',?,?,?)").run(li, t, t, t);
    autoTick(store, t);
    assert.equal(row(li).state, 'left_for_you'); assert.match(row(li).reason, /^Apply yourself/);
    assert.equal((await run(li)).site.kind, 'blocked');
    // The run: started by the extension asking for work, then its steps, then the outcome.
    assert.equal((await step(gh, 'too early')).json().ok, false, 'no steps before the run starts');
    const next = (await app.inject({method: 'POST', url: '/api/v1/auto/next', headers: ext, payload: {}})).json();
    assert.equal(next.jobId, gh);
    await step(gh, 'Reading the form…'); await step(gh, 'Reading the form…'); await step(gh, 'Filled. Checking everything before Submit…');
    assert.equal((await step(gh, 'not from the extension', {'content-type': 'application/json'})).statusCode, 403);
    await app.inject({method: 'POST', url: `/api/v1/auto/${gh}/report`, headers: ext, payload: {outcome: 'would_submit', reason: 'Form checked.'}});
    const steps = (await run(gh)).steps.map((s: any) => s.text);
    assert.deepEqual(steps, ['Started: opening job-boards.greenhouse.io', 'Reading the form…', 'Filled. Checking everything before Submit…', 'Ended: would submit: Form checked.']);
    assert.equal((await step(gh, 'after the end')).json().ok, false, 'no steps after the run ends');
  } finally { await app.close(); db.close(); }
});
