// One posting is one job: the same link with tracking or an /apply suffix, and a Workday requisition posted on two
// career sites, match; different requisitions stay apart. Job-site names aren't employers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

const JD = 'About Walker Advertising\nWe build data pipelines in Python and SQL for legal marketing. You will own ETL jobs and dashboards.';
async function importJob(store: Store, key: string, p: object) { store.enqueue('import', 'manual', key, {location: 'US', text: JD, ...p}); await new Worker(store).run(store.claim('t')!); }

test('Duplicates: tracking and /apply links, Workday reposts and existing duplicates are one job; different requisitions stay apart', async () => {
  const db = database(':memory:'), store = new Store(db);
  const R = 'https://ats.rippling.com/wa-opportunities/jobs/4b493ae0-0bce-4ae9-8715-ddcf734fcff2';
  await importJob(store, 'r1', {title: 'Data Engineer', company: 'Rippling Recruiting', url: `${R}?jr_id=6af2`});
  await importJob(store, 'r2', {title: 'Application: Data Engineer', company: 'Rippling Recruiting', url: `${R}/apply?jr_id=6af2&jobBoardSlug=wa-opportunities&step=application`});
  await importJob(store, 'k1', {title: 'Business Intelligence Analyst', company: 'KLA', url: 'https://kla.wd1.myworkdayjobs.com/Search/job/Ann-Arbor-MI/Business-Intelligence-Analyst_2642995'});
  await importJob(store, 'k2', {title: 'Business Intelligence Analyst', company: 'KLA', url: 'https://kla.wd1.myworkdayjobs.com/AnnArbor/job/Ann-Arbor-MI/Business-Intelligence-Analyst_2642995-2'});
  // Two roles on one company's Workday under different requisitions stay two jobs.
  await importJob(store, 'c1', {title: 'Data Analyst', company: 'Acme', url: 'https://acme.wd1.myworkdayjobs.com/Ext/job/X/Data-Analyst_R100'});
  await importJob(store, 'c2', {title: 'Backend Engineer', company: 'Acme', url: 'https://acme.wd1.myworkdayjobs.com/Ext/job/X/Backend-Engineer_R101'});
  const jobs = store.jobs().map(j => [j.company, j.title]).sort();
  assert.deepEqual(jobs, [['Acme', 'Backend Engineer'], ['Acme', 'Data Analyst'], ['KLA', 'Business Intelligence Analyst'], ['Walker Advertising', 'Data Engineer']],
    'one Rippling job (titled without "Application:", the employer not the job site), one KLA job, two Acme roles');

  // Duplicates made before this fix: merged when Studio starts, keeping the one you've done more with.
  db.prepare("DELETE FROM job_identifiers WHERE namespace='posting'").run();
  const a = store.jobs().find(j => j.company === 'KLA')!.id;
  await importJob(store, 'k3', {title: 'Business Intelligence Analyst', company: 'KLA', url: 'https://kla.wd1.myworkdayjobs.com/Other/job/Ann-Arbor-MI/Business-Intelligence-Analyst_2642995-3'});
  const b = store.jobs().find(j => j.company === 'KLA' && j.id !== a)!.id;
  store.event(b, 'resume_linked', {});
  db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,?,'waiting_resume',1,1)").run(a, 'APPLY');
  const again = new Store(db);
  assert.deepEqual(again.jobs().filter(j => j.company === 'KLA').map(j => j.id), [b], 'the one with the linked resume is kept');
  assert.equal((db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(a) as any).state, 'removed', 'the duplicate leaves the queue');
  // The merged copy had an approved resume: the side panel's job list still loads, without it.
  db.prepare("INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('ar1',?,'t','p','f','manual','{}','artifacts/p/',1,1)").run(a);
  const app = await createApp(again), r = await app.inject({url: '/api/v1/extension/match?url=https%3A%2F%2Fwww.linkedin.com%2Fsearch%2F', headers: {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()}});
  assert.deepEqual([r.statusCode, r.json().ready.map((j: any) => j.id)], [200, []], 'a merged duplicate is never offered (it crashed the panel)');
  await app.close();
  db.close();
});
