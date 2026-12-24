// The safety review: approvals and saved answers were kept off other questions by lists of words to refuse, so
// any wording a list didn't name passed ("Have you ever been denied a visa?" got the sponsorship Yes). Now the whole
// question must be a reviewed plain wording (wordings.ts). Anything else asks, and adding any word to one makes it ask.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import {CONFLICTS, DIFFERENT, LOOKALIKES, SENSITIVE, YN} from '../fixtures/answers/review-wordings.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {needs} from '../../apps/server/src/forms.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {Store} from '../../apps/server/src/store.ts';
import {plainWording} from '../../apps/server/src/wordings.ts';
import {autoFixture} from './auto-fixture.ts';
import {allowConflict, answerConflict, approvalKey, approvalsToReview, heldReason, modelMay, resolve, sensitiveQuestion} from '../../apps/server/src/answers.ts';

const APPROVED: [string, string][] = [['Will you require sponsorship?', 'Yes'], ['Do you currently require sponsorship?', 'No'], ['Will you require sponsorship in the future?', 'Yes'],
  ['Will you now or in the future require sponsorship?', 'Yes'], ['Are you authorized to work in the US?', 'Yes'], ['Gender', 'Male'], ['Race', 'Asian'], ['Are you Hispanic or Latino?', 'No'],
  ['Veteran status', 'I am not a protected veteran'], ['Disability status', 'No, I do not have a disability'], ['Are you at least 18?', 'Yes'], ['Are you willing to relocate?', 'Yes'],
  ['Are you willing to work onsite 3 days a week?', 'Yes'], ['What is your earliest start date?', '2 weeks'], ['Pronouns', 'He/him']];
const open = (approved = APPROVED) => { useAuthorization('Yes', 'Yes'); const db = database(':memory:'), store = new Store(db);
  store.job = (() => ({company: 'Acme', location: 'Austin, TX'})) as any; // the job these forms are for
  const allow = (l: string, a: string, key = approvalKey(l)) => db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(key, l, a);
  for (const [l, a] of approved) allow(l, a);
  const one = (label: string, options?: string[] | null, location = 'Austin, TX') => resolve(store, [{id: 'q', label, type: options ? 'select' : 'text', required: true, ...(options ? {options} : {})}], {company: 'Acme', location})[0];
  const held = (label: string, value: string, options?: string[] | null) => heldReason(store, 'x', {id: 'q', label, value, options: options || undefined});
  return {db, store, allow, one, held}; };

test('the reviewer\'s other questions: none fills, none passes the check before Submit, none is suggested', () => {
  const {db, one, held} = open(), wrong: string[] = [];
  // "Gender"/"Race" with other options, and these two, are the plain question; only their options differ.
  const PLAIN = ['Race', 'Gender', 'Race / Ethnicity', 'Disability', 'Are you Hispanic or Latino?'];
  try {
    for (const l of LOOKALIKES) { const r = one(l, YN);
      if (r.approved || r.sensitive && (r.status === 'fill' || r.value)) wrong.push(`fills: ${l}`);
      if (sensitiveQuestion({label: l, options: YN})) for (const v of YN) if (!held(l, v, YN)) wrong.push(`passes ${v}: ${l}`); }
    for (const [l, o] of DIFFERENT.filter(([l]) => !PLAIN.includes(l))) { const r = one(l, o);
      if (r.approved || r.sensitive && r.value) wrong.push(`fills: ${l}`);
      if (sensitiveQuestion({label: l, options: o})) for (const v of o) if (!held(l, v, o)) wrong.push(`passes ${v}: ${l}`); }
    for (const [l, o, v] of [['Race', ['Asian American', 'White'], 'Asian American'], ['Gender', ['Male-to-female', 'Female'], 'Male-to-female'], ['Gender', ['Not Male', 'Female'], 'Not Male']] as const) {
      if (one(l, [...o]).status === 'fill') wrong.push(`fills: ${l} ${o}`); if (!held(l, v, [...o])) wrong.push(`passes: ${l} ${v}`); }
    assert.deepEqual(wrong, []);
  } finally { db.close(); }
});

// Right for this profile, so nothing to hold. Everything else in the list must be.
const RIGHT = new Set(['Are you legally authorised to work in the country in which this job is located?=No']);
test('no wrong or unreadable authorization answer passes, even approved under its own wording', () => {
  const {db, held, allow} = open([]), passes: string[] = [];
  try {
    for (const [l, v] of CONFLICTS) { db.prepare('DELETE FROM auto_answers').run(); allow(l, v); if (!RIGHT.has(`${l}=${v}`) && !held(l, v)) passes.push(`${l} = ${v}`); }
    assert.deepEqual(passes, []);
  } finally { db.close(); }
});

test('every listed question is sensitive by its words, id or options; ordinary ones that share a word are not', () => {
  useAuthorization('Yes', 'Yes');
  const missed = SENSITIVE.filter(([label, o]) => !sensitiveQuestion({label, options: o || undefined}) || !sensitiveQuestion({label, id: 'question_12', options: o || undefined}) || modelMay({label, options: o || undefined})).map(([l, o]) => `${l} ${o || ''}`);
  for (const id of ['gender', 'work_authorization_status', 'visa_sponsorship', 'disability-status', 'veteranStatus', 'requiresSponsorship', 'isUsCitizen', 'eeo[race]']) if (!sensitiveQuestion({label: 'Select', id})) missed.push(id);
  assert.deepEqual(missed, []);
  const ordinary = ['Do you have experience with Visa payment network integrations?', 'Have you worked at Visa before?', 'Have you worked with an executive sponsor?', 'Do you have experience sponsoring executives or working with an executive sponsor?',
    'Do you have experience teaching students with disabilities?', 'Have you taught disabled students?', 'Do you have experience hiring veterans?', 'Title', 'Current job title', 'Title of your last job', 'Do you have experience with healthcare software?',
    'How do you pay attention to detail?', 'Do you have legal work experience?', 'What right work environment helps you?', 'Languages', 'Average page load time you achieved', 'Package manager you use', 'Tell us about your management style'];
  assert.deepEqual(ordinary.filter(label => sensitiveQuestion({label})), []);
  assert.equal(sensitiveQuestion({label: 'Title', options: ['Engineer', 'Manager']}), null);
  assert.ok(sensitiveQuestion({label: 'Do you need sponsorship to work for Visa?'}), 'an ordinary phrase never hides a real one');
});

test('pay: the currency and period are part of the approval; a label that asks nothing is never approved', () => {
  const {db, store, allow, one, held} = open([]);
  try {
    allow('Desired salary ($)', '120000');
    for (const l of ['Desired salary (€)', 'Desired salary (£)', 'Desired salary (C$)', 'Desired hourly salary ($)']) { assert.notEqual(one(l).status, 'fill', l); assert.ok(held(l, '120000'), l); }
    assert.equal(held('Desired salary ($)', '120000'), null);
    // One amount for every plain wording of pay, from the eight wordings approved one by one before.
    for (const l of ['What is your desired salary?', 'What are your base salary expectations?', 'What are your total compensation expectations?',
      'Please share your base salary expectations.', 'Please state your annual base salary expectations.', 'What are your compensation expectations for this role?']) {
      const r = one(l, null); assert.deepEqual([r.status, r.value], ['fill', '120000'], l); assert.equal(held(l, '120000', null), null, l); }
    for (const l of ['What is your current salary?', 'What are your hourly rate expectations?', 'Are your salary expectations within the posted range?']) assert.notEqual(one(l, null).status, 'fill', l);
    for (const l of ['Please select one', 'Other', 'Yes/No', 'Select', 'Choose one:', 'Please select...', '请选择']) { allow(l, 'No', `old:${l}`);
      for (const o of [['Yes, I have a disability', 'No', 'Decline'], ['Yes I am a US citizen', 'No']]) { const r = one(l, o); assert.deepEqual([r.status, r.value], ['ask', null], l); assert.ok(held(l, 'No', o), l); } }
    allow('Which applies?', 'No');
    assert.notEqual(one('Which applies?', ['Yes, I have a disability', 'No', 'Decline']).status, 'fill', 'its words don\'t say what it asks');
    const review = approvalsToReview(store).map(a => a.question_text);
    for (const l of ['Please select one', 'Other', 'Yes/No']) assert.ok(review.includes(l), l);
  } finally { db.close(); }
});

test('an old approval whose question isn\'t plain stops covering others, stays stored, and is listed', () => {
  const {db, store, allow, one} = open([]);
  try {
    allow('Do you need relocation assistance?', 'No', 'relocate'); allow('Are you under 18 years of age?', 'No', 'age_18'); allow('Do you refuse to work onsite?', 'No', 'onsite');
    const before = JSON.stringify(db.prepare('SELECT * FROM auto_answers').all());
    for (const l of ['Are you willing to relocate?', 'Are you at least 18?', 'Are you willing to work onsite 3 days a week?']) assert.notEqual(one(l, YN).status, 'fill', l);
    assert.equal(one('Do you need relocation assistance?', YN).status, 'fill', 'its own wording still counts');
    assert.equal(approvalsToReview(store).length, 3);
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM auto_answers').all()), before);
  } finally { db.close(); }
});

test('US and elsewhere: a visa example or employer name is not a work country; two countries ask; a city needs to be a known US one', () => {
  useAuthorization('Yes', 'Yes');
  const tn = 'Will you now or in the future require sponsorship for an employment visa (e.g. H-1B, TN for Canada or Mexico, E-3 for Australia) to work in the United States?';
  assert.equal(answerConflict(tn, 'Yes'), null); assert.ok(answerConflict(tn, 'No'));
  for (const l of ['Are you authorized to work in the United States and Canada?', 'Will you require sponsorship to work in the US or the UK?', 'Are you authorized to work in London?', 'Are you authorized to work in Toronto, ON?', 'Are you authorized to work in Springfield?'])
    for (const a of YN) assert.ok(answerConflict(l, a), `${l} = ${a}`);
  for (const l of ['Are you authorized to work in Boston, MA?', 'Are you authorized to work in New York?', 'Are you authorized to work in New Mexico?']) assert.equal(answerConflict(l, 'Yes'), null, l);
});

// Realistic wordings from employers' forms, with the approval each should use.
const FILLS: string[] = [
  'Are you legally authorized to work in the United States?', 'Are you currently authorized to work in the United States?', 'Are you authorized to work lawfully in the United States for Acme?', 'Do you have the right to work in the United States?',
  'Are you legally eligible to work in the U.S.?', 'Are you authorized to be employed in the United States?', 'Are you eligible for employment in the US?', 'Can you legally work in the United States?', 'Are you authorized to work?',
  'Are you legally entitled to work in the US? *', 'Do you currently have authorization to work in the U.S.?', 'Are you authorised to work in the USA?',
  'Will you now or in the future require sponsorship for employment visa status (e.g., H-1B visa status)?', 'Do you now, or will you in the future, require immigration sponsorship for work authorization (e.g. H-1B)?',
  'Do you require visa sponsorship now or in the future?',
  'Will you now or in the future require Acme to sponsor you for an employment-based visa (e.g. H-1B)?', 'Do you or will you require visa sponsorship?', 'Will you now or at any point in the future require employer visa sponsorship (e.g., H-1B, TN, O-1)?',
  'Will you require sponsorship at any point in the future?',
  'Do you currently require sponsorship to work in the US?', 'Do you need visa sponsorship?', 'Will you require employer sponsorship to work in the United States?', 'Would you require H-1B sponsorship?',
  'Will you now or in the future require Flexport to commence ("sponsor") an immigration case in order to employ you (for example, H-1B or other employment-based immigration case)? This is sometimes called "sponsorship" for an employment-based visa status.',
  // The owner's approval: groups A and B.
  'Do you need, or will you need in the future, any immigration related support or sponsorship from Amazon in order to begin or continue employment with Amazon?', 'Will you now or in the future require sponsorship for employment visa status (e.g., H-1B, TN visa, etc.)?',
  "Will you now or in the future require Acme's sponsorship to continue or extend your current work authorization status?",
  'Will you, now or in the future, require Acme to sponsor a work visa or immigration case in order for you to work in the United States?', 'Will you now or in the future require Acme to sponsor an immigration case in order to employ you?',
  'Will you require company sponsorship now or in the future to maintain or extend your current work authorization status?', "Will you now or in the future require visa sponsorship to work in the country in which the job you're applying for is located?",
  'Do you now or will you in the future need an employer to sponsor you for a visa to work in the United States (e.g., H-1B, O-1, TN, E-3, etc.)?', 'Will you require work sponsorship now and/or in the future?',
  'Will you now or in the future require Acme to sponsor an employment visa on your behalf to commence or continue to work with us (e.g. H-1B visa status)?', 'Will you now or in the future require sponsorship of an H1B Visa by Acme?',
  'Will you require Stripe to sponsor you for a US work permit now or in the future?', 'Will you now, or in the future, require Aurora to sponsor you for an employment-based visa in order to employ you (e.g. H-1B visa)?',
  'Are you legally authorized to work in the country for which you are applying?', 'Are you legally authorized to work in the United States for our company?', 'Are you eligible and legally able to work in the United States?', 'Are you legally work authorized to work in the US?',
  'Are you at least 18 years of age?', 'Are you at least 18 years old?', 'Are you 18 years of age or older?', 'Are you over 18?',
  'Are you open to relocation?', 'Would you relocate for this role?', 'Are you willing to relocate to San Francisco, CA?', 'Are you able to relocate for this position?', 'Would you be open to relocating for this role?',
  'Are you able to work from our office 4 days per week?', 'Are you willing to work in-person in our NYC office?', 'Can you work onsite?', 'Can you work from the office 3 days a week?', 'Are you comfortable working in the office 3 days a week?', 'Are you able to be on site 4 days per week?',
  'This role requires in-office work. Can you meet this requirement?',
  // The job's country, for this Austin, TX job: the US (a job abroad or with no US-only location still asks).
  'Are you legally authorized to work in the country in which this role is located?',
  'When can you start?', 'What is your earliest available start date?', 'Earliest start date', 'Start Date', 'How soon can you start?', 'When would you be able to start?', 'Desired start date',
  'Gender', 'What is your gender?', 'Please select your gender.', 'Gender Identity', 'Race', 'Race/Ethnicity', 'Please identify your race', 'What is your race or ethnicity?', 'Are you Hispanic/Latino?', 'Hispanic or Latino', 'Are you Hispanic or Latino? (Required)',
  'Veteran Status', 'Protected Veteran Status', 'Please indicate your veteran status', 'Disability Status', 'Please select your disability status', 'Pronouns', 'What are your pronouns?', 'Please share your pronouns.'];
const OPTS = (l: string) => /gender/i.test(l) ? ['Female', 'Male', 'Decline to self-identify'] : /race|ethnic/i.test(l) && !/hispanic/i.test(l) ? ['White', 'Asian', 'Two or more races']
  : /veteran/i.test(l) ? ["I don't wish to answer", 'I am not a protected veteran', 'I identify as a protected veteran'] : /disab/i.test(l) ? ['Yes, I have a disability', 'No, I do not have a disability', 'I do not want to answer']
  : /pronoun|start|soon/i.test(l) && !/meet/i.test(l) ? null : YN;
// Each can be a different question, or needs something Studio can't know, so it asks.
const ASKS: [string, string][] = [
  // Filled until the second review.
  ['Will you now, or in the future, require sponsorship for employment visa status (e.g. H-1B, TN, OPT) to work legally in the United States?', 'OPT needs no employer sponsor'],
  ['Will you need visa sponsorship in the future to continue working in the US?', 'continuing isn\'t starting'],
  ['Are you legally authorized to work in the United States for any employer?', 'authorized today, or never needing sponsorship'],
  // Groups C and D of the owner's list: two readings, or about a status.
  ['Are you currently authorized to work for all employers in the country where this job is based?', 'any employer'], ['Do you have the unrestricted right to work in the United States?', 'unrestricted'],
  ['Are you independently authorized to work in the United States without restrictions or time limitations?', 'OPT ends'], ['Are you legally authorized to work in the U.S. without current or future sponsorship?', 'put in reverse'],
  ['Will you require immigration sponsorship to begin working for Acme?', 'today only'], ['Do you require any visas or work authorizations to work in California?', 'OPT is one'],
  ['Are you currently a F-1 visa holder on Optional Practical Training (OPT) or Curricular Practical Training (CPT)?', 'a status'], ['Will you require CPT (Curricular Practical Training) work authorization under an F-1 visa to work in this role?', 'CPT'],
  ['What is your current visa status?', 'a status'], ['Will you need visa sponsorship to work in the UK or US?', 'two countries'], ['Do you now or in the future require a visa transfer or sponsorship for employment visa status?', 'or a transfer'], ['Are you authorized to work in the US without sponsorship?', 'the same two readings'],
  ['Visa sponsorship', 'names a topic, asks nothing'], ['What gender do you identify as?', 'its options say Man, not Male'],
  ['Are you comfortable commuting to our office 3 days a week?', 'depends on where you live'], ['Are you willing to work from our Springfield office?', 'a city that isn\'t known to be in the US'], ['Are you a veteran?', 'a veteran, or a protected veteran'],
  ['Do you have now, or have you ever had, a disability?', 'your history'], ['Are you open to remote work?', 'remote is approved per wording'],
  ['Can you start within two weeks?', 'a yes or no about a deadline'], ['Are you willing to relocate at your own expense?', 'who pays']];

test(`plain wordings keep working: ${FILLS.length} fill and pass the check before Submit; ${ASKS.length} ask`, () => {
  const {db, one, held} = open(), bad: string[] = [];
  try {
    for (const l of FILLS) { const o = OPTS(l), r = one(l, o);
      const ok = r.status === 'fill' || r.slot === 'start_date' && r.status === 'confirm'; // a relative start date may be worked out today
      if (!ok || !r.value) bad.push(`asks: ${l} (${r.slot}, ${r.status})`); else if (r.status === 'fill' && held(l, r.value, o)) bad.push(`held: ${l}`); }
    for (const [l] of ASKS) if (one(l, /gender/i.test(l) ? ['Man', 'Woman', 'Non-binary'] : /salary/.test(l) ? null : YN).status === 'fill') bad.push(`fills: ${l}`);
    assert.deepEqual(bad, []);
  } finally { db.close(); }
});

test('property: any word or clause added anywhere to a plain wording makes it ask', () => {
  // The job these forms are for is in Austin, TX (line 23), so "the country" of the role is the US.
  const bad: string[] = [], key = (l: string) => plainWording(l, 'Acme', true, 'Austin, TX');
  for (const l of FILLS) { assert.ok(key(l), l); const ws = l.split(' ');
    for (const extra of ['zorp', 'Zorp', 'denied', 'never', 'refuse to', 'opposed', 'your spouse', 'assistance', 'previously', 'temporary', 'limited to', 'non', 'Dublin', '中文', '≠', '<'])
      for (let i = 0; i <= ws.length; i++) { const changed = [...ws.slice(0, i), extra, ...ws.slice(i)].join(' '); if (key(changed)) bad.push(changed); }
    for (const clause of ['Please explain.', 'If not, tell us why.', 'Or do you refuse?', 'We cannot sponsor visas.', 'in Canada', 'and Mexico']) for (const x of [`${l} ${clause}`, `${clause} ${l}`]) {
      const k = key(x); if (k) bad.push(x); } }
  assert.deepEqual(bad, []);
  const t = Date.now(); key(`Will you require ${'visa status '.repeat(60)}sponsorship for ${'visa or status and '.repeat(40)}zorp?`); key(`Do you require sponsorship ${'for a visa '.repeat(90)}zorp`);
  assert.ok(Date.now() - t < 500, 'a long, odd label is still quick');
});

test('/ready holds the review\'s questions with every approval in place, and never stores or shows their answers', async () => {
  useAuthorization('Yes', 'Yes');
  const fx = await autoFixture();
  try {
    const url = 'https://job-boards.greenhouse.io/acme/jobs/111', id = await fx.add('Acme', url);
    for (const [l, a] of APPROVED) fx.db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(approvalKey(l), l, a);
    await fx.act(id, 'schedule'); const run = await fx.next();
    const fields = ['Have you ever been denied a visa?', 'Are there any restrictions on your right to work in the US?', 'This position is not eligible for visa sponsorship. Do you meet this requirement?',
      'Are you authorized to work in the United States and Canada?', 'Are you legally entitled to work in the US without restriction?'].map((label, i) => ({id: `q${i}`, label, value: 'Yes', options: YN}));
    for (const f of fields) { const r: any = await fx.ready(run, {fields: [f]}); assert.equal(r.ok, false, f.label); assert.ok(!r.dispatchId); assert.ok(JSON.stringify(r).includes(f.label.slice(0, 40)), f.label); }
    // Approved for this job and OK'd, so a packet can be made: its value still isn't in it.
    const last = fields[4];
    fx.db.prepare('INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,?,?,?,?)').run(id, last.id, last.label, 'Yes', Date.now() + 1e9);
    allowConflict(fx.store, id, last.label, 'Yes');
    const r: any = await fx.ready(run, {fields: [last]});
    assert.ok(!JSON.stringify(r).includes(last.label.slice(0, 40)), JSON.stringify(r));
    const packets = [...fx.db.prepare('SELECT packet_json p FROM auto_packet_reviews').all(), ...fx.db.prepare('SELECT packet_json p FROM auto_dispatches').all()] as {p: string}[];
    assert.ok(packets.length);
    for (const {p} of packets) for (const a of JSON.parse(p).answers.filter((x: any) => x.label === last.label)) assert.equal(a.value, null);
  } finally { await fx.close(); }
});

test('a label that asks nothing: one answer is never an OK for another field, on this form or another job\'s', async () => {
  const {db, store} = open([]); delete (store as any).job;
  const dis = ['Yes, I have a disability', 'No', 'Decline'], cit = ['Yes, I am a US citizen', 'No'], app = await createApp(store);
  try {
    const ids: string[] = [];
    for (const n of ['Acme', 'Beta']) { store.enqueue('import', 'manual', n, {url: `https://careers.example.com/${n}`, title: 'Data Engineer', company: n, location: 'Boston, MA', text: 'Python'});
      await new Worker(store).run(store.claim('t')!); const id = store.jobs().find(j => j.company === n)!.id; ids.push(id);
      store.event(id, 'form_schema', {ats: 'page', board: n, fetchedAt: Date.now(), fields: [{id: n, label: 'Please select one', type: 'select', required: true, section: 'question', options: n === 'Acme' ? dis : cit}]});
      db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','left_for_you',1,1)").run(id); }
    assert.deepEqual((await needs(store)).questions.map(q => q.jobs.length), [1, 1]);
    db.prepare("INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,'Acme','Please select one','No',?)").run(ids[0], Date.now());
    const held = (id: string, options: string[]) => heldReason(store, ids[0], {id, label: 'Please select one', options, value: 'No'});
    assert.equal(held('Acme', dis), null); assert.ok(held('other', cit), 'another field with the same label');
    const r = await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()},
      payload: {jobId: ids[0], auto: true, fields: [{id: 'Acme', label: 'Please select one', type: 'select', options: dis}, {id: 'other', label: 'Please select one', type: 'select', options: cit}]}});
    assert.deepEqual(r.json().fields.map((f: any) => f.value), ['No', null]);
  } finally { await app.close(); db.close(); }
});
