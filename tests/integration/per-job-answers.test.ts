// Universal applying 0.6: three kinds of answer were carried where they can't go. A "Yes" about commuting to Austin
// filled Billerica (it was read as willingness to work on site); a signed name and date were saved and reused on other
// forms; and "Have you worked here before?" reused another employer's answer, and said No for a place you volunteered at.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {buildSheet, needs, saveAnswers} from '../../apps/server/src/forms.ts';
import {approvalKey, heldAnswer, modelMay, norm, resolve, slotOf} from '../../apps/server/src/answers.ts';

const YN = ['Yes', 'No'], field = (label: string, options?: string[], id = 'q') => ({id, label, type: options ? 'select' : 'text', required: true, ...(options ? {options} : {})});
const open = () => { useAuthorization('Yes', 'Yes'); const db = database(':memory:'), store = new Store(db);
  return {db, store, save: (l: string, a: string) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,1)").run(l, norm(l), l, a),
    allow: (l: string, a: string, key = approvalKey(l)) => db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(key, l, a),
    one: (l: string, company = 'Acme', options: string[] | undefined = YN) => resolve(store, [field(l, options)], {company})[0],
    job: async () => { store.enqueue('import', 'manual', 'acme', {url: 'https://careers.example.com/jobs/1', title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python. '.repeat(30)});
      await new Worker(store).run(store.claim('t')!); return store.jobs()[0].id; }};
};

test('a commute or where-you-live answer for one city never fills another; willingness to work on site still does', async () => {
  const {db, store, save, allow, one, job} = open();
  try {
    const austin = 'Do you live within commuting distance of our Austin office?', office = 'Can you work from our office 3 days a week?';
    save(austin, 'Yes'); save('Do you live within 50 miles of our San Francisco hub?', 'No'); save('Do you live near the office?', 'Yes');
    allow(austin, 'Yes', 'onsite'); allow('Do you live near the office?', 'Yes', norm('Do you live near the office?')); // as approved before this change
    for (const l of ['Do you live within commuting distance of our Billerica office?', 'Can you commute to Billerica, MA?', austin, 'Do you live near the office?', 'Are you located close to our Boston office?',
      'Are you local to the Boston area?', 'Is Billerica within a reasonable commute for you?']) {
      const r = one(l); assert.deepEqual([r.status === 'fill', r.source === 'answer'], [false, false], `${l}: ${r.status} ${r.value} ${r.source}`);
    }
    assert.notEqual(one('Do you live within 50 miles of our Denver hub?').value, 'No', 'San Francisco\'s No is not Denver\'s');
    assert.notEqual(one(office).status, 'fill', 'a commute approval is not willingness to work on site');
    allow(office, 'Yes', 'onsite-2');
    assert.deepEqual([one(office).value, one('Are you able to be on site 4 days per week?').value, one('This role requires in-office work. Can you meet this requirement?').value], ['Yes', 'Yes', 'Yes']);
    assert.notEqual(one('Can you commute to Billerica, MA?').status, 'fill', 'nor the other way round');
    const jobId = await job(), l = 'Can you commute to Billerica, MA?';
    assert.match(heldAnswer(store, jobId, {id: 'q', label: austin, value: 'Yes'})!, /isn't approved/);
    saveAnswers(store, jobId, [{id: 'q', label: l, value: 'Yes'}]);
    assert.equal(heldAnswer(store, jobId, {id: 'q', label: l, value: 'Yes'}), null, 'your answer for this job counts');
    assert.ok(!db.prepare('SELECT 1 FROM profile_answers WHERE question_key=?').get(norm(l)), 'and is kept for this job only');
  } finally { db.close(); }
});

test('a signed name and date always ask, and are never saved or reused', async () => {
  const {db, store, save, allow, one, job} = open(); const app = await createApp(store);
  try {
    const SIGNED: [string, string][] = [['Signature', 'q'], ['Electronic signature', 'q'], ["Today's date", 'q'], ['Date signed', 'q'], ['Date', 'q'], ['Signature date', 'q'], ['Type your full name to sign', 'q'],
      ['Name', 'selfIdentifiedDisabilityData--name'], ['Date', 'selfIdentifiedDisabilityData--dateSignedOn'], ['Voluntary self-identification of disability: your name', 'q']];
    for (const [l, id] of SIGNED) assert.equal(slotOf(l, id)?.slot, 'signature', `${l} (${id})`);
    for (const l of ['Name', 'Full name', 'Start date', 'Graduation date', 'Date of birth', 'Disability Status', 'Have you signed a non-compete agreement?', 'Date available to start']) assert.notEqual(slotOf(l, 'q')?.slot, 'signature', l);
    save("Today's date", '11/01/2026'); save('Date', '11/01/2026'); allow("Today's date", '11/01/2026'); allow('Signature', 'Alex Sample');
    for (const l of ["Today's date", 'Date', 'Signature']) assert.deepEqual([one(l, 'Acme', undefined).status, one(l, 'Acme', undefined).value], ['ask', null], l);
    assert.equal(modelMay({label: 'Name', id: 'selfIdentifiedDisabilityData--name'}), false);

    const jobId = await job(), fields = SIGNED.slice(0, 3).map(([l], i) => field(l, undefined, `s${i}`));
    store.event(jobId, 'form_schema', {ats: 'page', board: 'x', fetchedAt: Date.now(), fields: fields.map(f => ({...f, section: 'question'}))});
    saveAnswers(store, jobId, [{id: 's2', label: "Today's date", value: '11/30/2026'}]);
    const ext = {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()};
    await app.inject({method: 'POST', url: '/api/v1/extension/answers', headers: ext, payload: {label: 'Signature date', value: '11/30/2026'}});
    assert.equal(db.prepare('SELECT count(*) FROM job_answers').pluck().get(), 0);
    assert.equal(db.prepare("SELECT count(*) FROM profile_answers WHERE answer_text='11/30/2026'").pluck().get(), 0);
    // One saved for the job before this change is stale by the day it's sent, so it isn't used either.
    db.prepare("INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,'s2',?,'11/01/2026',1)").run(jobId, "Today's date");
    const page = (await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: ext, payload: {jobId, fields}})).json().fields;
    for (const rows of [page, (await buildSheet(store, jobId, {cached: true}))!.rows]) assert.deepEqual(rows.map((r: any) => [r.status, r.value]), [['ask', null], ['ask', null], ['ask', null]]);
    assert.match(heldAnswer(store, jobId, {id: 's2', label: "Today's date", value: '11/01/2026'})!, /sign/);
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','left_for_you',1,1)").run(jobId);
    assert.deepEqual((await needs(store)).questions.map(q => q.page), [true, true, true], 'signed on the employer page, with no answer box to save');
  } finally { await app.close(); db.close(); }
});

test('worked or applied here before: only for the employer named, never another\'s answer, never No where you volunteered', () => {
  const {db, save, one} = open();
  try {
    assert.equal(one('Have you previously worked at Northwind?', 'Northwind').value, 'No');
    assert.equal(one('Have you ever worked for us before?', 'Northwind').value, 'No');
    save('Have you previously worked at Northwind?', 'Yes'); save('Have you worked here before?', 'Yes'); save('Are you currently a Northwind employee?', 'Yes');
    assert.equal(one('Have you previously worked at Contoso?', 'Contoso').value, 'No', 'Northwind\'s answer is not Contoso\'s');
    assert.notEqual(one('Have you worked here before?', 'Contoso').source, 'answer', '"here" was another employer');
    assert.equal(one('Are you currently a Contoso employee?', 'Contoso').value, 'No');
    assert.equal(one('Have you ever worked for Deloitte?', 'Northwind').status, 'ask', 'an employer that isn\'t this one');
    // Facts hold a volunteer role there: not employment, and No isn't the whole truth either.
    for (const l of ['Have you previously worked at Mapleroot?', 'Are you currently a Mapleroot employee?', 'Have you worked for us before?', 'Are you a former employee of Mapleroot?'])
      assert.deepEqual([one(l, 'Mapleroot').status, one(l, 'Mapleroot').value], ['ask', null], l);
    for (const l of ['Have you applied to Northwind before?', 'Have you previously applied for a role here?', 'Have you interviewed with us in the past 12 months?', 'Do you have any relatives who work at Northwind?', 'Are you related to a current employee?',
      'Is a family member employed by Northwind?']) {
      const r = one(l, 'Northwind'); assert.deepEqual([r.status, r.value, modelMay(r)], ['ask', null, false], l);
    }
    assert.equal(one('Do you know anyone who works at Northwind?', 'Northwind').slot, 'referral');
    assert.notEqual(one('Have you applied machine learning before?', 'Northwind').slot, 'applied_before', 'a skill question');
  } finally { db.close(); }
});
