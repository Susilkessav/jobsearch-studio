// Steady applying phase 2 (docs/archive/STEADY-APPLYING.md): the answer sweep. Studio reads the forms of every open
// APPLY job (never a LinkedIn page), and asks each question once by meaning: three wordings of "days in the office" are
// one question (the owner's decision 5), answered once for every job that asks it. A flipped wording stays its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {approvalKey, slotOf} from '../../apps/server/src/answers.ts';
import {answerNeed, needs, openPool, readPoolForms} from '../../apps/server/src/forms.ts';

test('one meaning, one key: office days, start date, relocation; flipped wordings and remote stay per wording', () => {
  const office = ['Working from the office at least 3 days per week is a requirement for this role. Will you be able to work from the office?',
    'This role requires 3 days per week (Tues through Thursday) on site. Are you able to meet this requirement?',
    'Please acknowledge this is an in office position based in San Francisco, CA.'];
  assert.deepEqual(office.map(approvalKey), ['onsite', 'onsite', 'onsite']);
  assert.deepEqual(['Start Date', 'If offered a position, how soon would you be available to start?'].map(approvalKey), ['start:date', 'start:date']);
  assert.equal(approvalKey('Are you willing to relocate for this role?'), 'relocate');
  assert.equal(approvalKey('Will you be able to work from the Plaid office at least 3 days per week, with or without a reasonable accommodation?'), 'onsite', '"with or without" flips nothing');
  assert.equal(approvalKey('Are you located in or near the city? If not, are you willing to relocate at your own expense?'), 'relocate', '"If not" flips nothing');
  assert.notEqual(approvalKey('Are you unable to work on site?'), 'onsite', 'a flipped wording is never grouped');
  assert.notEqual(approvalKey('What is your remote work preference?'), approvalKey('Do you prefer a hybrid work model?'), 'remote stays per wording');
  assert.equal(slotOf('Internship Term')?.slot, 'internship_term');
  assert.equal(slotOf('Please select your current state of residence.')?.slot, 'state', 'a state answer ("MA") never fills a Location box');
  assert.equal(slotOf('Location')?.slot, 'location');
});

test('the sweep reads open APPLY jobs\' forms (not LinkedIn) and one answer saves on every job that asks it', async () => {
  const db = database(':memory:'), store = new Store(db), w = new Worker(store);
  try {
    const add = async (company: string, url: string) => {
      store.enqueue('import', 'manual', url, {title: 'Data Engineer', company, location: 'Boston, MA', text: 'Python and SQL.', url});
      await w.run(store.claim('t')!);
      const job = store.jobs().find(j => j.company === company)!.id;
      store.event(job, 'triage', {verdict: 'APPLY'});
      return job;
    };
    const ids = [await add('Acme', 'https://acme.example/jobs/1'), await add('Beta', 'https://beta.example/jobs/2'), await add('Gamma', 'https://gamma.example/jobs/3')];
    const linkedin = await add('Delta', 'https://www.linkedin.com/jobs/view/123');
    const skip = await add('Omega', 'https://omega.example/jobs/9'); store.event(skip, 'triage', {verdict: 'SKIP'});
    assert.deepEqual(new Set(openPool(store)), new Set([...ids, linkedin]), 'a SKIP job is not in the pool');

    const wording: Record<string, string> = {acme: 'Will you be able to work from the office at least 3 days per week?',
      beta: 'This role requires 3 days per week on site. Are you able to meet this requirement?', gamma: 'Can you work in office in our Boston hub?'};
    const scanned: string[] = [];
    const scanPage = async (url: string) => { scanned.push(url); const k = new URL(url).hostname.split('.')[0];
      return {url, fields: [{id: 'first_name', label: 'First Name', type: 'text', required: true}, {id: 'q_office', label: wording[k], type: 'select', options: ['Yes', 'No'], required: true}]}; };
    const r = await readPoolForms(store, {scanPage});
    assert.equal(r.total, 3); assert.ok(!scanned.some(u => /linkedin/.test(u)), 'Studio never opens LinkedIn');

    const n = await needs(store, {all: true});
    const office = n.questions.filter(q => q.key === 'onsite');
    assert.equal(office.length, 1, 'three wordings, one question');
    assert.equal(office[0].jobs.length, 3);
    assert.equal((await needs(store)).questions.length, 0, 'Today\'s Needs you (the Auto-apply queue) is unchanged');

    const saved = await answerNeed(store, 'onsite', 'Yes', {all: true});
    assert.equal(saved.saved, 3);
    const kinds = db.prepare(`SELECT kind, count(*) n FROM job_events WHERE kind LIKE 'answers_s%' GROUP BY kind`).all() as {kind: string; n: number}[];
    assert.deepEqual(kinds.map(k => [k.kind, k.n]), [['answers_swept', 3]], 'a job you never started is not made an application');
    assert.equal((await needs(store, {all: true})).questions.filter(q => q.key === 'onsite').length, 0, 'answered once, gone everywhere');
  } finally { db.close(); }
});

// Hourly read-ahead (dashboard plan phase 8): only applications waiting in Auto-apply, through the employers'
// form APIs (never a browser page), so their questions reach Needs you before the run stops on them; a site saying
// slow down ends that hour's read.
test('read-ahead reads only queued applications\' forms, by API, and stops when a site says slow down', async () => {
  const db = database(':memory:'), store = new Store(db), w = new Worker(store);
  try {
    const add = async (company: string, url: string, queued: boolean) => {
      store.enqueue('import', 'manual', url, {title: 'Data Engineer', company, location: 'Boston, MA', text: 'Python and SQL.', url});
      await w.run(store.claim('t')!);
      const job = store.jobs().find(j => j.company === company)!.id;
      store.event(job, 'triage', {verdict: 'APPLY'});
      if (queued) db.prepare("INSERT INTO auto_apply (job_id, verdict, state, created_at, updated_at) VALUES (?, 'APPLY', 'scheduled', 1, 1)").run(job);
      return job;
    };
    // Greenhouse links, set after import so the import itself makes no request.
    const greenhouse = (job: string, board: string, n: number) => db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.url',?) WHERE job_id=?")
      .run(`https://job-boards.greenhouse.io/${board}/jobs/${n}`, job);
    greenhouse(await add('Acme', 'https://acme.example/jobs/1', true), 'acme', 1);
    greenhouse(await add('Beta', 'https://beta.example/jobs/2', true), 'beta', 2);
    greenhouse(await add('Gamma', 'https://gamma.example/jobs/3', false), 'gamma', 3);
    const asked: string[] = [];
    const slow = async (url: string): Promise<any> => { asked.push(url); throw new Error('Source returned HTTP 429; retry after 3600.'); };
    await readPoolForms(store, {get: slow, queued: true});
    assert.equal(asked.length, 1, 'the first refusal ends this hour\'s read');
    assert.ok(!asked.some(u => u.includes('gamma')), 'not Gamma: it is not waiting in Auto-apply');
    // A page that needs a browser is left for your sweep: nothing is opened, nothing fails.
    db.exec('DELETE FROM auto_apply'); await add('Delta', 'https://delta.example/jobs/4', true);
    await readPoolForms(store, {queued: true, get: async () => ({})});
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='form_schema'").get() as {n: number}).n, 0);
  } finally { db.close(); }
});
