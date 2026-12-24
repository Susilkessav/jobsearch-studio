// A Fill whose form has a list longer than 300 choices (one employer's Lever form) was refused by the server with
// "body/fields/13/options must NOT have more than 300 items". A long list fills like any other: the saved answer is
// picked from it, even when it sits past the 300th choice.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

test('a Fill with a list of over 300 choices is answered, not refused', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {url: 'https://jobs.lever.co/acme/1', title: 'Software Engineer', company: 'Acme', location: 'Denver, CO', text: 'TypeScript and React. '.repeat(20)});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  db.prepare('INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,?,?,?,1)').run(jobId, 'school', 'School', 'Zeta University');
  const app = await createApp(store);
  try {
    const options = [...Array.from({length: 1200}, (_, i) => `School ${String(i).padStart(4, '0')}`), 'Zeta University'];
    const r = await app.inject({method: 'POST', url: '/api/v1/extension/resolve', payload: {jobId, url: 'https://jobs.lever.co/acme/1/apply', fields: [{id: 'school', label: 'School', type: 'select', options}]},
      headers: {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()}});
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().fields[0].value, 'Zeta University');
  } finally { await app.close(); }
});
