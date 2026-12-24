// The application workspace's overview: the latest Fill on the employer page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

test('Tracking reports the latest Fill on the employer page, not a recipe log', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'overview', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const app = await createApp(store);
  try {
    const get = async () => (await app.inject({url: `/api/v1/jobs/${jobId}/tracking`, headers: {host: '127.0.0.1:4328'}})).json().lastFill;
    assert.equal(await get(), null);
    store.event(jobId, 'autofill', {attempt: 'a', url: 'https://x', summary: {filled: 12, kept: 1, needsYou: 3, requiredOpen: 1}, open: ['Salary: OK it'], uploadedSha: 'f'.repeat(64)});
    store.event(jobId, 'autofill', {url: 'https://x', summary: {recipe: 'workday-my-experience', filled: 9}});
    assert.deepEqual(await get().then((f: any) => ({...f, at: 0})), {at: 0, url: 'https://x', filled: 12, kept: 1, needsYou: 3, requiredOpen: 1, open: ['Salary: OK it'], resumeAttached: true, coverAttached: false});
  } finally { await app.close(); db.close(); }
});
