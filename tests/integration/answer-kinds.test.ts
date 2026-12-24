// Universal applying 0.4: the topic was matched without checking what kind of answer is wanted, so "mobile development"
// got a phone number, "GitHub Actions" a GitHub link, and a yes/no about the pay band (or an hourly or euro question)
// the annual US dollar amount. One check (wrongKind) covers the profile, saved answers, standing approvals, answers for
// one job, and the check before Submit.
import {sample, useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {approvalKey, heldAnswer, norm, pickOption, resolve, slotOf, wrongKind} from '../../apps/server/src/answers.ts';

const YN = ['Yes', 'No'], me = sample();
const open = () => { const db = database(':memory:'), store = new Store(db); useAuthorization('Yes', 'Yes');
  return {db, store, save: (l: string, a: string) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,1)").run(l, norm(l), l, a),
    one: (label: string, options?: string[], type = options ? 'select' : 'text') => resolve(store, [{id: 'q', label, type, required: true, ...(options ? {options} : {})}], {company: 'Acme'})[0]}; };

test('a topic that is only mentioned never gets its fact; asked for, it still does', () => {
  const {db, one} = open();
  try {
    for (const l of ['Do you have mobile development experience?', 'Mobile development experience', 'Describe your mobile development work', 'iPhone app experience', 'Are you available for a phone screen?',
      'GitHub Actions', 'Have you used GitHub Actions?', 'Experience with GitHub', 'Do you use GitHub?', 'Email marketing experience', 'Can we email you about other roles?', 'Did you find this job on LinkedIn?',
      'Do you have a Computer Science degree?', 'Are you currently enrolled at a university?', 'Describe a major accomplishment', 'Do you have a GPA above 3.0?', 'Why did you choose your university?', 'Have you built a website?'])
      assert.equal(one(l).value, null, `${l}: ${one(l).value}`);
    for (const [l, v] of [['Mobile', me.contact.phone], ['Mobile number', me.contact.phone], ['Cell phone', me.contact.phone], ['Phone', me.contact.phone], ['What is the best phone number to reach you?', me.contact.phone],
      ['GitHub', me.links.github], ['GitHub profile URL', me.links.github], ['Can you share a link to your GitHub?', me.links.github], ['Do you have a LinkedIn profile? If so, please share the link.', me.links.linkedin],
      ['Email address', me.contact.email], ['Portfolio or website', me.links.website], ['Could you provide your email?', me.contact.email],
      ['Which university did you attend?', me.education.latest.school], ['Major', me.education.latest.major], ['GPA', me.education.latest.gpa], ['Degree', "Master's Degree"]])
      assert.equal(one(l).value, v, l);
    assert.equal(one('Have you used GitHub Actions?', YN).value, 'Yes', 'a skill question again, answered from the facts');
  } finally { db.close(); }
});

test('pay: a yes/no, another period, another currency or your current pay never gets the annual dollar amount', () => {
  const {db, store, one} = open();
  try {
    for (const l of ['Are you comfortable with the pay band of $90,000 to $120,000?', 'The salary range is $90,000 - $120,000. Does this meet your expectations?', 'Desired hourly compensation', 'Expected compensation per hour',
      'Monthly salary expectation', 'Salary expectation (EUR)', 'What is your expected salary in £?', 'Expected compensation in INR (LPA)', 'What is your current salary?', 'Previous salary', 'Describe your experience with compensation planning'])
      assert.deepEqual([one(l).value, one(l).status, one(l).sensitive], [null, 'ask', true], l);
    for (const l of ['Desired salary', 'What are your annual salary expectations in USD?', 'Compensation expectations', 'What is your desired compensation range for this US role?'])
      assert.deepEqual([one(l).value, one(l).status], ['100000', 'confirm'], l);
    const ranges = ['Less than $80,000', '$80,000 - $99,999', '$100,000 - $120,000', 'More than $120,000'];
    assert.equal(one('Desired salary', ranges).value, ranges[2]);
    assert.equal(pickOption('90000', ['Less than 50,000', '50,000-100,000', 'More than 100,000'], 'salary'), '50,000-100,000', 'not "More than 100,000"');
    assert.equal(pickOption('90000', ['Under $80k', '$80k-$120k', '$120k+'], 'salary'), '$80k-$120k');
    // An hourly rate you typed for that wording is yours.
    assert.equal(wrongKind({label: 'Desired hourly compensation'}, '45', {exact: true}), null);
    assert.ok(wrongKind({label: 'Desired hourly compensation'}, '100000', {exact: true}));
    void store;
  } finally { db.close(); }
});

test('saved answers and approvals are checked the same way', async () => {
  const {db, store, save, one} = open();
  try {
    save('Are you available to start immediately?', 'Yes');
    assert.notEqual(one('What is your start date?').value, 'Yes');
    db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(approvalKey('Are you willing to relocate?'), 'Are you willing to relocate?', 'Yes');
    assert.notEqual(one('Where would you be willing to relocate to?').value, 'Yes');
    assert.equal(one('Would you relocate for this role?').value, 'Yes');
    save('How many years of Python experience do you have?', '4');
    assert.notEqual(one('How many years of Java experience do you have?').value, '4', 'years of one skill are not another\'s');
    assert.equal(one('How many years of Python experience do you have?').value, '4');
    save('Have you contributed to GitHub projects?', 'Yes');
    assert.equal(one('GitHub').value, me.links.github, 'a saved yes about GitHub is not your link');
    save('Do you have experience with Kubernetes in production?', 'I ran it for two years at a small company.');
    assert.equal(one('Do you have experience with Kubernetes in production?').value, 'I ran it for two years at a small company.', 'your own words to that question stay');

    store.enqueue('import', 'manual', 'acme', {url: 'https://careers.example.com/jobs/1', title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python'});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id, held = (label: string, value: string, options?: string[]) => heldAnswer(store, jobId, {id: 'q', label, value, options});
    for (const [l, v] of [['Do you have mobile development experience?', me.contact.phone], ['Have you used GitHub Actions?', me.links.github], ['Email', 'Yes'], ['When can you begin?', 'Yes']]) {
      assert.match(held(l, v)!, /wrong kind of answer/, l); assert.ok(!held(l, v)!.includes(v === 'Yes' ? '"Yes"' : v), 'the reason never holds the value');
    }
    for (const [l, v] of [['Do you have mobile development experience?', 'Yes'], ['Email', me.contact.email], ['Phone', me.contact.phone], ['GitHub', me.links.github], ['Do you have a website? If so, share the link', me.links.website],
      ['Have you shipped a product?', 'I led two launches: https://example.com'], ['Favorite editor', 'vim']]) assert.equal(held(l, v), null, l);
    assert.equal(held('Have you used it?', '4+ years', ['No', '4+ years']), null, 'one of the form\'s own options');
  } finally { db.close(); }
  assert.equal(slotOf('Do you have a degree?')?.slot ?? null, null);
});
