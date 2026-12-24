// Every job says where it came from (dashboard plan phase 2): the first import or board that found it, kept
// once; jobs from before get it from their old tasks; the job list filters by it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {originOf} from '../../apps/server/src/origin.ts';

const JD = 'About Acme\nWe build data pipelines in Python and SQL. You will own ETL jobs and dashboards.';
async function importJob(store: Store, entity: string, key: string, p: object) {
  store.enqueue('import', entity, key, {location: 'US', text: JD, ...p}); await new Worker(store).run(store.claim('t')!);
}

test('originOf names each kind of source', () => {
  assert.equal(originOf('collect', 'src-1', 'x', 'ashby'), 'ashby');
  assert.equal(originOf('import', 'apify-jobs', 'https://x'), 'apify-jobs');
  assert.equal(originOf('import', 'manual', 'post:linkedin:123'), 'post-linkedin');
  assert.equal(originOf('import', 'manual', 'ext-54c6'), 'extension');
  assert.equal(originOf('import', 'manual', 'tsenta:9'), 'tsenta');
  assert.equal(originOf('import', 'manual', 'link-1797'), 'pasted');
});

test('Job origin: set by the first import, kept after, backfilled for old jobs, filterable', async () => {
  const db = database(':memory:'), store = new Store(db);
  await importJob(store, 'apify-jobs', 'https://acme.example/jobs/1', {title: 'Data Engineer', company: 'Acme', url: 'https://acme.example/jobs/1'});
  await importJob(store, 'manual', 'ext-abc', {title: 'Data Analyst', company: 'Beta', url: 'https://beta.example/jobs/2'});
  const byCompany = () => Object.fromEntries(store.jobs().map(j => [j.company, j.origin]));
  assert.deepEqual(byCompany(), {Acme: 'apify-jobs', Beta: 'extension'});

  // The same posting imported again from elsewhere keeps where it was first found.
  await importJob(store, 'manual', 'ext-def', {title: 'Data Engineer', company: 'Acme', url: 'https://acme.example/jobs/1'});
  assert.equal(byCompany().Acme, 'apify-jobs');

  // Jobs from before the column get it back from their import tasks.
  db.exec('UPDATE jobs SET origin=NULL');
  store.backfillOrigins();
  assert.deepEqual(byCompany(), {Acme: 'apify-jobs', Beta: 'extension'});

  const app = await createApp(store);
  const list = (await app.inject({url: '/api/v1/jobs?origin=extension'})).json();
  assert.deepEqual(list.jobs.map((j: any) => j.company), ['Beta']);
  await app.close();
});
