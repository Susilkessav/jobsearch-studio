// Jobs picked in the Inbox and prepared there are your picks (every Apply) but In progress showed only the Deck's
// own batches: 24 Inbox picks never appeared. They show now; a job Studio prepared by itself (Prepare automatic)
// still doesn't. A pick sent again within minutes (the Inbox putting back a failed send) is not prepared twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

const GOOD = `Data Engineer (New Grad)\nRequirements\nExperience with Python, SQL and Airflow data pipelines.\nBachelor's or Master's degree in Computer Science.\n0-2 years of experience.`;

test('Inbox picks show in In progress; a quick resend is not prepared twice', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9'; // no model: nothing here waits on one
  const db = database(':memory:'), store = new Store(db);
  for (const c of ['Acme', 'Beta']) { store.enqueue('import', 'manual', c, {title: 'Data Engineer (New Grad)', company: c, location: 'Boston, MA, US', text: GOOD}); await new Worker(store).run(store.claim('t')!); }
  const idOf = (c: string) => store.jobs().find(j => j.company === c)!.id, acme = idOf('Acme'), beta = idOf('Beta');
  const app = await createApp(store);
  try {
    const sent = await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [acme]}});
    assert.equal(sent.statusCode, 200);
    // Studio's own preparing: a batch with no pick of yours.
    store.event(beta, 'prepare_batch', {batch: 'auto-run', verdict: 'APPLY'});
    const lanes = (await app.inject({url: '/api/v1/deck/progress'})).json().jobs.map((j: any) => j.company);
    assert.deepEqual(lanes, ['Acme'], 'the Inbox pick shows; Studio\'s own preparing does not');
    const batches = () => (db.prepare("SELECT count(*) n FROM job_events WHERE job_id=? AND kind='prepare_batch'").get(acme) as {n: number}).n;
    const resent = await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [acme]}});
    assert.equal(resent.statusCode, 200, resent.body);
    assert.equal(batches(), 2, 'the reused job belongs to both readable batches');
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE job_id=? AND kind='triage'").get(acme) as {n: number}).n, 1, 'the work was not repeated');
    assert.equal((await app.inject({url: `/api/v1/prepare/${sent.json().batch}`})).statusCode, 200);
    assert.equal((await app.inject({url: `/api/v1/prepare/${resent.json().batch}`})).statusCode, 200);
  } finally { await app.close(); db.close(); delete process.env.OLLAMA_URL; }
});
