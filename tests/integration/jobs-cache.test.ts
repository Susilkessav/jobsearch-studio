// The job list is cached until a table it reads changes (/needs spent 9 of 16 s re-reading it). A cached read
// must match a fresh one, see your own changes at once, give each caller its own copy and work out staleness now.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

const JD = 'About Acme\nWe build data pipelines in Python and SQL. You will own ETL jobs and dashboards.';
async function importJob(store: Store, key: string, p: object) { store.enqueue('import', 'manual', key, {location: 'US', text: JD, ...p}); await new Worker(store).run(store.claim('t')!); }

test('Jobs cache: matches a fresh read, follows writes, copies per caller, staleness by the clock', async () => {
  const db = database(':memory:'), store = new Store(db);
  await importJob(store, 'a', {title: 'Data Engineer', company: 'Acme', url: 'https://acme.example/jobs/1'});
  await importJob(store, 'b', {title: 'Data Analyst', company: 'Beta', url: 'https://beta.example/jobs/2'});
  const fresh = (store as any).readJobs() as any[];
  assert.deepEqual(store.jobs().map(j => j.id), fresh.map(j => j.id), 'same jobs, same order');
  const [first] = store.jobs();
  assert.deepEqual(store.job(first.id), store.jobs().find(j => j.id === first.id), 'one job from the cache is the list entry');
  assert.deepEqual(store.jobs([first.id, 'nope']).map(j => j.id), [first.id], 'unknown ids are left out');

  // A caller changing its copy changes nobody else's.
  (store.jobs()[0] as any).title = 'changed';
  assert.notEqual(store.jobs()[0].title, 'changed');

  // Your own action is seen on the next read.
  assert.ok(store.userState(first.id, 'dismissed', first.userRevision));
  assert.equal(store.job(first.id)!.userState, 'dismissed');

  // Staleness is worked out at read time, not when the list was cached.
  store.jobs();
  const realNow = Date.now;
  try { Date.now = () => realNow() + 30 * 86400000; assert.ok(store.jobs().every(j => j.stale), 'a month later every verdict is stale'); }
  finally { Date.now = realNow; }
});
