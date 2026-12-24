// Universal filling step 5: an answer you saved for a job fills the same question on the page you fill. An id
// counts only when the wording agrees: SmartRecruiters and Rippling number fields as they draw them, so the id the
// read-ahead saw can be another question on your page. Wording ignores a trailing "(Optional)" / "Required".
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

test('saved answers match by id only when the wording agrees, and by wording without "(Optional)"', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {url: 'https://jobs.smartrecruiters.com/Acme/1-data-engineer', title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python and SQL. '.repeat(20)});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const save = db.prepare('INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,?,?,?,1)');
  save.run(jobId, 'spl-form-element_10', 'What draws you to Acme?', 'Your pipelines team');   // read ahead, field 10
  save.run(jobId, 'spl-form-element_11', 'Earliest start date', 'June 2027');
  save.run(jobId, 'q7', 'Preferred team (Optional)', 'Data platform');
  const app = await createApp(store);
  try {
    const ext = {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()};
    // Your page drew one more field first, so every number moved by one.
    const fields = [{id: 'spl-form-element_10', label: 'Earliest start date', type: 'text'}, {id: 'spl-form-element_11', label: 'What draws you to Acme?', type: 'textarea'},
      {id: 'team', label: 'Preferred team', type: 'text'}];
    const r = await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: ext, payload: {jobId, url: 'https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/x', fields}});
    const by = Object.fromEntries(r.json().fields.map((f: any) => [f.label, f.value]));
    assert.equal(by['Earliest start date'], 'June 2027', 'not the answer saved under the same id for another question');
    assert.equal(by['What draws you to Acme?'], 'Your pipelines team');
    assert.equal(by['Preferred team'], 'Data platform');
  } finally { await app.close(); db.close(); }
});
