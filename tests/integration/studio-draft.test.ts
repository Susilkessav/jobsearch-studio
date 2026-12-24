// ✦ Studio draft on the application sheet: an optional written question (left blank by the sheet, as on Kira's Ashby
// form) is drafted on your click by the fact-checked writer, put in the box, and saved only by you.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {openRows} from '../../apps/server/src/forms.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

const JD = 'Data Engineer\nRequirements\nPython, Spark and Databricks pipelines on Azure\nSQL';
const INTEREST = 'Why Acme? What excites you about building data pipelines with us? (Max 150 words)';
const INTEREST_ID = 'hiring-manager-message-input';
const ANSWER = "At Copperfern I moved 7 PySpark pipelines to Databricks, taking in 18M+ parcel scans a day. That's the pipeline work Acme's team does.";

test('Studio draft: optional written questions are drafted on click and automatically, never on Today; sensitive ones never', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9'; // no model while the job is imported
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'Acme', {title: 'Data Engineer', company: 'Acme', location: 'Boston, MA, US', text: JD});
  await new Worker(store).run(store.claim('t')!);
  const jobId = store.jobs()[0].id;
  store.event(jobId, 'form_schema', {ats: 'ashby', board: 'acme', fetchedAt: Date.now(), fields: [
    {id: INTEREST_ID, label: INTEREST, type: 'textarea', required: false, section: 'question'},
    {id: 'spons', label: 'Will you now or in the future require visa sponsorship?', type: 'textarea', required: false, section: 'question'}]});
  const prompts: string[] = [];
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { prompts.push(JSON.parse(b).messages[0].content);
    res.end(JSON.stringify({message: {content: JSON.stringify({answers: [{id: INTEREST_ID, answer: ANSWER, evidence: 'Moved 7 PySpark data pipelines to Azure Synapse and Databricks'}]})}})); }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  process.env.OLLAMA_URL = `http://127.0.0.1:${(srv.address() as any).port}`;
  const app = await createApp(store);
  try {
    const sheet = (await app.inject({url: `/api/v1/jobs/${jobId}/application`})).json();
    assert.equal(sheet.rows.find((r: any) => r.id === INTEREST_ID).status, 'skip', 'optional questions are still left blank by default');
    const d = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/draft`, payload: {id: INTEREST_ID}})).json();
    assert.equal(d.value, ANSWER); assert.match(d.note, /Drafted from your facts/);
    assert.match(prompts[0], /What excites you about building data pipelines with us/); assert.match(prompts[0], /JOB DESCRIPTION \(Data Engineer at Acme\)/);
    assert.equal((db.prepare('SELECT count(*) n FROM job_answers').get() as any).n, 0, 'nothing is saved until you Save');
    const reopened = (await app.inject({url: `/api/v1/jobs/${jobId}/application`})).json();
    assert.equal(reopened.rows.find((r:any) => r.id === INTEREST_ID).value, ANSWER);
    // A field only the page shows (side panel on the posting): drafted from its label.
    const p = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/draft`, payload: {id: 'page-42', label: INTEREST, type: 'textarea'}})).json();
    assert.equal(p.value, null, 'the stub answers only the saved field id'); assert.equal(prompts.length, 2);
    // Automatic drafts (the studio opening the form) cover the optional written question too, for your OK.
    const auto = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/suggest`, payload: {fresh:true}})).json();
    const why = auto.rows.find((r: any) => r.id === INTEREST_ID);
    assert.deepEqual([why.status, why.source, why.value], ['confirm', 'model', ANSWER]);
    assert.notEqual(auto.rows.find((r: any) => r.id === 'spons').source, 'model', 'the sensitive one is never drafted');
    assert.ok(!(await openRows(store, jobId)).some((r: any) => r.id === INTEREST_ID), 'an optional draft never goes on Today or holds up an application');
    // The side panel on the posting gets that draft as a suggestion, matched by wording when the page's id differs.
    const ext = {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()};
    const page = (await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: ext, payload: {jobId, fields: [
      {id: '_systemfield_why', label: INTEREST, type: 'textarea'}]}})).json().fields[0];
    assert.deepEqual([page.status, page.source, page.value], ['confirm', 'model', ANSWER]);
    const reference = (await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: ext, payload: {jobId, fields: [
      {id: 'reference-company', label: 'Company of your reference', type: 'textarea'}]}})).json().fields[0];
    assert.match(reference.note, /asks about someone else/);
    const s = await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/draft`, payload: {id: 'spons'}});
    assert.equal(s.statusCode, 400, 'a sensitive question never goes to the model'); assert.equal(prompts.length, 3);
    process.env.OLLAMA_URL = 'http://127.0.0.1:9';
    const failed = (await app.inject({method:'POST', url:`/api/v1/jobs/${jobId}/application/draft`, payload:{id:INTEREST_ID}})).json();
    assert.match(failed.note, /No AI model is running/);
  } finally { srv.close(); await app.close(); db.close(); delete process.env.OLLAMA_URL; }
});
