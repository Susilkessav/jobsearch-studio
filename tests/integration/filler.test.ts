// Runs extension/filler.js against a saved copy of a real Greenhouse form (HAR replay; anything not in the
// recording, including any submission, is aborted). Synthetic test data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {recorded} from './recorded.ts';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const URL = 'https://job-boards.greenhouse.io/flexport/jobs/8009198';
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const answers = Object.fromEntries(Object.entries({
  'First Name': 'Test', 'Last Name': 'Person', 'Email': 'test.person@example.com', 'Phone': '6175550100',
  'LinkedIn Profile': 'https://linkedin.com/in/test-person',
  'Are you authorized to work lawfully in the United States for Flexport?': 'Yes',
  'How did you first hear about Flexport?': 'Definitely not an option',
}).map(([q, a]) => [norm(q), a]));
const resume = {name: 'Test_Person_Resume.pdf', base64: Buffer.from('%PDF-1.4\n% synthetic test file\n').toString('base64')};

test('filler on a saved Greenhouse form: fills known fields, keeps edits, hands off the rest', recorded('tests/fixtures/greenhouse-flexport.har'), async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.routeFromHAR('tests/fixtures/greenhouse-flexport.har', {notFound: 'abort'});
    const page = await context.newPage();
    const uploads: string[] = []; page.on('request', q => uploads.push(`${q.method()} ${q.url()}`));
    await page.goto(URL); await page.waitForSelector('#application-form #first_name', {timeout: 60000}); // 60 s: the full suite runs 8 browser files at once
    await page.waitForFunction(() => Object.keys(document.getElementById('first_name')!).some(k => k.startsWith('__reactFiber')));
    await page.fill('#last_name', 'Typed-By-User');                       // a user edit made before filling
    await page.locator('#application-form').evaluate(form=>{
      form.insertAdjacentHTML('beforeend','<label for="short_project">Describe a project</label><textarea id="short_project" maxlength="10" required></textarea>');
    });
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(([answers, resume]) => (window as any).studioFill({answers, resume, settleMs: 800}), [{...answers,'describe a project':'Longer than ten characters'}, resume]);
    const by = (label: string) => r.fields.find((f: any) => f.label.startsWith(label));

    assert.equal(by('First Name').status, 'filled');
    assert.equal(await page.inputValue('#first_name'), 'Test');
    assert.equal(by('Last Name').status, 'kept', 'user edit must win');
    assert.equal(await page.inputValue('#last_name'), 'Typed-By-User');
    assert.equal(by('Email').status, 'filled');
    assert.equal(by('Describe a project').status,'needs_you');
    assert.equal(await page.inputValue('#short_project'),'');
    assert.equal(by('LinkedIn Profile').status, 'filled');

    const auth = by('Are you authorized');
    assert.equal(auth.status, 'filled'); assert.equal(auth.value, 'Yes');
    assert.match(await page.locator('#question_67638160').locator('xpath=ancestor::div[contains(@class,"select__control")]').innerText(), /Yes/);

    assert.equal(by('How did you first hear').status, 'needs_you');      // answer isn't one of the options
    assert.match(by('How did you first hear').note, /No option matches/);
    assert.equal(by('Will you now or in the future').status, 'needs_you'); // no answer -> never guessed
    assert.equal(by('I identify my gender').status, 'needs_you');        // demographic: untouched without an answer

    // The page took the file and started its own upload (a POST to Greenhouse's storage). The replay aborts it,
    // so the page never shows the filename, and the filler must say so rather than claim success.
    assert.ok(uploads.some(u => u.startsWith('POST') && u.includes('amazonaws.com')), 'page started its upload');
    const file = by('Resume');
    assert.equal(file.status, 'needs_you'); assert.match(file.note, /not confirmed the upload/); assert.equal(file.required, true);
    assert.ok(r.summary.requiredOpen >= 2, 'required questions without answers are counted');
  } finally { await browser.close(); }
});

// Step 6: scan the saved form, answer it from the knowledge base with no confirmed answers, fill, and check that
// sensitive and demographic questions are held for you while plain facts fill.
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {resolve as resolveFields, pickOption, slotOf} from '../../apps/server/src/answers.ts';
test('knowledge-base answers on a saved Greenhouse form: facts fill, sensitive and EEO questions wait for you', recorded('tests/fixtures/greenhouse-flexport.har'), async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.routeFromHAR('tests/fixtures/greenhouse-flexport.har', {notFound: 'abort'});
    const page = await context.newPage();
    await page.goto(URL); await page.waitForSelector('#application-form #first_name', {timeout: 60000}); // 60 s: the full suite runs 8 browser files at once
    await page.waitForFunction(() => Object.keys(document.getElementById('first_name')!).some(k => k.startsWith('__reactFiber')));
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const scan: any = await page.evaluate(() => (window as any).studioScan());
    assert.ok(scan.ok && scan.fields.length > 8);
    const rows = resolveFields(store, scan.fields, {company: 'Flexport'});
    const row = (label: string) => rows.find(r => r.label.startsWith(label))!;
    assert.equal(row('First Name').status, 'fill'); assert.equal(row('First Name').source, 'kb');
    assert.equal(row('Email').value, JSON.parse(readFileSync('tests/fixtures/kb/profile.json', 'utf8')).contact.email, 'the application email is the profile\'s');
    assert.equal(row('LinkedIn Profile').status, 'fill');
    assert.equal(row('Are you authorized').status, 'confirm', 'sensitive: offered from the KB, filled only after your OK');
    assert.equal(row('Are you authorized').value, 'Yes');
    assert.equal(row('Will you now or in the future').status, 'confirm');
    assert.notEqual(row('I identify my gender').status, 'fill', 'EEO is never filled unseen'); assert.equal(row('I identify my gender').eeo, true);
    const values = Object.fromEntries(rows.filter(r => r.status === 'fill').map(r => [r.id, r.value]));
    const r: any = await page.evaluate(v => (window as any).studioFill({values: v, settleMs: 300}), values);
    assert.equal(await page.inputValue('#first_name'), 'Jane');
    assert.equal(await page.inputValue('#email'), JSON.parse(readFileSync('tests/fixtures/kb/profile.json', 'utf8')).contact.email);
    assert.ok(r.summary.filled >= 5, `facts fill from the KB (filled ${r.summary.filled})`);
    assert.equal(r.fields.find((f: any) => f.label.startsWith('Are you authorized')).status, 'needs_you', 'not filled before your OK');

    // Ask once, remember: after you confirm the sponsorship answer under one wording, another wording reuses it.
    db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES ('a1','x','Will you now or in the future require sponsorship for employment visa status?','Yes','user',1,0)").run();
    const again = resolveFields(store, [{id: 'q', label: 'Do you require visa sponsorship (e.g. H-1B)?', type: 'select', options: ['Yes', 'No']}]);
    assert.equal(again[0].status, 'confirm', '"now" is a different question from "now or in the future"');
    const same = resolveFields(store, [{id: 'v', label: 'Will you now or at any point in the future require employer visa sponsorship (e.g., H-1B, TN, O-1)?', type: 'select', options: ['Yes', 'No']}]);
    assert.deepEqual([same[0].status, same[0].value, same[0].source], ['confirm', 'Yes', 'answer'], 'same meaning, other wording: your answer is offered, and waits for your OK on this form');
    db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES ('a2','y','Do you require immigration sponsorship to work for Affirm in the United States?','No','user',1,1)").run();
    const now = resolveFields(store, [{id: 'n', label: 'Do you currently require sponsorship to work in the US?', type: 'select', options: ['Yes', 'No']},
      {id: 'f', label: 'Will you require sponsorship at any point in the future?', type: 'select', options: ['Yes', 'No']}]);
    assert.deepEqual(now.map(x => [x.status, x.value]), [['confirm', 'No'], ['confirm', 'Yes']], '"now" offers your "now" answer (No); "future" offers the KB answer (Yes); both wait for your OK');
    assert.notEqual(resolveFields(store, [{id:'opposite', label:'Can you work without visa sponsorship?', type:'text'}])[0].status, 'fill');
    assert.equal(pickOption('Master of Science', ["Bachelor's Degree", "Master's Degree", 'PhD'], 'degree'), "Master's Degree");
    assert.equal(pickOption('December 2025', ['Spring 2026', 'Fall 2026', 'Already graduated'], 'grad_date'), 'Already graduated');
  } finally { await browser.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

// Stripe's apply page: a newsletter form with a hidden spam-trap field on the page, the Greenhouse application in an
// iframe. The scan must reject the newsletter, pick the iframe, and never touch hidden fields.
test('embedded application (Stripe layout): picks the Greenhouse iframe, ignores the newsletter and its hidden trap', recorded('tests/fixtures/greenhouse-flexport.har'), async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.routeFromHAR('tests/fixtures/greenhouse-flexport.har', {notFound: 'abort'});
    await context.route('https://careers.example.test/apply', r => r.fulfill({contentType: 'text/html', body: `<!doctype html><body>
      <form class="newsletter-signup__form"><label for="nl">Get industry insights and updates</label><input id="nl" type="email" aria-label="Email">
        <input name="website" aria-label="Enter your company website" style="position:absolute;left:-9999px;width:0;height:0;opacity:0" tabindex="-1"><button>Subscribe</button></form>
      <iframe id="gh" src="${URL}" style="width:900px;height:1600px"></iframe></body>`}));
    const page = await context.newPage();
    await page.goto('https://careers.example.test/apply');
    const gh = page.frames().find(f => f.url().startsWith(URL))!;
    await gh.waitForSelector('#application-form #first_name');
    await gh.waitForFunction(() => Object.keys(document.getElementById('first_name')!).some(k => k.startsWith('__reactFiber')));
    const src = readFileSync('extension/filler.js', 'utf8');
    // Injected twice, like two Fill clicks: the second run must not throw ("studioFields has already been declared").
    const scans = await Promise.all(page.frames().map(async f => { await f.addScriptTag({content: src}); await f.addScriptTag({content: src}); return {f, r: await f.evaluate(() => (window as any).studioScan())}; }));
    const top = scans.find(x => x.f === page.mainFrame())!.r;
    assert.equal(top.ok, false, 'a newsletter sign-up is not an application form');
    const best = scans.filter(x => x.r.ok).sort((a, b) => b.r.score - a.r.score)[0];
    assert.equal(best.f, gh, 'the Greenhouse iframe wins');
    // Hidden inputs are never listed or filled, even in a form that is chosen.
    await page.evaluate(() => { const f = document.querySelector('form')!; f.querySelector('button')!.textContent = 'Submit application'; for (const n of ['First Name', 'Last Name', 'Phone']) f.insertAdjacentHTML('beforeend', `<label>${n}<input></label>`); f.insertAdjacentHTML('beforeend', '<input type="file">'); });
    const pageScan: any = await page.evaluate(() => (window as any).studioScan());
    assert.ok(pageScan.ok); assert.ok(!pageScan.fields.some((x: any) => /company website/i.test(x.label)), 'hidden spam trap is not a field');
    await page.evaluate(() => (window as any).studioFill({values: {website: 'https://x.test', nl: 'a@b.test'}, settleMs: 50}));
    assert.equal(await page.inputValue('input[name=website]'), '', 'hidden trap stays empty');
  } finally { await browser.close(); }
});

// Greenhouse education block (Stripe's embed): ids school--0 / degree--0 / discipline--0 / start-year--0, and
// search-as-you-type dropdowns whose options load only after typing.
test('education: KB answers by field id, and search-as-you-type dropdowns get typed, loaded and picked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edu-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const browser = await chromium.launch();
  try {
    const rows = resolveFields(store, [
      {id: 'school--0', label: 'School', type: 'select'}, {id: 'degree--0', label: 'Degree', type: 'select'},
      {id: 'discipline--0', label: 'Discipline', type: 'select'}, {id: 'start-year--0', label: 'Start date year', type: 'text'},
      {id: 'end-month--0', label: 'End date month', type: 'select', options: ['January', 'May']},
      {id: 'question_9', label: 'Start date', type: 'text'}]);
    const v = (id: string) => rows.find(r => r.id === id)!;
    assert.deepEqual([v('school--0').value, v('degree--0').value, v('discipline--0').value], ['Example State University', "Master's Degree", 'Data Analytics and Policy']);
    assert.deepEqual([v('start-year--0').status, v('start-year--0').value], ['fill', '2023'], 'education start year, not the job start date');
    assert.equal(v('end-month--0').value, 'May');
    assert.notEqual(v('question_9').status, 'fill', 'the job start date is still a sensitive question for you');

    // A fake async react-select: options appear only after the input receives typed text.
    const page = await (await browser.newContext()).newPage();
    await page.setContent(`<form><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
      <label for="email">Email</label><input id="email"><input type="file" id="resume">
      <label for="school--0">School</label><div class="select__control"><input id="school--0" class="select__input" style="width:200px"></div>
      <label for="discipline--0">Discipline</label><div class="select__control"><input id="discipline--0" class="select__input" style="width:200px"></div></form>`);
    await page.evaluate(() => {
      const lists: Record<string, string[]> = {'school--0': ['Example State Illinois University', 'Example State University', 'Example State State University'], 'discipline--0': ['Data Science', 'Engineering', 'Database Administration']};
      for (const id of Object.keys(lists)) {
        const el = document.getElementById(id) as any, node: any = {props: {options: []}, picked: null, selectOption(o: any) { node.picked = o; node.props.value = o; el.dataset.picked = o.label; }};
        // School behaves like Greenhouse's async-paginate select: options come only from loadOptions(term, loaded, {page}).
        if (id === 'school--0') node.props.loadOptions = async (term: string) => ({options: lists[id].filter(l => l.toLowerCase().includes(term.toLowerCase())).map((l, i) => ({value: 4513225 + i, label: l})), hasMore: false, additional: {page: 2}});
        el.__reactFiber$test = {stateNode: node};
        if (id !== 'school--0') el.addEventListener('input', () => { const q = el.value.toLowerCase(); setTimeout(() => { node.props.options = q ? lists[id].filter(l => l.toLowerCase().includes(q)).map(l => ({label: l, value: l})) : []; }, 300); });
      }
    });
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(() => (window as any).studioFill({values: {'school--0': 'Example State University', 'discipline--0': 'Data Analytics and Policy'}, settleMs: 50}));
    const f = (l: string) => r.fields.find((x: any) => x.label === l);
    assert.equal(await page.getAttribute('#school--0', 'data-picked'), 'Example State University', 'typed "Example State", picked the exact school');
    assert.equal(f('School').status, 'filled');
    assert.equal(await page.getAttribute('#discipline--0', 'data-picked'), null, 'no near-miss: "Data Science" is not your discipline');
    assert.match(f('Discipline').note, /No option matches .*Data Science/);
  } finally { await browser.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

// Greenhouse "Add another" (seen live on one employer): the second entry renders school--1, degree--1 … with the
// same labels as the first. It is your previous degree, and its answers are kept apart from your latest one's.
test('a second education entry: added on the page, answered from your previous degree, never from the first entry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edu2-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const browser = await chromium.launch();
  try {
    const save = (q: string, a: string) => db.prepare(`INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,?)`).run(q, norm(q), q, a, Date.now());
    save('Discipline', 'Data Science'); save('Discipline (previous degree)', 'Electrical Engineering');
    const rows = resolveFields(store, [{id: 'discipline--0', label: 'Discipline', type: 'select'},
      {id: 'school--1', label: 'School (previous degree)', type: 'select'}, {id: 'degree--1', label: 'Degree (previous degree)', type: 'select'},
      {id: 'discipline--1', label: 'Discipline (previous degree)', type: 'select'}, {id: 'start-year--1', label: 'Start date year (previous degree)', type: 'text'}]);
    const v = (id: string) => rows.find(r => r.id === id)!.value;
    assert.deepEqual(['discipline--0', 'school--1', 'degree--1', 'discipline--1', 'start-year--1'].map(v), ['Data Science', 'Example Institute of Technology', "Bachelor's Degree", 'Electrical Engineering', '2018'], 'the previous degree’s saved discipline never replaces the latest one');

    // Each added entry renders in its own box with a "Remove education" button, as on one employer.
    const open = async (schools: string[]) => {
      const page = await (await browser.newContext()).newPage();
      const sel = (id: string) => `<label for="${id}">${id.split('--')[0][0].toUpperCase() + id.split('--')[0].slice(1)}</label><div><input id="${id}" class="select__input"></div>`;
      await page.setContent(`<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
        <label for="email">Email</label><input id="email"><input type="file" id="resume">
        <div class="education--container"><div class="education--form" id="e0">${sel('degree--0')}${sel('discipline--0')}</div><button type="button">Add another</button></div></form>`);
      // A string, not a function: tsx would add helpers the page doesn't have.
      await page.addScriptTag({content: `
        const opts = ${JSON.stringify(["Master's Degree", "Bachelor's Degree", 'Data Science'])}.concat(${JSON.stringify(schools)});
        const wire = id => { const el = document.getElementById(id), node = {props: {options: opts.map(l => ({label: l, value: l}))}, selectOption(o) { node.props.value = o; el.dataset.picked = o.label; }}; el.__reactFiber$test = {stateNode: node}; };
        window.adds = 0; ['degree--0', 'discipline--0'].forEach(wire);
        document.querySelector('.education--container button').addEventListener('click', () => { const n = ++window.adds; setTimeout(() => {
          document.getElementById('e0').insertAdjacentHTML('afterend', '<div class="education--form" id="e' + n + '">' + ['school', 'degree', 'discipline'].map(k => '<label for="' + k + '--' + n + '">' + k[0].toUpperCase() + k.slice(1) + '</label><div><input id="' + k + '--' + n + '" class="select__input"></div>').join('') + '<button type="button" aria-label="Remove education">x</button></div>');
          document.querySelector('#e' + n + ' [aria-label="Remove education"]').addEventListener('click', () => document.getElementById('e' + n).remove());
          ['school', 'degree', 'discipline'].forEach(k => wire(k + '--' + n)); }, 200); });`});
      await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
      const fill = () => page.evaluate(() => (window as any).studioFill({values: {'degree--0': "Master's Degree", 'school--1': 'Example Institute of Technology', 'degree--1': "Bachelor's Degree"}, answers: {discipline: 'Data Science'}, settleMs: 50}));
      return {page, fill, picked: (id: string) => page.getAttribute(`#${id}`, 'data-picked')};
    };
    // The school is in the list: the entry is added once and kept.
    const ok = await open(['Example Institute of Technology']);
    await ok.fill();
    assert.deepEqual([await ok.picked('degree--0'), await ok.picked('school--1'), await ok.picked('degree--1'), await ok.picked('discipline--0'), await ok.picked('discipline--1')], ["Master's Degree", 'Example Institute of Technology', "Bachelor's Degree", 'Data Science', null], 'the label fallback fills only the first entry');
    await ok.page.evaluate(() => { for (const id of ['school--1', 'degree--1']) { const n = (document.getElementById(id) as any).__reactFiber$test.stateNode; n.props.value = {label: (document.getElementById(id) as any).dataset.picked}; } });
    await ok.fill();
    assert.equal(await ok.page.evaluate(() => (window as any).adds), 1, 'a second Fill adds no third entry');
    // Not in the list (live on one employer): the entry Fill added is removed, so it can't block submitting.
    const no = await open([]);
    const r: any = await no.fill();
    assert.equal(await no.page.evaluate(() => !!document.getElementById('school--1')), false, 'the empty entry is removed');
    assert.equal(r.fields.find((f: any) => f.id === 'school--1').status, 'skipped'); assert.match(r.fields.find((f: any) => f.id === 'school--1').note, /entry was removed/);
    assert.equal(r.summary.requiredOpen, 0);
  } finally { await browser.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

// Greenhouse's Education section saves each change onto its last render (seen live on one employer): two changes in
// one tick keep only the second, so Degree showed on the page but was missing on submit.
test('education fields set in turn all stick when the page saves onto its last render', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<form><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
      <label for="email">Email</label><input id="email"><input type="file" id="resume"><label for="degree--0">Degree</label><div><input id="degree--0" class="select__input"></div>
      <label for="end-month--0">End date month</label><div><input id="end-month--0" class="select__input"></div></form>`);
    await page.evaluate(() => {
      const w = window as any; w.answers = {}; let rendered = {};
      for (const [id, field, opts] of [['degree--0', 'degree', ["Master's Degree"]], ['end-month--0', 'end_month', ['May']]] as const) {
        const node: any = {props: {options: opts.map(l => ({label: l, value: l}))}, selectOption(o: any) { node.props.value = o; w.answers = {...rendered, [field]: o.label}; setTimeout(() => { rendered = w.answers; }, 0); }};
        (document.getElementById(id) as any).__reactFiber$test = {stateNode: node};
      }
    });
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    await page.evaluate(() => (window as any).studioFill({values: {'degree--0': "Master's Degree", 'end-month--0': 'May'}, settleMs: 50}));
    assert.deepEqual(await page.evaluate(() => (window as any).answers), {degree: "Master's Degree", end_month: 'May'});
  } finally { await browser.close(); }
});

// Greenhouse re-validates on focus-out (React's onBlur listens to focusout): every filled field must get one,
// or an earlier "This field is required." stays under a filled field.
test('filled fields get a real focus-out so the page re-validates them', async () => {
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext()).newPage();
    await page.setContent(`<form><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
      <label for="email">Email</label><input id="email"><input type="file" id="resume"></form>`);
    await page.evaluate(() => { (window as any).out = []; for (const el of document.querySelectorAll('input')) el.addEventListener('focusout', () => (window as any).out.push(el.id)); });
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    await page.evaluate(() => (window as any).studioFill({values: {first_name: 'Ada', email: 'a@b.test'}, settleMs: 20}));
    const out: string[] = await page.evaluate(() => (window as any).out);
    assert.ok(out.includes('first_name') && out.includes('email'), `focusout on filled fields (got ${out.join(',')})`);
    assert.ok(!out.includes('last_name'), 'untouched fields stay untouched');
  } finally { await browser.close(); }
});

test('other uploads: a transcript is attached from data/documents by the words in its name; unnamed uploads are left to you', async () => {
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext()).newPage();
    const file = (id: string, label: string) => `<label for="${id}">${label}</label><input type="file" id="${id}"><span id="${id}-name"></span>`;
    await page.setContent(`<form><label for="first_name">First Name</label><input id="first_name"><label for="email">Email</label><input id="email"><input type="file" id="resume">
      ${file('ut', 'Undergraduate Transcript')}${file('gt', 'Graduate Transcript')}${file('cl', 'Cover Letter')}</form>
      <script>for (const el of document.querySelectorAll('input[type=file]')) el.addEventListener('change', () => { const s = document.getElementById(el.id + '-name'); if (s) s.textContent = el.files[0].name; });</script>`);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const pdf = Buffer.from('%PDF-1.4\n% synthetic\n').toString('base64');
    const docs = [{name: 'transcript-undergraduate', file: 'Ada_Transcript_Undergraduate.pdf', base64: pdf}, {name: 'transcript-graduate', file: 'Ada_Transcript_Graduate.pdf', base64: pdf}];
    const r: any = await page.evaluate(docs => (window as any).studioFill({values: {}, docs, settleMs: 20}), docs);
    const by = (l: string) => r.fields.find((f: any) => f.label === l);
    assert.deepEqual([by('Undergraduate Transcript').status, by('Undergraduate Transcript').value], ['filled', 'Ada_Transcript_Undergraduate.pdf']);
    assert.deepEqual([by('Graduate Transcript').status, by('Graduate Transcript').value], ['filled', 'Ada_Transcript_Graduate.pdf'], '"graduate" is a word of its own, not part of "undergraduate"');
    assert.equal(by('Cover Letter').status, 'skipped'); assert.match(by('Cover Letter').note, /No approved cover letter for this job \(optional here\)/, 'a cover letter field says what is missing, not that a document is misnamed');
    assert.equal(await page.evaluate(() => (document.getElementById('ut') as HTMLInputElement).files![0].name), 'Ada_Transcript_Undergraduate.pdf');
  } finally { await browser.close(); }
});

// Kula's form: labels not linked to inputs, a placeholder-only field, and a phone box beside a "+1" country picker
// whose mask keeps 10 digits ("+1 555…" became "1 (555) 010-010").
test('Kula-style form: unlinked labels and placeholders are read; phone beside a country picker gets the national number', async () => {
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext()).newPage();
    await page.setContent(`<form>
      <div class="field"><label>First name <span>*</span></label><div><input name="fname"></div></div>
      <div class="field"><label>Last name <span>*</span></label><div><input name="lname"></div></div>
      <div class="field"><input placeholder="Enter email" name="e"></div>
      <div class="field"><label>Phone</label><div class="row"><button type="button" class="country-select">🇺🇸 +1</button><input id="tel" type="tel"></div></div>
      <input type="file" id="resume"></form>`);
    await page.evaluate(() => { const t = document.getElementById('tel') as HTMLInputElement; t.addEventListener('input', () => { const d = t.value.replace(/\D/g, '').slice(0, 10); t.value = d.length > 6 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d; }); });
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const scan: any = await page.evaluate(() => (window as any).studioScan());
    assert.deepEqual(scan.fields.map((f: any) => f.label), ['First name', 'Last name', 'Email', 'Phone']);
    const values = Object.fromEntries(scan.fields.map((f: any) => [f.id, ({'First name': 'Jane', 'Last name': 'Doe', Email: 'a@b.test', Phone: '+1 (555) 010-0100'} as any)[f.label]]));
    const r: any = await page.evaluate(v => (window as any).studioFill({values: v, settleMs: 50}), values);
    assert.equal(await page.inputValue('input[name=fname]'), 'Jane');
    assert.equal(await page.inputValue('input[name=e]'), 'a@b.test');
    assert.equal(await page.inputValue('#tel'), '(555) 010-0100', 'national number, no extra 1');
    assert.equal(r.fields.find((f: any) => f.label === 'Phone').status, 'filled');
  } finally { await browser.close(); }
});

test('Kula opens each empty profile section once and replaces an existing resume with linked bytes', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({contentType:'text/html',body:`<form>
      <input placeholder="Enter first name"><div><p>Education</p><button type="button">Add</button></div>
      <div><p>Experience</p><button type="button">Add</button></div>
      <div role="group"><label for="resume">Resume</label><input id="resume" type="file"><span>old.pdf Uploaded</span></div>
      <input id="cover_letter" type="file"></form>`}));
    await page.goto('https://careers.kula.ai/test/example/apply');
    await page.evaluate(() => {
      for (const button of document.querySelectorAll('button')) button.onclick = () => {
        const input = document.createElement('input');
        input.name = button.previousElementSibling?.textContent === 'Education' ? 'profile.education[0].institution' : 'profile.experience[0].title';
        button.after(input);
      };
      const input = document.querySelector<HTMLInputElement>('#resume')!;
      input.onchange = () => { document.querySelector('span')!.textContent = input.files![0].name + ' Uploaded'; };
    });
    await page.addScriptTag({content:readFileSync('extension/filler.js','utf8')});
    await page.evaluate(() => (window as any).studioPrepareProfile());
    const scan = await page.evaluate(() => (window as any).studioPrepareProfile());
    assert.equal(scan.fields.filter((f:any) => f.id.startsWith('profile.')).length,2);
    const fill = (pdf:any) => page.evaluate(r => (window as any).studioFill({values:{'profile.experience[0].title':'Engineer'},resume:r,settleMs:5}),pdf);
    await fill(null);
    // Profile entries are studioFillProfile's job (step 9); the per-field fill leaves them alone.
    assert.equal(await page.locator('[name="profile.experience[0].title"]').inputValue(),'');
    assert.match(await page.locator('span').innerText(),/old.pdf/);
    const result = await fill(resume);
    assert.equal(result.fields.find((f:any)=>f.id==='resume').status,'filled');
    assert.equal(await page.locator('#resume').evaluate(async e => (e as HTMLInputElement).files![0].text()),'%PDF-1.4\n% synthetic test file\n');
    assert.equal(await page.locator('#cover_letter').inputValue(),'');
  } finally { await browser.close(); }
});

// Step 9 on the real Kula form (saved page; Kula's lookups served from saved real responses): every Education and
// Experience entry, dates through Kula's month picker, exact options only, and a second run changes nothing.
test('Kula profile: 2 education + 4 experience entries from facts, dates picked, no duplicates on a second run', recorded('tests/fixtures/kula-aifund-lookups.json', 'tests/fixtures/kula-aifund-apply.har'), async () => {
  const L = JSON.parse(readFileSync('tests/fixtures/kula-aifund-lookups.json', 'utf8'));
  const profile = {source: 'facts', education: [
    {institution: 'Example State University', degreeLevel: "Master's", area: 'Data Analytics and Policy', location: 'Boston, MA', start: '2023-08', end: '2025-05'},
    {institution: 'Example Institute of Technology', degreeLevel: "Bachelor's", area: 'Mathematics and Physics', start: '2018-08', end: '2022-05'}],
    work: [
    {company: 'Copperfern', title: 'Data Platform Intern', location: 'Toledo, OH', start: '2024-07', end: '2025-04', summary: '• Cut failed loads 31%'},
    {company: 'Copperfern', title: 'Data Platform Co-op', location: 'Toledo, OH', start: '2024-01', end: '2024-06', summary: '• Shortened the batch 35%'},
    {company: 'Quillon', title: 'Backend Developer Intern', location: 'Dayton, OH', start: '2021-06', end: '2021-11', summary: '• Flagged odd pages'},
    {company: 'Brightkelp Tech', title: 'Machine Learning Intern', location: 'Portland, ME', start: '2020-06', end: '2020-12', summary: '• Scheduled model updates'}]};
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.routeFromHAR('tests/fixtures/kula-aifund-apply.har', {notFound: 'abort'});
    await context.route('**/api/internal/**', r => { const u = new globalThis.URL(r.request().url()); r.fulfill({contentType: 'application/json', body: JSON.stringify(L[`${u.searchParams.get('type')}|${u.searchParams.get('q') || ''}`] || {data: [], errors: []})}); });
    const page = await context.newPage();
    await page.goto('https://careers.kula.ai/aifund/65073-ai-engineer/apply/'); await page.waitForSelector('form'); await page.waitForTimeout(800);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(p => (window as any).studioFillProfile({profile: p, wait: 2500}), profile);
    const [edu, exp] = r.sections, f = (e: any, k: string) => e.fields[k];
    assert.equal(edu.entries.length, 2); assert.equal(exp.entries.length, 4);
    assert.deepEqual([f(edu.entries[0], 'institution').value, f(edu.entries[0], 'degree').value, f(edu.entries[0], 'start').value, f(edu.entries[0], 'end').value], ['Example State University', "Master's degree or equivalent", 'Aug 2023', 'May 2025'], 'exact school, never the double-space look-alike');
    assert.equal(f(edu.entries[0], 'location').value, 'Boston, Massachusetts, United States');
    assert.equal(f(edu.entries[1], 'location').status, 'needs_you', 'no campus in your facts: never guessed');
    assert.equal(f(edu.entries[0], 'discipline').status, 'needs_you', 'not in Kula\'s list and not addable: yours to choose');
    assert.deepEqual([f(exp.entries[0], 'company').value, f(exp.entries[0], 'location').value, f(exp.entries[0], 'start').value], ['Copperfern', 'Toledo, Ohio, United States', 'Jul 2024']);
    assert.equal(f(exp.entries[2], 'location').status, 'needs_you', 'Sampletown is not a Kula location');
    assert.deepEqual([edu.entries[0].choose, exp.entries[2].choose], [[{field: 'discipline', value: 'Data Analytics and Policy'}], [{field: 'location', value: 'Dayton, OH'}]], 'the panel asks what to pick instead');
    assert.match(f(exp.entries[3], 'company').note, /added as written/);
    assert.equal(await page.locator('[name="profile.experience[1].summary"]').inputValue(), '• Shortened the batch 35%');
    // An entry already there (e.g. Kula's resume parsing filled the school) still gets its empty fields: clear a degree.
    await page.evaluate(() => { const el: any = document.querySelector('[name="profile.education[0].degree"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, ''); el.dispatchEvent(new Event('input', {bubbles: true})); });
    const again: any = await page.evaluate(p => (window as any).studioFillProfile({profile: p, wait: 1500}), profile);
    assert.equal(f(again.sections[0].entries[0], 'degree').status, 'filled', 'kept entry: its empty degree is filled');
    assert.equal(f(again.sections[0].entries[0], 'institution').status, 'kept');
    assert.deepEqual(again.sections[1].entries.map((e: any) => Object.entries(e.fields).filter(([, x]: any) => x.status === 'filled').map(([k]) => k)), [[], [], [], []], 'nothing already on the page is rewritten');
    assert.deepEqual(await page.evaluate(() => ['education', 'experience'].map(s => new Set([...document.querySelectorAll(`[name^="profile.${s}["]`)].map((e: any) => e.name.match(/\[(\d+)\]/)[1])).size)), [2, 4], 'no duplicate entries');
    // Your saved choice is searched instead of the value the list lacks.
    profile.work[2] = {...profile.work[2], locationChoice: 'Hyderabad, India'} as any;
    const chosen: any = await page.evaluate(p => (window as any).studioFillProfile({profile: p, wait: 1500}), profile);
    assert.equal(f(chosen.sections[1].entries[2], 'location').status, 'filled'); assert.match(f(chosen.sections[1].entries[2], 'location').value, /^Hyderabad, /);
    assert.equal(chosen.sections[1].entries[2].choose, undefined);
  } finally { await browser.close(); }
});

test('profile questions land on the right slot: office yes/no vs your arrangement, years and employment', () => {
  const of = (q: string) => slotOf(q)?.slot;
  assert.equal(of('Are you able to work onsite in a hybrid model 3 days a week?'), 'onsite', 'a yes/no about the office, not your preference');
  assert.equal(of('What is your preferred work arrangement?'), 'remote_pref');
  assert.equal(of('Are you open to remote work?'), 'remote_pref');
  assert.equal(of('How many years of professional experience do you have?'), 'years_experience');
  assert.ok(slotOf('How many years of experience do you have?')?.confirm, 'years are shown for your OK: the question may mean one skill');
  assert.equal(of('Are you currently employed?'), 'currently_employed');
  assert.equal(of('Gender'), 'gender');
  // Immigration history isn't the sponsorship question (it took your sponsorship Yes on one employer's form).
  assert.equal(of('Have you held H-1B status, or had an H-1B petition approved on your behalf, within the preceding 6 years for an employer other than a cap exempt institution?'), 'immigration_history');
  assert.equal(of('Since obtaining your most recent citizenship, did you afterwards become a permanent resident in any other country/region? This does not include temporary statuses such as student visas or time-limited work permits.'), 'immigration_history');
  assert.equal(of('In which country/region do you have citizenship?'), 'immigration_history');
  assert.equal(of('Will you now or in the future require H-1B sponsorship?'), 'sponsorship');
  assert.equal(of('Do you need, or will you need in the future, any immigration related support or sponsorship from Amazon?'), 'sponsorship');
});

test('Bertram (saved real Greenhouse page): the phone Country select counts as filled; answering Hispanic "No" reveals the race question', recorded('tests/fixtures/greenhouse-bertram.har'), async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.routeFromHAR('tests/fixtures/greenhouse-bertram.har', {notFound: 'abort'});
    const page = await context.newPage();
    await page.goto('https://job-boards.greenhouse.io/bertramcapitalmanagement/jobs/8789855002'); await page.waitForSelector('#application-form #first_name', {timeout: 60000}); // 60 s: the full suite runs 8 browser files at once
    await page.waitForFunction(() => Object.keys(document.getElementById('first_name')!).some(k => k.startsWith('__reactFiber')));
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    assert.equal(await page.evaluate(() => !!document.getElementById('race')), false, 'race is hidden until Hispanic/Latino is answered');
    const r: any = await page.evaluate(() => (window as any).studioFill({values: {country: 'United States +1', hispanic_ethnicity: 'No'}, settleMs: 800}));
    const f = (id: string) => r.fields.find((x: any) => x.id === id);
    assert.equal(f('country').status, 'filled', `Country: ${f('country').note || ''}`);
    assert.equal(f('hispanic_ethnicity').status, 'filled');
    assert.equal(await page.evaluate(() => !!document.getElementById('race')), true, 'race appears for the next round (the panel asks you to OK it)');
  } finally { await browser.close(); }
});

test('Bertram (saved real Greenhouse page): the approved cover letter is attached to "Cover Letter", whose input is labelled "Attach"', recorded('tests/fixtures/greenhouse-bertram.har'), async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.routeFromHAR('tests/fixtures/greenhouse-bertram.har', {notFound: 'abort'});
    const page = await context.newPage();
    await page.goto('https://job-boards.greenhouse.io/bertramcapitalmanagement/jobs/8789855002'); await page.waitForSelector('#application-form #first_name', {timeout: 60000}); // 60 s: the full suite runs 8 browser files at once
    await page.waitForFunction(() => Object.keys(document.getElementById('first_name')!).some(k => k.startsWith('__reactFiber')));
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const pdf = Buffer.from('%PDF-1.4\n%cover letter test\n').toString('base64');
    const docs = [{name: 'transcript-undergraduate', base64: pdf, file: 'Me_Transcript_Undergraduate.pdf'}, {name: 'cover-letter', base64: pdf, file: 'Me_Cover_Letter.pdf', note: 'Your approved cover letter for this job'}];
    // The cover letter's dropzone must be live (React attached) before a file can go in, as a person would find it.
    await page.waitForFunction(() => { const e = document.getElementById('cover_letter'); return !!e && Object.keys(e).some(k => k.startsWith('__reactProps')); });
    // Greenhouse starts its upload to storage a moment after the file goes in: wait for it rather than race it.
    // Greenhouse's own upload follows the filler's settle time and its scripts: under a loaded test run that took over
    // 5 s (the flake), so this waits Playwright's usual 30 s. A real break still fails, just later.
    const upload = page.waitForRequest(q => q.method() === 'POST' && q.url().includes('amazonaws.com'));
    const r: any = await page.evaluate(d => (window as any).studioFill({values: {}, docs: d, settleMs: 800}), docs);
    const cover = r.fields.find((f: any) => f.label === 'Cover Letter');
    assert.ok(cover, `a "Cover Letter" row: ${JSON.stringify(r.fields.filter((f: any) => f.file).map((f: any) => [f.label, f.status, f.note]))}`);
    assert.equal(cover.value, 'Me_Cover_Letter.pdf', 'the cover letter, not the transcript');
    // As with the resume test: the page starts its own upload, the replay aborts it, so the filler says so (live, it shows the file).
    assert.ok(await upload, 'the page started uploading the letter');
    assert.equal(cover.status, 'needs_you'); assert.match(cover.note, /not confirmed the upload: check the Cover Letter field/);
  } finally { await browser.close(); }
});

test('Workday-style phone section: with a separate Country Phone Code the number is national; the extension stays empty', async () => {
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext()).newPage();
    await page.setContent(`<form>
      <div><label for="fn">First Name</label><input id="fn"></div><div><label for="ln">Last Name</label><input id="ln"></div>
      <div><label>Country Phone Code</label><div><span>United States of America (+1)</span></div></div>
      <div><label for="pn">Phone Number</label><input id="pn"></div>
      <div><label for="px">Phone Extension</label><input id="px"></div><input type="file" id="resume"></form>`);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(() => (window as any).studioFill({values: {fn: 'Jane', ln: 'Doe', pn: '+1 555-010-0100'}, settleMs: 50}));
    assert.equal(await page.inputValue('#pn'), '5550100100');
    assert.equal(await page.inputValue('#px'), '', 'no answer for the extension');
    assert.equal(r.fields.find((f: any) => f.label === 'Phone Number').status, 'filled');
  } finally { await browser.close(); }
});

test('R1 exit check (saved real Bertram page): Fill twice; your correction between runs survives, nothing is re-typed, nothing is pressed', recorded('tests/fixtures/greenhouse-bertram.har'), async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.routeFromHAR('tests/fixtures/greenhouse-bertram.har', {notFound: 'abort'});
    const page = await context.newPage();
    await page.goto('https://job-boards.greenhouse.io/bertramcapitalmanagement/jobs/8789855002'); await page.waitForSelector('#application-form #first_name', {timeout: 60000}); // 60 s: the full suite runs 8 browser files at once
    await page.waitForFunction(() => Object.keys(document.getElementById('first_name')!).some(k => k.startsWith('__reactFiber')));
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    // A submission is a POST to the application itself; Greenhouse's own upload and tracking requests (their timing
    // varies under load) are not, so they no longer make this test flaky.
    let submitted = 0; page.on('request', r => { if (r.method() === 'POST' && /\/(applications?|submit)\b|\/jobs\/\d+\/?$/i.test(new globalThis.URL(r.url()).pathname)) submitted++; });
    const values = {first_name: 'Test', last_name: 'Person', email: 'test.person@example.com', country: 'United States +1'};
    const first: any = await page.evaluate(v => (window as any).studioFill({values: v, settleMs: 500}), values);
    assert.deepEqual(['first_name', 'last_name', 'email', 'country'].map(id => first.fields.find((x: any) => x.id === id)?.status), ['filled', 'filled', 'filled', 'filled']);
    await page.fill('#last_name', 'Corrected');                                  // you fix something between runs
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); // injected again on the second Fill
    const second: any = await page.evaluate(v => (window as any).studioFill({values: v, settleMs: 500}), values);
    assert.deepEqual(['first_name', 'last_name', 'email', 'country'].map(id => second.fields.find((x: any) => x.id === id)?.status), ['kept', 'kept', 'kept', 'kept'], 'a second run changes nothing already filled');
    assert.equal(await page.inputValue('#last_name'), 'Corrected', 'your correction wins');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#first_name').length), 1, 'no duplicate fields');
    assert.equal(submitted, 0, 'nothing was submitted');
    assert.ok(!(await page.evaluate(() => (globalThis as any).__studioPresses || [])).some((p: any) => !p.refused && /submit/i.test(p.text)), 'no submit-like press');
  } finally { await browser.close(); }
});

test('An upload counts only when its own field shows the file: the name appearing in another upload is not proof', async () => {
  const browser = await chromium.launch();
  try {
    const U = 'https://job-boards.greenhouse.io/acme/jobs/2', context = await browser.newContext();
    await context.route(U, r => r.fulfill({contentType: 'text/html', body: `<!doctype html><form id="application-form">
      <label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email">
      <div role="group" id="g1"><h3 class="label">Resume</h3><span id="shown1"></span></div>
      <div role="group" id="g2"><h3 class="label">Cover Letter</h3><label for="cl">Attach</label><input type="file" id="cl"><span id="shown2"></span></div></form>
      <script>document.getElementById('cl').addEventListener('change', e => { document.getElementById(location.hash === '#right' ? 'shown2' : 'shown1').textContent = e.target.files[0].name; });</script>`}));
    const doc = {name: 'cover-letter', file: 'Cover_Letter.pdf', base64: Buffer.from('%PDF-1.4\n').toString('base64')};
    for (const [hash, want] of [['#wrong', 'needs_you'], ['#right', 'filled']]) {
      const page = await context.newPage(); await page.goto(U + hash); await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
      const r: any = await page.evaluate(d => (window as any).studioFill({values: {}, docs: [d], settleMs: 300}), doc);
      assert.equal(r.fields.find((f: any) => f.file && /cover/i.test(f.label))?.status, want, `page shows the name ${hash}`);
    }
  } finally { await browser.close(); }
});

test('checkbox and radio groups are one question: your answer ticks its options; a lone consent box stays yours', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const box = (id: string, v: string, l: string, type = 'checkbox') => `<div><input type="${type}" required id="${id}_${v}" name="${id}" value="${v}"><label for="${id}_${v}">${l}</label></div>`;
    await page.setContent(`<form id="application-form"><label for="first_name">First Name</label><input id="first_name">
      <fieldset class="checkbox" id="question_52[]" aria-required="true"><legend>Do you have experience in the Creator Economy beyond Twitch? <span>*</span></legend>
        ${box('question_52[]', '1', 'TikTok')}${box('question_52[]', '2', 'Meta / Instagram / Facebook')}${box('question_52[]', '3', 'YouTube')}${box('question_52[]', '4', 'None')}</fieldset>
      <fieldset id="relocate"><legend>Are you open to relocation?</legend>${box('reloc', 'y', 'Yes', 'radio')}${box('reloc', 'n', 'No', 'radio')}</fieldset>
      <div><input type="checkbox" id="consent"><label for="consent">I consent to Acme processing my data</label></div></form>`);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const scan = await page.evaluate(() => (window as any).studioScan());
    const f = (id: string) => scan.fields.find((x: any) => x.id === id);
    assert.deepEqual([f('question_52[]').label, f('question_52[]').type, f('question_52[]').required, f('question_52[]').options],
      ['Do you have experience in the Creator Economy beyond Twitch?', 'multiselect', true, ['TikTok', 'Meta / Instagram / Facebook', 'YouTube', 'None']], 'one question, not one per option');
    assert.deepEqual([f('relocate').type, f('relocate').options], ['select', ['Yes', 'No']]);
    assert.ok(!scan.fields.some((x: any) => /TikTok|YouTube/.test(x.label)), 'no option is a question of its own');
    assert.ok(f('consent'), 'a lone checkbox is still a field');
    const r = await page.evaluate(() => (window as any).studioFill({values: {'question_52[]': 'TikTok; YouTube', relocate: 'No', consent: 'Yes'}, settleMs: 0}));
    const row = (id: string) => r.fields.find((x: any) => x.id === id);
    assert.deepEqual([row('question_52[]').status, row('question_52[]').value, row('relocate').status, row('relocate').value], ['filled', 'TikTok; YouTube', 'filled', 'No']);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('input:checked')].map(i => i.id)), ['question_52[]_1', 'question_52[]_3', 'reloc_n'], 'the consent box is never ticked');
    assert.equal(row('consent').status, 'needs_you');
    const again = await page.evaluate(() => (window as any).studioFill({values: {'question_52[]': 'None'}, settleMs: 0}));
    assert.deepEqual([again.fields.find((x: any) => x.id === 'question_52[]').status, again.fields.find((x: any) => x.id === 'question_52[]').value], ['kept', 'TikTok; YouTube'], 'what is ticked is kept');
    const miss = await (await browser.newPage());
    await miss.setContent(await page.content()); await miss.evaluate(() => document.querySelectorAll('input:checked').forEach((i: any) => { i.checked = false; }));
    await miss.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const m = await miss.evaluate(() => (window as any).studioFill({values: {'question_52[]': 'TikTok; Twitter'}, settleMs: 0}));
    assert.equal(m.fields.find((x: any) => x.id === 'question_52[]').status, 'needs_you', 'an answer with a pick that is not an option ticks nothing');
    assert.equal(await miss.evaluate(() => document.querySelectorAll('input:checked').length), 0);
  } finally { await browser.close(); }
});

test('server: several picks fit a multiselect only when every one is an option', async () => {
  const db = database(':memory:'), store = new Store(db), q = 'Do you have experience in the Creator Economy beyond Twitch?';
  const opts = ['TikTok', 'Meta / Instagram / Facebook', 'YouTube', 'None'];
  const run = (a: string) => { db.prepare("INSERT OR REPLACE INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES ('p',?,?,?,'user',1,1)").run(norm(q), q, a);
    return resolveFields(store, [{id: 'question_52[]', label: q, type: 'multiselect', options: opts}] as any, {})[0]; };
  assert.deepEqual([run('tiktok; youtube').status, run('tiktok; youtube').value], ['fill', 'TikTok; YouTube']);
  assert.equal(run('TikTok; Twitter').value, null);
  db.close();
});

// Greenhouse redraws its upload box once the file is stored, so the box Fill saw is gone by Submit. A complete Fill
// (one employer) then stopped on "resume not attached". The check now finds the file in the form's current upload box, and
// says why when it really isn't there.
test('the resume check survives the page redrawing its upload box, and says why when the file is gone', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
      <label for="email">Email</label><input id="email"><div role="group" class="file-upload" id="box"><div class="label">Resume/CV</div><div class="file-upload__wrapper"><input id="resume" type="file"></div></div></form>
      <script>document.getElementById('resume').addEventListener('change', e => { const n = e.target.files[0].name;
        document.querySelector('.file-upload__wrapper').insertAdjacentHTML('beforeend', '<span>' + n + '</span>');
        setTimeout(() => { document.querySelector('.file-upload__wrapper').outerHTML = '<div class="file-upload__wrapper"><span class="filename">' + n + '</span><button type="button">Remove</button></div>'; }, 600); });</script>`);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(res => (window as any).studioFill({values: {}, resume: res, settleMs: 300}), resume);
    assert.equal(r.fields.find((f: any) => f.file).status, 'filled', 'the page showed the file name');
    await page.waitForSelector('.filename'); // the box Fill saw is gone now
    const check = () => page.evaluate(() => (window as any).studioSubmissionCheck());
    assert.deepEqual([(await check()).uploadsVerified, (await check()).uploadWhy], [true, ''], 'the redrawn box still shows the resume');
    await page.evaluate(() => { document.querySelector('.filename')!.remove(); });
    assert.equal((await check()).uploadsVerified, false);
    assert.match((await check()).uploadWhy, /no longer shows Test_Person_Resume\.pdf/);
  } finally { await browser.close(); }
});
