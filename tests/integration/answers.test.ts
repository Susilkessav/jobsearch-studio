// Model suggestions (step 6b) with a stub model: a quote the KB doesn't contain is discarded, a "Yes" to experience
// with a skill no fact backs is handed to you, sensitive questions never reach the model, and a good answer
// still needs your OK.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {resolve, suggest, quoted, factOwners, misattributed, pickOption, startOn} from '../../apps/server/src/answers.ts';

test('model suggestions: quoted, fact-backed, and always waiting for your OK', async () => {
  let asked: string[] = [];
  const reply = {answers: [
    {id: 'lang', answer: 'Python', evidence: 'Languages: Python, SQL, PySpark', reason: 'Python is your main language across every role.'},
    {id: 'k8s', answer: 'Yes', evidence: 'Docker, Kubernetes, GitOps'},
    {id: 'made', answer: 'Five years', evidence: 'led a team of twenty engineers at Google'},
  ]};
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { asked = JSON.parse(JSON.parse(b).messages[0].content.split('QUESTIONS: ')[1].split('\n\nKNOWLEDGE BASE')[0]).map((q: any) => q.id); res.end(JSON.stringify({message: {content: JSON.stringify(reply)}})); }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  const dir = mkdtempSync(join(tmpdir(), 'ans-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const fields = [
      {id: 'lang', label: 'Strongest programming language?', type: 'select', options: ['Java', 'Python', 'Go']},
      {id: 'k8s', label: 'Do you have SSIS experience?', type: 'select', options: ['Yes', 'No']},
      {id: 'made', label: 'Years of leadership experience', type: 'text'},
      {id: 'pay', label: 'Desired salary', type: 'text'},
    ];
    const rows = await suggest(resolve(store, fields), fields, {company: 'Acme'}, url);
    const r = (id: string) => rows.find(x => x.id === id)!;
    assert.deepEqual([r('lang').status, r('lang').value, r('lang').source], ['confirm', 'Python', 'model'], 'a quoted answer still needs your OK');
    assert.match(r('lang').note!, /^Python is your main language across every role\. Suggested/, 'you see why the model chose it');
    // A skill your facts don't show is No (your choice), whatever the model claims for it.
    assert.deepEqual([r('k8s').status, r('k8s').value], ['fill', 'No']);
    assert.equal(r('made').status, 'ask', 'a quote the KB does not contain is discarded');
    assert.notEqual(r('pay').status, 'fill', 'salary is never filled unseen'); assert.ok(!asked.includes('pay'), 'sensitive questions never go to the model');
  } finally { srv.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Yes/No answers map to sentence options, never guessing between several affirmatives', () => {
  const affirm = ['I have not previously been employed at Affirm', 'I have been employed at Affirm as a full-time employee', 'I have been employed at Affirm as an intern'];
  assert.equal(pickOption('No', affirm), 'I have not previously been employed at Affirm');
  assert.equal(pickOption('Yes', affirm), null, 'several ways to say yes: yours to choose');
  assert.equal(pickOption('Yes', ['Yes, I will require visa sponsorship', 'No, I do not require visa sponsorship']), 'Yes, I will require visa sponsorship');
  assert.equal(pickOption('No', ['Yes, I will require visa sponsorship', 'No, I do not require visa sponsorship']), 'No, I do not require visa sponsorship');
});

test('answers carry across wordings by meaning: facts as they are, preferences for your OK, referrals never', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mean-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const save = (q: string, a: string) => db.prepare(`INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,?)`).run(q, q.toLowerCase(), q, a, Date.now());
    save('Are you willing to relocate?', 'Yes'); save('When can you start?', 'January 2027'); save('Are you at least 18 years of age?', 'Yes');
    save('Do you know anyone who works at Acme?', 'Yes, Jane Doe');
    const rows = resolve(store, [
      {id: 'r', label: 'Would you be open to relocating for this role?', type: 'select', options: ['Yes', 'No']},
      {id: 'nr', label: 'Are you not willing to relocate?', type: 'select', options: ['Yes', 'No']},
      {id: 's', label: 'What is your earliest available start date?', type: 'text'},
      {id: 'n', label: 'What is your notice period?', type: 'text'},
      {id: 'a', label: 'Are you over 18?', type: 'select', options: ['Yes', 'No']},
      {id: 'k', label: 'Do you know anyone who works at Smartsheet?', type: 'select', options: ['Yes', 'No']},
    ], {company: 'Smartsheet'});
    const r = (id: string) => rows.find(x => x.id === id)!;
    assert.deepEqual([r('r').status, r('r').value], ['confirm', 'Yes'], 'a preference is offered, not filled unseen');
    // Relocation is one answer for every wording (owner's decision 5); still sensitive, so offered for your OK.
    assert.match(r('r').note!, /Sensitive: OK it/);
    assert.deepEqual([r('nr').status, r('nr').value], ['ask', null], 'a flipped wording never reuses the answer or the KB');
    assert.equal(r('s').status, 'confirm', 'a start date is offered for your OK');
    assert.notEqual(r('n').value, 'January 2027', 'a notice period is not a start date');
    assert.deepEqual([r('a').status, r('a').value], ['confirm', 'Yes'], 'a fact carries over, offered for your OK on this form (age is a sensitive question)');
    assert.deepEqual([r('k').status, r('k').value], ['confirm', 'No'], "another company's referral answer is never reused; No is offered for your OK");
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('written answers: facts that fit the job reach the model; a failing draft is rewritten up to twice; invented facts are never shown', async () => {
  const prompts: string[] = [];
  const first = [{id: 'why', answer: "I am passionate about data and excited to leverage my skills at Acme's innovative team.", evidence: 'Moved 7 PySpark data pipelines to Azure Synapse and Databricks'},
    {id: 'made', answer: 'I cut cloud costs by 73% at Copperfern.', evidence: 'Moved 7 PySpark data pipelines to Azure Synapse and Databricks'},
    {id: 'k8s', answer: 'I ran our SSIS packages at Copperfern.', evidence: 'Moved 7 PySpark data pipelines to Azure Synapse and Databricks'}];
  const second = [{id: 'why', answer: "At Copperfern I moved 7 PySpark pipelines to Databricks, taking in 18M+ parcel scans a day. That's the pipeline work Acme's team does.", evidence: 'Moved 7 PySpark data pipelines to Azure Synapse and Databricks'},
    first[1], first[2]];
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { prompts.push(JSON.parse(b).messages[0].content); res.end(JSON.stringify({message: {content: JSON.stringify({answers: prompts.length === 1 ? first : second})}})); }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'prose-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const fields = [{id: 'why', label: 'Why are you interested in this role at Acme?', type: 'textarea'}, {id: 'made', label: 'Describe a time you saved money', type: 'textarea'},
      {id: 'k8s', label: 'Tell us about your infrastructure experience', type: 'textarea'}];
    const jd = 'Data Engineer\nRequirements\nPython, Spark and Databricks pipelines on Azure\nSSIS\nSQL';
    const rows = await suggest(resolve(store, fields), fields, {company: 'Acme', title: 'Data Engineer', description: jd}, `http://127.0.0.1:${(srv.address() as any).port}`);
    assert.match(prompts[0], /JOB DESCRIPTION \(Data Engineer at Acme\)/); assert.match(prompts[0], /Moved 7 PySpark data pipelines/, 'the best-fitting facts are in the prompt');
    assert.match(prompts[0], /40 to 90 words/);
    assert.equal(prompts.length, 3, 'two rewrite rounds while a draft still fails (Dec 8)'); assert.match(prompts[1], /stock phrases: passionate, excited, leverage, innovative/);
    const r = (id: string) => rows.find(x => x.id === id)!;
    assert.deepEqual([r('why').status, r('why').value], ['confirm', second[0].answer], 'the rewrite replaces the stock-phrase draft');
    assert.deepEqual(r('why').claimIds, ['copperfern.scan-volume'], 'only the claim supported by the draft quote is attributed');
    assert.match(r('why').note!, /copperfern\.scan-volume/); assert.doesNotMatch(r('why').note!, /Still to fix/);
    assert.equal(r('made').status, 'ask'); assert.match(r('made').note!, /numbers your facts don't have \(73\)/);
    assert.equal(r('k8s').status, 'ask'); assert.match(r('k8s').note!, /skills your facts show no exposure to \(ssis\)/);
  } finally { srv.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('a quote may drop a parenthetical, but an invented one never counts', () => {
  const kb = 'built a swiftui iphone app and lock screen timer small and large that turn 6 kiln sensors heat gas time into readable hourly notes';
  assert.ok(quoted('Built a SwiftUI iPhone app and lock screen timer that turn 6 kiln sensors into readable hourly notes', kb));
  assert.ok(!quoted('Led a team of twenty engineers building HealthKit apps at Google', kb));
  assert.ok(!quoted('HealthKit', kb), 'too short to prove anything');
});

test('a draft that moves a personal project to an employer is caught (seen live: LedgerLift "at Copperfern")', () => {
  const o = factOwners();
  assert.deepEqual(misattributed('At Copperfern, I taught a Claude agent to find its way through an old invoice portal, then saved the route so the next run needs Python and no model.', o), ['it says work from your ledgerlift project was at Copperfern']);
  assert.deepEqual(misattributed('At Copperfern, I cut failed loads 31% across 9 nightly Airflow workflows by linking them to a daylight-saving shift and storing scan times in UTC.', o), []);
});

test('"How did you hear about us?" defaults to LinkedIn, picked from the options when the form has it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'heard-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const rows = resolve(store, [{id: 'a', label: 'How did you hear about us?', type: 'select', options: ['Company website', 'LinkedIn', 'Referral']},
      {id: 'b', label: 'How did you first hear about Acme?', type: 'text'}, {id: 'c', label: 'Where did you find this job?', type: 'select', options: ['Indeed', 'Other']}]);
    const r = (id: string) => rows.find(x => x.id === id)!;
    assert.deepEqual([r('a').status, r('a').value], ['fill', 'LinkedIn']);
    assert.deepEqual([r('b').status, r('b').value], ['fill', 'LinkedIn']);
    assert.equal(r('c').status, 'ask', 'no LinkedIn option: yours to choose, never a guess'); assert.match(r('c').note!, /LinkedIn/);
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('veteran and disability answers in your words map to the sentence options Greenhouse uses', () => {
  const vet = ["I don't wish to answer", 'I identify as one or more of the classifications of protected veteran', 'I am not a protected veteran'];
  const dis = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
  assert.equal(pickOption('Not a veteran', vet, 'veteran'), 'I am not a protected veteran');
  assert.equal(pickOption('No disability', dis, 'disability'), 'No, I do not have a disability and have not had one in the past');
  assert.equal(pickOption('Yes', dis, 'disability'), 'Yes, I have a disability, or have had one in the past');
  assert.equal(pickOption('Decline to self-identify', dis, 'disability'), 'I do not want to answer');
});

test('a relative start date is worked out on the day you fill: a date for date questions, the span for notice periods', () => {
  const today = new Date(2026, 10, 7);
  assert.equal(startOn('2 weeks', today), 'November 21, 2026');
  assert.equal(startOn('2 weeks', today, true), '2026-11-21');
  assert.equal(startOn('1 month', today), 'December 7, 2026');
  assert.equal(startOn('January 2027', today), 'January 2027', 'a fixed date stays as written');
  assert.equal(pickOption('November 21, 2026', ['Q3 2026 (July - September)', 'Q4 2026 (October - December)', 'Q1 2027'], 'start_date'), 'Q4 2026 (October - December)');
});

test('the model never answers acknowledgements or education picks', async () => {
  let asked: string[] = [];
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { asked = JSON.parse(JSON.parse(b).messages[0].content.split('QUESTIONS: ')[1].split('\n\nKNOWLEDGE BASE')[0]).map((q: any) => q.id); res.end(JSON.stringify({message: {content: '{"answers":[]}'}})); }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'nomodel-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const fields = [{id: 'ai', label: 'How would you rate your familiarity with AI tools?', type: 'select', options: ['Beginner', 'Intermediate', 'Advanced']},
      {id: 'pn', label: 'Applicant Privacy Notice', type: 'select', options: ['I acknowledge']}, {id: 'school--1', label: 'School (previous degree)', type: 'select'}];
    const rows = resolve(store, fields); rows.find(r => r.id === 'school--1')!.status = 'ask';
    await suggest(rows, fields, {company: 'Acme'}, `http://127.0.0.1:${(srv.address() as any).port}`);
    assert.deepEqual(asked, ['ai']);
  } finally { srv.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('a Yes to a skill question offering alternatives needs one of them backed, not all', async () => {
  const srv = createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({message: {content: JSON.stringify({answers: [
    {id: 'cloud', answer: 'Yes', evidence: 'Moved 7 PySpark data pipelines to Azure Synapse and Databricks', reason: 'You ran production pipelines on Azure.'},
    {id: 'k8s', answer: 'Yes', evidence: 'Moved 7 PySpark data pipelines to Azure Synapse and Databricks'}]})}}))); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'alt-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const fields = [{id: 'cloud', label: 'Have you deployed production services on AWS, Azure or GCP?', type: 'select', options: ['Yes', 'No']},
      {id: 'k8s', label: 'Do you have hands-on experience with Spring Boot?', type: 'select', options: ['Yes', 'No']}];
    const rows = await suggest(resolve(store, fields), fields, {company: 'Acme'}, `http://127.0.0.1:${(srv.address() as any).port}`);
    assert.deepEqual([rows[0].status, rows[0].value], ['confirm', 'Yes']);
    assert.deepEqual([rows[1].status, rows[1].value], ['fill', 'No'], 'Spring is a known gap: No, not the model\'s Yes');
  } finally { srv.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('a skill you list (confirmed exposure, no fact) can get a model Yes on a form', async () => {
  const srv = createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({message: {content: JSON.stringify({answers: [
    {id: 'k8s', answer: 'Yes', evidence: 'AWS (S3, Lambda, SageMaker), Azure, Docker, Kubernetes, GitOps', reason: 'You list Kubernetes among your cloud and DevOps skills.'}]})}}))); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'listed-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const fields = [{id: 'k8s', label: 'Do you have hands-on experience with Kubernetes?', type: 'select', options: ['Yes', 'No']}];
    const rows = await suggest(resolve(store, fields), fields, {company: 'Acme'}, `http://127.0.0.1:${(srv.address() as any).port}`);
    // Answered from your listed skills before any model is asked: shown for your OK, never filled unseen.
    assert.deepEqual([rows[0].status, rows[0].value, rows[0].source], ['confirm', 'Yes', 'kb']);
  } finally { srv.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('undergraduate questions answer from your Bachelor\'s entry; "undergraduate" is not a graduation date; latest-degree saves are not reused', async () => {
  const {readFileSync} = await import('node:fs');
  const edu = JSON.parse(readFileSync('tests/fixtures/kb/profile.json', 'utf8')).education;
  const bachelor = [edu.latest, edu.previous].find((e: any) => /bachelor/i.test(e?.degreeLevel || '')), latest = edu.latest;
  const dir = mkdtempSync(join(tmpdir(), 'undergrad-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    // A saved answer for "School" (your latest degree) must not leak into the undergraduate question.
    db.prepare('INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,?,?,?)').run('a1', 'school', 'School', latest.school, 'facts', 1, Date.now());
    const v = (label: string, options?: string[]) => resolve(store, [{id: 'q', label, type: 'text', ...(options ? {options} : {})}])[0];
    // Bertram's real question was answered "December 2025" before this fix.
    assert.equal(v('Where did you complete your undergraduate degree?').value, bachelor.school);
    assert.equal(v('Where did you complete your undergraduate degree?').slot, 'school');
    assert.equal(v('What is your undergraduate major?').value, bachelor.major);
    assert.equal(v('Undergraduate graduation year', ['2022', '2023', '2024']).value, bachelor.graduationYear);
    assert.equal(v('School').value, latest.school, 'a plain school question is still your latest degree');
    assert.notEqual(v('When did you graduate?').value, null);
    assert.notEqual(v('When did you graduate?').slot, 'school');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('address and phone parts: city alone, no street guessed, extension and device type, employee-ID question', () => {
  const dir = mkdtempSync(join(tmpdir(), 'addr-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    // The saved answers that leaked before: "Phone" and "Location (City)".
    db.prepare('INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,?,?,?)').run('p1', 'phone', 'Phone', '+1 555-010-0100', 'user', 1, Date.now());
    db.prepare('INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,?,?,?)').run('p2', 'location city', 'Location (City)', 'Boston, MA', 'user', 1, Date.now());
    const v = (label: string, id = 'q', options?: string[]) => resolve(store, [{id, label, type: options ? 'select' : 'text', ...(options ? {options} : {})}], {company: 'Cisco'})[0];
    const loc = JSON.parse(readFileSync('tests/fixtures/kb/profile.json', 'utf8')).location;
    assert.equal(v('Address Line 1').value, loc.street ?? null, 'the street from your profile, never "Boston, MA"');
    assert.equal(v('Postal Code').value, loc.postalCode ?? null);
    assert.equal(v('Address Line 2').value, loc.street2 || null);
    for (const l of ['County', 'Phone Extension']) assert.equal(v(l).value, null, `${l} is never guessed`);
    assert.equal(v('City', 'addressSection_city').value, v('City').value);
    assert.doesNotMatch(String(v('City').value), /,/, 'City is the city alone');
    assert.match(String(v('City and State').value), /,/, '"City and State" still gets both');
    assert.equal(v('Location (City)').value, 'Boston, MA', 'your saved answer for this wording stays');
    assert.equal(v('Phone Device Type', 'q', ['Home', 'Mobile', 'Work']).value, 'Mobile');
    assert.equal(v('Phone Number').value, '+1 555-010-0100');
    assert.equal(v('Have you ever been issued a Cisco Employee ID or Cisco email address? This includes individuals who were Interns, Co-Ops, Temporary, and Contractors at Cisco.', 'q', ['Yes', 'No']).value, 'No');
    assert.equal(v('Email').slot, 'email');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Time-zone questions are answered from your address, not the model: "CST or EST?" in Boston is Yes', async () => {
  const {timeZoneAnswer, slotOf} = await import('../../apps/server/src/answers.ts');
  assert.equal(slotOf('Do you currently reside in CST or EST?')?.slot, 'timezone');
  assert.equal(timeZoneAnswer('MA', 'Do you currently reside in CST or EST?'), 'Yes');
  assert.equal(timeZoneAnswer('Massachusetts', 'Are you located in the Pacific time zone?'), 'No');
  assert.equal(timeZoneAnswer('MA', 'Which time zone are you in?'), 'Eastern');
  assert.equal(timeZoneAnswer('ZZ', 'Do you reside in EST?'), null, 'unknown state: no answer');
});

test('"Why are you leaving your previous company?" is a written question, not your last employer', async () => {
  const {slotOf} = await import('../../apps/server/src/answers.ts');
  assert.equal(slotOf("What's reason you are looking for a change? Why are you leaving or left your previous company?", 'question_35477858003'), null);
  assert.equal(slotOf('Reason for leaving your most recent employer'), null);
  assert.equal(slotOf('Most recent employer')?.slot, 'last_employer');
  assert.equal(slotOf('Previous job title')?.slot, 'last_title');
});

test('A draft naming a tracker or team ritual your KB never mentions (Jira, standups, sprints) is not kept', async () => {
  const {reviewDraft, factBacked, factOwners, norm} = await import('../../apps/server/src/answers.ts');
  const kb = norm('I built pipelines in Python with pytest and Airflow.'), ctx = {known: new Set<string>(), backed: factBacked(), jdSkills: new Set<string>(), owners: factOwners(), kb};
  assert.match(reviewDraft('We used Jira to track progress, with daily standups and sprint planning.', ctx).facts.join(), /names jira, daily standups, sprint planning, which your facts never mention/);
  assert.deepEqual(reviewDraft('I wrote tests with pytest for my Python pipelines.', ctx).facts, []);
  assert.deepEqual(reviewDraft('We planned work in Jira.', {...ctx, kb: norm('Tracked tickets in Jira.')}).facts, [], 'fine when your KB says so');
});

test('A number goes into the range that holds it ("2" years → "0-5"; boundaries go up)', async () => {
  const {pickOption} = await import('../../apps/server/src/answers.ts');
  const o = ['0-5', '5-10', '10-15', '15+'];
  assert.deepEqual(['2', '5', '12', '16'].map(v => pickOption(v, o, 'years_experience')), ['0-5', '5-10', '10-15', '15+']);
  assert.equal(pickOption('0.5', ['Less than 1 year', '1–3 years', '3+ years']), 'Less than 1 year');
  assert.equal(pickOption('3', ['Less than 1 year', '1–3 years', '3+ years']), '3+ years');
});

test('saved answers that contradict your profile are flagged; job-dependent and equivalent answers are not', async () => {
  const {answerConflict} = await import('../../apps/server/src/answers.ts');
  const p = {workAuthorization: {authorizedNow: 'Yes', sponsorshipNowOrFuture: 'Yes', status: 'F-1 student on OPT; future H-1B sponsorship needed'},
    location: {state: 'Massachusetts', city: 'Boston', country: 'United States'}, eeo: {gender: 'Male', race: 'Asian', hispanicLatino: 'No', veteran: 'Not a veteran', disability: 'No disability'},
    education: {latest: {school: 'Example State University', major: 'Data Analytics and Policy', gpa: '3.4', degreeLevel: "Master's"}}, experience: {lastEmployer: 'Copperfern'}, preferences: {willingToRelocate: 'Yes'}};
  const c = (q: string, a: string) => answerConflict(q, a, p);
  assert.match(c('State', 'United States Minor Outlying Islands')!, /Massachusetts/, 'the wrong State saved from a Workday list (Nov 10)');
  assert.match(c('Have you held H-1B status, or had an H-1B petition approved on your behalf?', 'Yes')!, /haven't held H-1B/);
  assert.equal(c('Have you held H-1B status, or had an H-1B petition approved on your behalf?', 'No'), null);
  for (const [q, a] of [['Gender', 'Male'], ['Veteran Status', 'I am not a protected veteran'], ['Country', 'United States of America'], ['What is your GPA?', '3.1 - 3.5'],
    ['Do you currently require sponsorship?', 'No'], ['Are you open to relocation?', 'San Francisco, CA'], ['I identify as transgender:', 'No'], ['Are you NOT authorized to work in the US?', 'No']])
    assert.equal(c(q, a), null, `${q} = ${a}`);
});
