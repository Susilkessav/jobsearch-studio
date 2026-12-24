// Where someone works, from a headline with no "at"/"@" ("Staff Data Engineer | Procore.com": the button asked
// you to pick the job). A company you have a job at, named as a whole word, is it; one they left never is.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';

test('a headline naming the company without "at" finds the job', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'pc', {title: 'Forward Deployed AI Engineer', company: 'Procore Technologies', location: 'US', text: 'Forward Deployed AI Engineer\nRequirements\nPython.'});
  await new Worker(store).run(store.claim('t')!);
  const app = Fastify(); outreach(app, store, {ask: async () => ({templates: []})});
  const d = async (headline: string) => (await app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: {name: 'Venkata Sindhu K.', headline, box: 'note'}})).json();
  try {
    assert.equal((await d('Staff Data Engineer | Procore.com')).company, 'Procore Technologies');
    assert.equal((await d('Data Engineer (Procore AI)')).company, 'Procore Technologies');
    assert.ok((await d('Data Engineer at Acme | ex-Procore')).needJob, '"at Acme" is where they work');
    assert.ok((await d('Data Engineer | ex-Procore')).needJob, 'a company they left is not where they work');
  } finally { await app.close(); db.close(); }
});
