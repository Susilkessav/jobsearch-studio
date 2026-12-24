// Where the job is: Jobs shows US jobs by default (a job with no clear place counts, unless it names
// a place abroad), "US + India" adds India, "Anywhere" shows all.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

test('Jobs: US, or US + India, strictly', async () => {
  const db = database(':memory:'), store = new Store(db);
  const app = await createApp(store);
  try {
    for (const [k, location] of [['ny', 'New York, NY'], ['blr', 'Bangalore, India'], ['hyd', 'Hyderabad'], ['mtl', 'Montréal'], ['remote', 'Remote'], ['ldn', 'London, UK'], ['nts', 'Nantes, Pays de la Loire, FR'], ['wil', 'Wilmington, DE']]) {
      store.enqueue('import', 'simplify', k, // from a list: one you import yourself always shows (own-import-journey)
        {title: 'Software Engineer', company: `Co ${k}`, location, text: 'Build things.'}); await new Worker(store).run(store.claim('w')!);
    }
    const where = async (w?: string) => ((await app.inject({url: `/api/v1/jobs${w ? `?where=${w}` : ''}`, headers: {host: '127.0.0.1:4328'}})).json().jobs as any[]).map(j => j.location).sort();
    // Strictly shown, never assumed: "Remote" with nothing about the US in the posting isn't a US job.
    assert.deepEqual(await where('us'), ['New York, NY', 'Wilmington, DE']);
    assert.deepEqual(await where('us_india'), ['Bangalore, India', 'Hyderabad', 'New York, NY', 'Wilmington, DE']);
    assert.deepEqual(await where('any'), await where('us_india'), 'nothing outside the US and India, whatever the switch said');
    assert.equal((await where()).length, 8);
  } finally { await app.close(); db.close(); }
});
