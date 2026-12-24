// Universal filling, step 4: a job on a site with no form data of its own (here a company careers page) gets its form
// read the way the extension reads it, ahead in a hidden browser (stood in here) or from your Fill there, so its
// Questions step, drafts and Needs you work as on Greenhouse. Workday's step pages are not taken as the whole form.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {buildSheet} from '../../apps/server/src/forms.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

const fields = [
  {id: 'fname', label: 'Full name', type: 'text', required: true}, {id: 'mail', label: 'Email', type: 'text', required: true},
  {id: 'cv', label: 'Resume/CV', type: 'file', required: true}, {id: 'why', label: 'Why do you want to work at Acme?', type: 'textarea', required: true},
  {id: 'stamp', label: 'x', type: 'text', pageOnly: true},
];

test('a company-site job gets its form read ahead, and a Fill there keeps what it read', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {url: 'https://careers.acme.example/jobs/42', title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python and SQL. '.repeat(20)});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const opened: string[] = [];
  const scanPage = async (url: string) => { opened.push(url); return {url: url + '/apply', fields}; };
  const app = await createApp(store);
  try {
    const sheet = (await buildSheet(store, jobId, {scanPage}))!;
    assert.deepEqual(opened, ['https://careers.acme.example/jobs/42']);
    assert.equal(sheet.rows.length, 4, 'the page-only field is left out');
    const row = (l: string) => sheet.rows.find(r => r.label.startsWith(l))!;
    assert.equal(row('Email').status, 'fill'); assert.equal(row('Resume/CV').status, 'fill', 'your linked resume');
    assert.equal(row('Why do you want').status, 'ask', 'a written question waits for a draft you OK');
    // Later the site shows no form to the hidden browser: the sheet keeps the last reading instead of vanishing.
    assert.ok(await buildSheet(store, jobId, {scanPage: async () => null, refresh: true}));

    const ext = {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()};
    const forms = () => db.prepare("SELECT count(*) n FROM job_events WHERE job_id=? AND kind='form_schema'").get(jobId) as any;
    const before = forms().n, more = [...fields, {id: 'start', label: 'Earliest start date', type: 'text', required: false}];
    await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: ext, payload: {jobId, url: 'https://careers.acme.example/jobs/42/apply', fields: more}});
    assert.equal(forms().n, before + 1, 'the Fill that saw a new question becomes the form');
    await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: ext, payload: {jobId, url: 'https://careers.acme.example/jobs/42/apply', fields: more}});
    assert.equal(forms().n, before + 1, 'the same fields again add nothing');
    await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: ext, payload: {jobId, url: 'https://acme.wd5.myworkdayjobs.com/x/job/1/apply', fields: fields.slice(0, 2)}});
    assert.equal(forms().n, before + 1, 'a Workday step page is not the whole form');
  } finally { await app.close(); db.close(); }
});
