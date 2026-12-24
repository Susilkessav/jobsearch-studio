import test from 'node:test';
import assert from 'node:assert/strict';
import {meaning, OPINION} from '../../apps/server/src/answers.ts';

// (docs/RULES-FRICTION.md): rules that stopped jobs for no good reason.
test('office days: any able/willing wording is the one answer; a flipped, refused or written one is not', () => {
  assert.equal(meaning('onsite', 'Are you able to work from our SF office five days per week?', false, 'Cybernetic Labs'), 'onsite');
  assert.equal(meaning('onsite', 'Are you able to work onsite 5 days a week in San Francisco?'), 'onsite');
  assert.equal(meaning('onsite', 'Do you refuse to work onsite?'), null);
  assert.equal(meaning('relocate', 'Do you need relocation assistance?'), null);
  assert.equal(meaning('relocate', 'Are you NOT willing to relocate?'), null);
  assert.equal(meaning('onsite', 'What do you like about working in the office?'), null);
});

test('opinion questions are yours, never drafted from your facts', () => {
  for (const q of ["What's the most interesting paper, blog post, or documentation you've read in the past month?",
    'What is your favorite programming language?', 'What do you do in your free time?']) assert.ok(OPINION.test(q), q);
  for (const q of ['Describe a project you are proud of.', 'Why do you want to work at Acme?', 'Tell us about a hard bug you fixed.'])
    assert.ok(!OPINION.test(q), q);
});

test('rule list: each stop counts against one rule, the reason to act on comes first, 10 a week is flagged', async () => {
  const {ruleCost, ruleOf, reasonsOf, ordered} = await import('../../apps/server/src/rules.ts');
  const {database} = await import('../../apps/server/src/db.ts'), {Store} = await import('../../apps/server/src/store.ts'), {Worker} = await import('../../apps/server/src/worker.ts');
  const stop = "1 required question is still empty; auto-apply is in trial mode; this site isn't Tested for automatic submission";
  assert.deepEqual(reasonsOf(stop).map(x => ruleOf(x).id), ['REQUIRED-OPEN', 'TRIAL', 'SITE-NOT-TESTED']);
  assert.deepEqual(reasonsOf('Company limit: you have 2 Acme applications already (A; B). Press Apply anyway').length, 1, 'a ";" in parentheses keeps one reason');
  assert.equal(ordered(["auto-apply is in trial mode", 'a CAPTCHA is showing'])[0], 'a CAPTCHA is showing', 'the real reason first');
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  try {
    store.enqueue('import', 'manual', 'acme', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python.', url: 'https://job-boards.greenhouse.io/acme/jobs/1'});
    await new Worker(store).run(store.claim('t')!);
    const id = store.jobs()[0].id;
    for (let i = 0; i < 10; i++) store.event(id, 'fill_stopped', {reason: 'This form could not be verified for the selected job.'});
    store.event(id, 'auto_apply', {outcome: 'left_for_you', reason: stop});
    store.event(id, 'auto_apply', {outcome: 'submitted', reason: null});
    const r = ruleCost(store, now + 1000);
    const by = Object.fromEntries(r.rules.map(x => [x.id, x]));
    assert.equal(by['FORM-PROOF'].stops, 10); assert.equal(by['FORM-PROOF'].flagged, true); assert.equal(by['FORM-PROOF'].examples.length, 3);
    assert.equal(by['REQUIRED-OPEN'].stops, 1); assert.equal(by['REQUIRED-OPEN'].flagged, false);
    assert.equal(by['TRIAL'], undefined, 'how the run was set up is not a stop');
    assert.equal(ruleCost(store, now + 8 * 86400000).rules.length, 0, 'only the last 7 days');
  } finally { db.close(); }
});

test('a phone country list is not sensitive, and Legal Name is your name whatever the field id', async () => {
  const {sensitiveByOptions, slotOf} = await import('../../apps/server/src/answers.ts');
  const names = new Intl.DisplayNames(['en'], {type: 'region'}), countries: string[] = [];
  for (let a = 65; a < 91; a++) for (let b = 65; b < 91; b++) { const c = String.fromCharCode(a, b); try { const n = names.of(c); if (n && n !== c) countries.push(`${n} +1`); } catch {} }
  assert.ok(countries.length > 200 && countries.some(c => c.startsWith('Iran')));
  assert.equal(sensitiveByOptions(countries), null, "Greenhouse's phone Country");
  assert.equal(sensitiveByOptions(['Yes', 'No, I am a national of Cuba, Iran, North Korea or Syria'])?.slot, 'immigration_history', 'the export-control question still is');
  for (const id of ['question_123', 'legal_name', '']) assert.equal(slotOf('Legal Name', id)?.slot, 'full_name', id);
});

test('Studio draft: what you want to do next is not a claim; any 18+ wording is the one answer', async () => {
  const {unbackedClaims, meaning} = await import('../../apps/server/src/answers.ts');
  assert.deepEqual(unbackedClaims('I want to build AI-assisted workflows for agents and help shape what we build next.'), []);
  assert.equal(unbackedClaims('I want to build tools like the payment engine I built at Stripe for 5 million users.').length, 1, 'a claim in the same sentence is still checked');
  assert.equal(meaning('age_18', 'I confirm that I am 18+ years of age'), 'age_18');
  assert.equal(meaning('age_18', 'Are you under 18?'), null);
});

test('sponsorship: plain "do you need sponsorship" wordings are understood; ones that ask more are still yours', async () => {
  const {legalForm} = await import('../../apps/server/src/wordings.ts');
  const {slotOf} = await import('../../apps/server/src/answers.ts');
  const need = (q: string) => { const f = legalForm(q, 'Acme'); return f?.kind === 'need' ? `${f.when}:${f.place}` : null; };
  assert.equal(need('Do you or will you require sponsorship for a US employment visa?'), 'any:none');
  assert.equal(need('Will you now or in the future require visa sponsorship to be eligible to work in the United States?'), 'any:us');
  assert.equal(need('Will you now, or in the future, require Acme to sponsor you for an employment-based visa in order to employ you (e.g. H-1B visa)?'), 'any:none');
  assert.equal(need('Will you require future immigration sponsorship for work authorization?'), 'future:none');
  for (const q of ['Are you legally authorized to work in the U.S. without current or future sponsorship?', 'If yes, what kind of sponsorship do you require?',
    'Do you now or will you in the future require sponsorship for employment for the location that you are applying to? If so, please explain.',
    'Do you have any current or future sponsorship needs? Please specify, such as H1B transfer/new H1B/TN/etc.', 'Do you not require sponsorship?'])
    assert.equal(need(q), null, q);
  // A student visa named as an example (F-1, OPT) can change the true answer: still yours, as the grammar's own rule.
  assert.equal(need('Will you now or in the future require sponsorship for employment visa status (e.g., H-1B visa status, current F-1 visa)?'), null);
  assert.equal(need('Will you need visa sponsorship to work in Dublin?'), null, 'a city abroad');
  assert.equal(slotOf('Will you require CPT (Curricular Practical Training) work authorization under an F-1 visa to work in this role?')?.slot, 'immigration_history');
});

test('EEO: any wording of gender, race and veteran is that one answer; transgender and orientation are not', async () => {
  const {meaning, slotOf} = await import('../../apps/server/src/answers.ts');
  const m = (q: string) => meaning(slotOf(q)?.slot, q);
  assert.equal(m('Please select the gender you most identify with. Select One'), 'slot:gender');
  assert.equal(m('How would you describe your racial/ethnic background? (mark all that apply)'), 'slot:race');
  assert.equal(m('Are you a veteran?'), null, 'not protected veteran status');
  assert.equal(m('Do you identify as transgender?'), null);
});

test('"What about X interests you?" is written; a standing OK in another wording of the answer still fills', async () => {
  const {isWritten, resolve} = await import('../../apps/server/src/answers.ts');
  const {database} = await import('../../apps/server/src/db.ts'), {Store} = await import('../../apps/server/src/store.ts');
  assert.ok(isWritten('What about Baseten and this role interests you?', 'text'));
  assert.ok(!isWritten('Name', 'text'));
  assert.ok(isWritten('Which programming languages are you most comfortable with?', 'text'), 'a one-line question of 5+ words is written');
  assert.ok(!isWritten('Current Company', 'text') && !isWritten('What is your phone?', 'text'), 'a field name or a short question is not');
  assert.ok(!isWritten('Which programming languages are you most comfortable with?', 'select', ['Python', 'Go']), 'a choice is never written');
  const db = database(':memory:'), store = new Store(db);
  try {
    const {norm} = await import('../../apps/server/src/answers.ts');
    // Keyed by wording, as approvals saved before keys followed meaning are (the owner's are).
    const add = (q: string, a: string, at: number) => db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,?)').run(norm(q), q, a, at);
    // Approved as "Man" on one form and "Male" on another: a form offering "Male" fills.
    add('How would you describe your gender identity?', 'Man', 1);
    add('Gender', 'Male', 2);
    const [g] = resolve(store, [{id: 'g', label: 'Gender', type: 'select', options: ['Male', 'Female', 'Decline to self-identify']}] as any, {company: 'Acme'});
    assert.deepEqual([g.status, g.value], ['fill', 'Male']);
  } finally { db.close(); }
});

test('Workday phone fields: the country code is a country, a code never answers "How did you hear", an extension is digits', async () => {
  const {resolve, slotOf} = await import('../../apps/server/src/answers.ts');
  const {database} = await import('../../apps/server/src/db.ts'), {Store} = await import('../../apps/server/src/store.ts');
  assert.equal(slotOf('Country Phone Code', 'phoneNumber--countryPhoneCode')?.slot, 'phone_country');
  assert.equal(slotOf('Phone Number', 'phoneNumber--phoneNumber')?.slot, 'phone');
  const db = database(':memory:'), store = new Store(db);
  try {
    const save = db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,0)");
    save.run('a1', 'how did you hear about us', 'How did you hear about us', 'United States of America (+1)');
    save.run('a2', 'phone extension', 'Phone extension', '+1');
    const r = resolve(store, [{id: 'source--source', label: 'How Did You Hear About Us?', type: 'text'}, {id: 'phoneNumber--extension', label: 'Phone Extension', type: 'text'},
      {id: 'phoneNumber--countryPhoneCode', label: 'Country Phone Code', type: 'text'}] as any, {company: 'Litera'});
    assert.notEqual(r[0].value, 'United States of America (+1)', 'a phone code is not how you heard');
    assert.equal(r[1].value, null, 'an extension is digits only');
    assert.notEqual(r[2].value?.replace(/\D/g, '').length, 10, 'the country code is never your phone number');
  } finally { db.close(); }
});
