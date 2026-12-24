// Needs you's OK button (owner's request): one press saves your answer on every job that asks the wording and
// gives the same per-job OK the job page's Questions step gives (allowConflict), from the dashboard only. Uses the saved
// Stripe form.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {buildSheet, forms} from '../../apps/server/src/forms.ts';
import {enroll} from '../../apps/server/src/auto.ts';

const form = JSON.parse(readFileSync('tests/fixtures/greenhouse-stripe-8212508-questions.json', 'utf8'));
const lists = (url: string) => url.endsWith('/education/degrees') ? ["Master's Degree", "Bachelor's Degree"] : url.includes('/schools') ? ['Example State University'] : ['Computer Science', 'Data Science'];
const get = async (url: string) => url.includes('?questions=true') ? form : {items: lists(url).map(text => ({text}))};

test('OK on these jobs: saved and OK\'d on each job asking it, never from the side panel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'needs-ok-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), app = Fastify(); forms(app, store);
  try {
    store.enqueue('import', 'manual', '8212508', {url: 'https://job-boards.greenhouse.io/stripe/jobs/8212508', title: 'Software Engineer', company: 'Stripe', location: 'US', text: 'Python.'});
    await new Worker(store).run(store.claim('t')!);
    const job = store.jobs()[0].id;
    await buildSheet(store, job, {get}); enroll(store, job, 'APPLY');
    db.prepare("UPDATE auto_apply SET state='left_for_you' WHERE job_id=?").run(job); // waiting on your answers
    const list = async () => (await app.inject('/api/v1/needs')).json().questions as any[];
    const q = (await list()).find(x => x.sensitive && /eligible to work/i.test(x.label));
    assert.ok(q, 'the eligibility question is open');
    const side = await app.inject({method: 'POST', url: '/api/v1/needs/ok', headers: {origin: 'chrome-extension://abc'}, payload: {key: q.key, value: 'Yes'}});
    assert.equal(side.statusCode, 403, 'the side panel can never give the OK');
    const r = (await app.inject({method: 'POST', url: '/api/v1/needs/ok', payload: {key: q.key, value: 'Yes'}})).json();
    assert.equal(r.okd, 1);
    assert.ok(db.prepare('SELECT 1 FROM job_answers WHERE job_id=? AND field_id=?').get(job, q.jobs[0].fieldId), 'saved on the job');
    assert.ok(!(await list()).some(x => x.key === q.key), 'no longer waiting on you');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/needs/ok', payload: {key: q.key, value: 'Yes'}})).statusCode, 409, 'already answered: nothing to OK');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
