// Phase 25, "Prepare these applications": each picked job is triaged and prepared like Prepare does it, and one
// summary says where each stands from the job's own records: a skipped fit, a resume being written, then ready with
// the questions left for you and a required cover letter still needed. It approves nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

const GOOD = `Data Engineer (New Grad)\nRequirements\nExperience with Python, SQL and Airflow data pipelines.\nBachelor's or Master's degree in Computer Science.\n0-2 years of experience.`;
const POSTDOC = `Postdoctoral Researcher\nRequirements\nPhD required in Computer Science. Postdoctoral appointment for two years.`;

test('Prepare these applications: triage each, one summary from the records, nothing approved', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9'; // no model in this test: a letter draft fails fast and stays "needed"
  const db = database(':memory:'), store = new Store(db);
  for (const [c, t] of [['Acme', GOOD], ['Lab', POSTDOC]]) {
    store.enqueue('import', 'manual', c, {title: t.split('\n')[0], company: c, location: 'Boston, MA, US', text: t});
    await new Worker(store).run(store.claim('t')!);
  }
  const acme = store.jobs().find(j => j.company === 'Acme')!.id, lab = store.jobs().find(j => j.company === 'Lab')!.id;
  // Acme's form (read earlier): a required cover letter and a question only you can answer.
  store.event(acme, 'form_schema', {ats: 'greenhouse', fetchedAt: Date.now(), fields: [
    {id: 'cover_letter', label: 'Cover Letter', type: 'file', required: true, section: 'question'},
    {id: 'question_1', label: 'Why do you want to work at Acme?', type: 'textarea', required: true, section: 'question'}]});
  const app = await createApp(store);
  const tailors = () => (db.prepare("SELECT count(*) n FROM tasks WHERE kind='tailor'").get() as {n: number}).n;
  try {
    // A long pick goes 10 at a time into one batch: the second request adds Lab to the batch Acme started.
    let r = (await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [acme]}})).json();
    r = (await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [lab], batch: r.batch}})).json();
    assert.deepEqual(r.jobs.map((j: any) => j.jobId).sort(), [acme, lab].sort(), 'one batch, both jobs');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [lab], batch: 'nope'}})).statusCode, 404);
    const row = (id: string) => r.jobs.find((j: any) => j.jobId === id);
    assert.equal(row(lab).status, 'skipped'); assert.match(row(lab).why[0], /SKIP/);
    assert.match(row(acme).verdict, /^APPLY/);
    assert.deepEqual([row(acme).status, row(acme).steps.resume], ['working', 'being written'], 'the resume is queued, not awaited');
    // The resume lands (the worker's tailor task): ready for review, with what's left for you.
    db.prepare("UPDATE tasks SET state='succeeded' WHERE kind='tailor' AND entity_id=?").run(acme);
    store.event(acme, 'resume_drafted', {ok: true, fails: []});
    await new Promise(res => setTimeout(res, 300)); // the letter draft's failed attempt finishes
    r = (await app.inject({url: '/api/v1/prepare/latest'})).json();
    assert.deepEqual([row(acme).status, row(acme).steps.resume, row(acme).steps.cover], ['needs you', 'ready for review', 'needed']);
    assert.ok(row(acme).steps.questions.includes('Why do you want to work at Acme?'));
    assert.equal(r.summary, '1 needs you, 1 skipped');
    assert.equal((db.prepare('SELECT count(*) n FROM artifacts WHERE approved_at IS NOT NULL').get() as any).n, 0, 'nothing approved');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: []}})).statusCode, 400);
    const before = tailors();
    const repeated = await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [acme, lab]}});
    assert.equal(repeated.statusCode, 200, repeated.body);
    assert.deepEqual(repeated.json().jobs.map((j: any) => j.jobId).sort(), [acme, lab].sort());
    assert.equal(tailors(), before, 'recent preparation work is reused');
    const again = await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [acme], batch: repeated.json().batch}});
    assert.equal(again.json().jobs.length, 2, 'each job occurs once in a batch');
    assert.equal((await app.inject({url: '/api/v1/prepare/latest'})).statusCode, 200);
    store.event(lab, 'prepare_batch', {batch: 'partial-failure', error: 'The fit check could not finish.'});
    const partial = await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [lab]}});
    assert.equal(partial.statusCode, 200, partial.body);
    assert.deepEqual(partial.json().jobs[0].why, ['The fit check could not finish.']);
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: ['missing']}})).statusCode, 404);
    assert.equal((await app.inject({url: '/api/v1/prepare/latest'})).json().batch, partial.json().batch, 'an empty batch never replaces the latest valid one');
  } finally { await app.close(); db.close(); delete process.env.OLLAMA_URL; }
});
