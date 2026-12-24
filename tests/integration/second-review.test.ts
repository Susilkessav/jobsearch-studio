// The second safety review. H2: a sponsorship "No" about today covered OPT, CPT and "immigration related
// support". H3: whole families of sensitive questions weren't recognised. M1: "Email of reference" and "Emergency
// contact phone" got the owner's own. L2: a few complete, common wordings asked for no reason.
import {sample, useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {approvalKey, heldReason, modelMay, norm, resolve, sensitiveQuestion} from '../../apps/server/src/answers.ts';
import {plainWording} from '../../apps/server/src/wordings.ts';

const YN = ['Yes', 'No'];
const open = () => { useAuthorization('Yes', 'Yes'); const db = database(':memory:'), store = new Store(db), job = {company: 'Acme', location: 'San Francisco, CA'};
  return {db, store, job, allow: (l: string, a: string) => db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(approvalKey(l), l, a),
    save: (l: string, a: string) => db.prepare("INSERT OR REPLACE INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,1)").run(l, norm(l), l, a),
    one: (label: string, options?: string[], id = 'q') => resolve(store, [{id, label, type: options ? 'select' : 'text', required: true, options}], job)[0],
    held: (label: string, value: string, options?: string[], id = 'q') => heldReason(store, 'none', {id, label, value, options})}; };

test('H2: a piece that can change the true answer is not shared, at fill or before Submit', () => {
  const {db, allow, one, held} = open(), bad: string[] = [];
  try {
    allow('Do you currently require visa sponsorship?', 'No'); allow('Will you require visa sponsorship?', 'Yes'); allow('Will you now or in the future require sponsorship?', 'Yes'); allow('Are you authorized to work in the US?', 'Yes'); allow('Gender', 'Male'); allow('Race', 'Asian');
    for (const start of ['Do you currently require', 'Will you require', 'Will you now or in the future require'])
      for (const rest of ['visa sponsorship (e.g., OPT, CPT, STEM OPT, H-1B)', 'sponsorship for OPT or CPT', 'sponsorship, including OPT or STEM OPT', 'sponsorship (F-1 OPT)', 'any immigration related support or sponsorship', 'sponsorship to continue working in the US',
        'sponsorship to begin working in the US', 'visa sponsorship (TN, E-3)', 'sponsorship such as O-1', 'sponsorship (L-1 visa status)', 'sponsorship or visas', 'sponsorship (H-1B, etc.)', 'sponsorship from your employer']) {
        const l = `${start} ${rest}?`;
        // Asked about now OR later, these three are Yes whichever they mean (owner's approval); No is still held.
        if (/now or in the future/.test(start) && /^(any immigration related support or sponsorship|sponsorship to continue working in the US|sponsorship \(H-1B, etc\.\))$/.test(rest)) {
          const r = one(l, YN); if (r.status !== 'fill' || r.value !== 'Yes' || held(l, 'Yes', YN) || !held(l, 'No', YN)) bad.push(`approved, but: ${l}`); continue; }
        if (one(l, YN).status === 'fill') bad.push(`fills: ${l}`); for (const v of YN) if (!held(l, v, YN)) bad.push(`passes ${v}: ${l}`); }
    for (const l of ['Are you authorized to work in the US on a full time basis?', 'Are you permitted to work for Acme?', 'Are you eligible for employment?', 'Are you allowed to work?', 'Sex', 'Ethnicity', 'Are you a protected veteran?', 'What is your salary?', 'Minimum salary', 'Total compensation'])
      if (plainWording(l, 'Acme', true)) bad.push(`shared: ${l}`);
    assert.deepEqual(bad, []);
    for (const l of ['Will you now or in the future require sponsorship for employment visa status (e.g. H-1B visa status)?', 'Do you currently require visa sponsorship (e.g., H-1B)?', 'Will you now or in the future require sponsorship (H-1B, TN or O-1)?', 'Will you require H-1B sponsorship to work in the US?'])
      assert.equal(one(l, YN).status, 'fill', l);
  } finally { db.close(); }
});

// Desired pay is one answer for every plain wording (owner's decision): "Target compensation" gets it, never
// current or hourly pay.
test('a saved "within 60 days" or pay answer is never suggested for another deadline or kind of pay', () => {
  const {db, save, one} = open();
  try { save('Are you able to start within 60 days?', 'Yes'); save('Desired salary', '55555');
    assert.equal(one('Are you able to start within 7 days?', YN).value, null); assert.equal(one('Target compensation').value, '55555');
    for (const l of ['Current salary', 'Desired hourly rate', 'Current CTC']) assert.notEqual(one(l).value, '55555', l);
  } finally { db.close(); }
});

const FAMILIES: Record<string, string[]> = {
  work: ['Can you work in the US without employer support?', 'Can you work in the US?', 'Do you need employer support to work in the US?', 'Are you free to work in the U.S. for any company?', 'Do you have the legal ability to accept employment in the US?', 'Could you work in America tomorrow?',
    'Are your working papers in order?', 'What is your right-to-live status?', 'Are you able to work for another employer?', 'Do you have work rights?', 'Do you currently live in the US legally?', 'What is your residency status?', 'Are you E-Verify eligible?'],
  help: ['Do you need us to file a petition?', 'Will we need to petition for your status?', 'Will you need an H1-B transfer?', 'Would you need immigration assistance?', 'Do you need help from us to stay in the US?', 'Will our lawyers need to do any paperwork for you to work here legally?',
    'Will you need a green card process started?', 'Would you want us to start PERM for you?', 'Do you need an I-140 filed?', 'Is company assistance needed for you to remain in the country?', 'Would you need a labor certification?', 'Will a visa transfer be needed?'],
  pay: ['Expected package', 'What is your target comp?', 'Comp expectations', 'What are your financial expectations?', 'Desired hourly', 'Desired annual income', 'What total package are you looking for?', 'How much do you expect to earn?', 'Your ideal bonus', 'Current CTC and expected CTC',
    'What day rate do you charge?', 'Equity expectations', 'What would you like to be paid?', 'Monetary requirements', 'Expected remuneration'],
  age: ['Are you 40 or older?', 'Are you over 40?', 'Are you at least 21?', 'Are you under 25?', 'Are you 18?', 'Are you 18 or over?', 'Are you between 18 and 24?', 'Are you older than 65?', 'Have you reached the age of 21?', 'Are you of legal working age?', 'Are you 55 years old or above?', 'Were you born before 1985?', 'Have you turned 30?', 'Which generation are you (Gen Z, Millennial)?'],
  orientation: ['Are you queer?', 'Are you gay?', 'Are you lesbian, gay or bisexual?', 'Do you identify as asexual?', 'Are you heterosexual?', 'Are you straight?', 'Are you pansexual?', 'What is your sexuality?', 'Are you intersex?', 'Do you identify as non-binary?', 'Are you genderqueer?', 'Are you Two-Spirit?'],
  traits: ['Skin color', 'What is your skin tone?', 'Complexion', 'Ancestry', 'Heritage', 'What is your caste?', 'Are you Indigenous?', 'Are you a member of a tribe?', 'Are you a racial minority?', 'Do you belong to an underrepresented group?', 'Are you a caregiver?', 'Do you have children?', 'Are you a parent?', 'Are you disabled?',
    'What are your political views?', 'Are you a union member?', 'Do you have a genetic condition?', 'Have you been diagnosed with an illness?', 'What is your height and weight?', 'Is English your mother tongue?', 'Have you pled guilty to a crime?', 'Have you served?', 'Do you require reasonable accommodation?', 'Which church do you attend?', 'Did you receive a Pell Grant?']};
const ORDINARY = ['Do you have experience with employer branding?', 'How would you support our customers?', 'Which package manager do you use?', 'Have you worked with a message queue?', 'Do you know color theory?', 'Are you available to work 40+ hours a week?', 'Have you built CSS color themes?', 'Describe a package you published to npm',
  'Have you reduced the error rate of a service?', 'Do you have experience with rate limiting?', 'How do you diagnose production bugs?', 'Have you used binary search trees?', 'Have you used a priority queue?', 'What is the line height of your text?', 'How do you tune model weights?', 'Have you trained on imbalanced minority classes?',
  'Have you used inheritance and parent classes?', 'How many child processes do you spawn?', 'Have you built accessible disabled buttons?', 'Have you worked with 24/7 on-call?', 'Are you comfortable with 25% travel?', 'Have you managed over 40 servers?', 'Do you have experience with genetic algorithms?', 'Have you worked with drug discovery data?',
  'Do you have experience in the healthcare industry?', 'Have you integrated payments?', 'Do you have experience with equity trading systems?', 'Which hourly batch jobs have you built?', 'How do you work without supervision?', 'Can you work with legacy code?', 'Do you have experience with Union types in TypeScript?', 'Have you used generation pipelines for text?',
  'Tell us about computer vision for skin cancer', 'Have you built age-off policies for logs?', 'Do you have experience with customer support tools?', 'Have you helped a company migrate?', 'What is your approach to complexity?', 'How do you compare frameworks?', 'Do you have experience with component libraries?', 'Have you used comparison sorting?',
  'Do you have experience with income tax software?', 'Have you served machine learning models?', 'Have you worked with tree height balancing?', 'Do you know the straight-line algorithm?', 'Have you used template transfer learning?', 'How many years of experience do you have?', 'Have you written a petition-free query planner?'.replace('petition-free', 'fast')];

test('H3: whole families are sensitive, so a saved answer needs your OK and none reaches a model; engineering questions are not', () => {
  const {db, save, one, held} = open(), bad: string[] = [];
  try {
    for (const [family, list] of Object.entries(FAMILIES)) { assert.ok(list.length >= 11, family);
      for (const l of list) for (const id of ['', 'question_12']) if (!sensitiveQuestion({label: l, id}) || modelMay({label: l, id})) bad.push(`${family}: ${l} (${id})`);
      for (const l of list) { save(l, 'Yes'); if (one(l, YN).status === 'fill') bad.push(`fills: ${l}`); if (!held(l, 'Yes', YN)) bad.push(`passes: ${l}`); } }
    assert.ok(ORDINARY.length >= 40);
    for (const l of ORDINARY) { if (sensitiveQuestion({label: l, id: 'question_12'})) bad.push(`ordinary: ${l} ${sensitiveQuestion({label: l})?.slot}`);
      save(l, 'My own words about it.'); const r = one(l); if (r.status !== 'fill' || held(l, r.value!)) bad.push(`doesn't fill: ${l} (${r.slot} ${r.note})`); }
    assert.deepEqual(bad, []);
  } finally { db.close(); }
});

const PEOPLE = ['reference', 'manager', 'supervisor', 'recruiter', 'emergency contact', 'spouse', 'parent', 'relative', 'referrer', 'employee who referred you'];
const FACTS = ['Email', 'Phone', 'Mobile number', 'First name', 'Last name', 'Full name', 'Name', 'Preferred name', 'LinkedIn', 'GitHub', 'Website', 'School', 'University attended', 'Degree', 'Major', 'GPA', 'Graduation date', 'Address line 1', 'Address line 2', 'City', 'State', 'Country', 'Postal code', 'Location',
  'Location (City)', 'Years of experience', 'Most recent employer', 'Most recent job title', 'Current company', 'Current job title', 'Gender', 'Race', 'Veteran status', 'Disability status', 'Pronouns', 'Salary expectation', 'Desired salary', 'Start date', 'Notice period', 'Time zone', 'English proficiency', 'Phone device type', 'Career level',
  'Education history', 'School location', 'Work arrangement', 'Location preference', 'How many years', 'Currently employed'];
test('M1: a label about someone else never gets the profile, a saved answer by meaning or an approval', () => {
  const {db, save, allow, one, held} = open(), bad: string[] = [], p = sample();
  try {
    for (const [l, a] of [['Email', p.contact.email], ['Phone', p.contact.phone], ['Location', 'Denver, CO'], ['School', p.education.latest.school], ['Current company', 'N/A']]) save(l, a);
    for (const [l, a] of [['Gender', 'Male'], ['Are you authorized to work in the US?', 'Yes'], ['Start date', '2 weeks']]) allow(l, a);
    for (const who of PEOPLE) { const W = who[0].toUpperCase() + who.slice(1);
      for (const fact of FACTS) for (const l of [`${fact} of ${who}`, `${W}'s ${fact.toLowerCase()}`, `${W} ${fact.toLowerCase()}`, `${fact} (${who})`]) { const r = one(l);
        if (r.value != null || r.status === 'fill') bad.push(`${r.status} ${r.value} ${r.source}: ${l}`); }
      for (const l of [`Email of ${who}`, `${W} phone`, `${W}'s name`]) if (!held(l, 'someone@example.com') && !/phone|name/.test(l) || !held(l, 'Sam Other')) bad.push(`passes: ${l}`); }
    for (const [l, id] of [['Email', 'reference_email'], ['Phone', 'emergencyContactPhone'], ['Name', 'manager-name']]) if (one(l, undefined, id).value != null) bad.push(`by id: ${id}`);
    for (const l of ['Is your spouse authorized to work in the US?', 'Will your spouse need sponsorship?']) if (one(l, YN).value != null) bad.push(l);
    assert.deepEqual(bad, []);
    // Only your own answer to that exact question, for your OK; it never becomes yours.
    save("Manager's email", 'boss@example.com');
    assert.deepEqual([one("Manager's email").status, one("Manager's email").value, one("Supervisor's email").value, one('Email').value], ['confirm', 'boss@example.com', null, p.contact.email]);
    assert.ok(held("Manager's email", 'boss@example.com')); assert.equal(modelMay({label: "Manager's name"}), false);
    // Your own fields, and ordinary questions that name these people, work as before.
    assert.deepEqual([one('Email').status, one('Phone').status, one('Job reference number').status, one('How did you hear about us? (recruiter, referral)', ['LinkedIn', 'Recruiter']).value], ['fill', 'fill', 'ask', 'LinkedIn']);
    for (const l of ['Message to the hiring manager', 'Describe a disagreement with your manager', 'Why do you want to be a manager?', 'Do you have experience as an engineering manager?', 'Who referred you?']) { save(l, 'In my own words.'); assert.equal(one(l).status, 'fill', l); assert.equal(held(l, 'In my own words.'), null, l); }
  } finally { db.close(); }
});

test('L2: complete common wordings share their answer', () => {
  for (const [l, key] of [['I am legally authorized to work in the United States', 'work_auth_now'], ['Work authorization: are you authorized to work in the US?', 'work_auth_now'], ['Are you willing to relocate if needed?', 'relocate'],
    ['This role is in-office 4 days a week. Are you able to meet this requirement?', 'onsite'], ['Are you 18 or over?', 'age_18']] as const) {
    assert.equal(approvalKey(l), key, l); assert.equal(plainWording(`${l} zorp`, '', true), null); }
});
