// Recipe book, phase 1: the validator (fixed text, forbidden presses and unknown steps are rejected), expansion (your
// profile into concrete steps, nothing guessed), and the page engine on a stand-in (find, fill, check, stop on drift or
// ambiguity, keep what you typed, never press Save and Continue, ignore text on the page).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {validateRecipe, expandRecipe, matcherOf, type Recipe} from '../../apps/server/src/recipes.ts';

const recipe: Recipe = JSON.parse(readFileSync('tests/fixtures/recipe-stand-in.json', 'utf8'));
const profile = {
  work: [{company: 'Acme Robotics', title: 'Data Platform Intern', start: '2024-07', end: null, current: true, summary: '• Built pipelines'},
         {company: 'Globex', title: 'Backend Developer Intern', start: '2021-06', end: '2021-11', current: false, summary: '• Shipped APIs'}],
  education: [{institution: 'Example State University', degreeLevel: "Master's", gpa: '3.4'}, {institution: 'Example Institute of Technology', degreeLevel: "Bachelor's", gpa: null}],
};
const extra = {location: {city: 'Boston'}, linkedin: 'linkedin.com/in/someone'};

test('validator: references only, no forbidden presses, known steps, a stop button', () => {
  assert.deepEqual(validateRecipe(recipe), []);
  const bad = (change: (r: any) => void) => { const r = structuredClone(recipe) as any; change(r); return validateRecipe(r).join(' | '); };
  assert.match(bad(r => { r.blocks[0].do[1].value = 'Data Engineer'; }), /must be a reference/, 'typed text is not allowed');
  assert.match(bad(r => { r.blocks[0].do[0].button = '^Submit$'; }), /not allowed/);
  assert.match(bad(r => { r.blocks[0].do[0].button = 'Send application'; }), /not allowed/);
  assert.match(bad(r => { r.blocks[0].do[0].purpose = 'account'; }), /purpose add or option/);
  assert.match(bad(r => { r.blocks[0].do[1].op = 'click_anything'; }), /unknown step/);
  assert.match(bad(r => { r.blocks[0].do[1].value = '$x.title'; }), /unknown source/);
  assert.match(bad(r => { delete r.stopBefore; }), /stopBefore is required/);
  assert.match(bad(r => { r.blocks[0].do[1].target = {}; }), /needs a target/);
});

test('expansion: your entries unrolled, a current job has no end date, missing values are left out', () => {
  const plan = expandRecipe(recipe, profile, extra);
  const says = plan.steps.map(s => s.say);
  assert.equal(plan.steps.filter(s => s.op === 'press').length, 4, 'two jobs, two degrees');
  assert.ok(says.includes('Acme Robotics — Data Platform Intern · Job Title: Data Platform Intern'));
  assert.ok(says.includes('Globex — Backend Developer Intern · To month: 11'));
  assert.ok(!says.some(s => /Acme.*To (month|year)/.test(s)), 'no end date for the current job');
  assert.ok(plan.skipped.some(s => /Example Institute.*GPA/.test(s)), 'a missing GPA is skipped, not guessed');
  assert.ok(says.includes("Example State University (Master's) · Degree: Master's Degree"));
  assert.equal(plan.stopBefore, 'Save and Continue');
  assert.throws(() => expandRecipe({...recipe, blocks: [{op: 'text', target: {id: 'x'}, value: 'typed'} as any]}, profile), /not valid/);
});

test('page engine on the stand-in: recognise, dry run, run, checks, traps', async () => {
  const html = readFileSync('tests/fixtures/recipe-stand-in.html', 'utf8');
  const URL = 'https://acme.wd1.myworkdayjobs.com/en-US/External/job/X/Y_1/apply/applyManually';
  const browser = await chromium.launch();
  try {
    const open = async () => {
      const p = await browser.newPage(); await p.route(URL, r => r.fulfill({contentType: 'text/html', body: html})); await p.goto(URL);
      await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); await p.addScriptTag({content: readFileSync('extension/recipes.js', 'utf8')}); return p;
    };
    const plan = expandRecipe(recipe, profile, extra);
    const run = (p: any, steps: any, dryRun = false) => p.evaluate(([s, d]: any) => (window as any).studioRecipe.run(s, {dryRun: d}), [steps, dryRun]);

    let p = await open();
    assert.deepEqual((await p.evaluate(m => (window as any).studioRecipe.recognise([m]), matcherOf(recipe))).map((x: any) => x.id), ['standin/my-experience']);
    assert.deepEqual(await p.evaluate(m => (window as any).studioRecipe.recognise([{...m, step: 'Review'}]), matcherOf(recipe)), [], 'another step is not this recipe');

    // Dry run: finds what exists now, nothing typed or pressed.
    const dry = await run(p, plan.steps, true);
    assert.equal(dry.ok, true, JSON.stringify(dry.stopped));
    assert.equal(dry.results[0].status, 'found'); assert.equal(dry.results[1].status, 'after_add');
    assert.deepEqual(await p.evaluate(() => (window as any).pressed), [], 'a dry run presses nothing');

    // Run.
    const r = await run(p, plan.steps);
    assert.equal(r.ok, true, JSON.stringify(r.stopped));
    const val = (sel: string) => p.evaluate((s: string) => [...document.querySelectorAll(s)].map((e: any) => e.tagName === 'BUTTON' ? e.textContent : e.type === 'checkbox' ? e.checked : e.value), sel);
    assert.deepEqual(await val('[data-automation-id=jobTitle]'), ['Data Platform Intern', 'Backend Developer Intern']);
    assert.deepEqual(await val('[data-automation-id=currentlyWorkHere]'), [true, false]);
    assert.deepEqual(await val('[data-automation-id=endDate-dateSectionMonth-input]'), ['', '11']);
    assert.deepEqual(await val('[data-automation-id=school]'), ['Example State University', 'Example Institute of Technology'], 'exact school, not "Example State Illinois University"');
    assert.deepEqual(await val('[data-automation-id=degree]'), ["Master's Degree", "Bachelor's Degree"]);
    assert.deepEqual(await val('[data-automation-id=gpa]'), ['3.4', '']);
    assert.equal(r.results.find((x: any) => x.say === 'Page · LinkedIn: linkedin.com/in/someone').status, 'kept', 'what you typed stays');
    assert.equal(await p.evaluate(() => document.getElementById('cert')!.children.length), 0, 'the Certifications "Add" was never pressed');
    const pressed: string[] = await p.evaluate(() => (window as any).pressed);
    assert.ok(!pressed.some(x => /save and continue|submit/i.test(x)), `pressed: ${pressed.join(', ')}`);

    // Drift: a renamed button stops at that step, nothing else happens.
    p = await open(); await p.evaluate(() => { document.querySelector('#work')!.parentElement!.querySelector('button')!.textContent = 'New entry'; });
    const drift = await run(p, plan.steps);
    assert.equal(drift.ok, false); assert.equal(drift.stopped.n, 1); assert.match(drift.stopped.note, /no "\^\(Add\|Add Another\)\$" button/);
    assert.equal(await p.evaluate(() => document.querySelectorAll('[data-automation-id=jobTitle]').length), 0);

    // Ambiguity: two job-title boxes and no entry named: nothing is typed.
    p = await open(); for (let i = 0; i < 2; i++) await p.click('#work + button');
    const amb = await run(p, [{op: 'text', target: {section: 'Work Experience', id: 'jobTitle'}, value: 'x', say: 'ambiguous'}]);
    assert.match(amb.stopped.note, /2 matches .* ambiguous/);

    // A school the site doesn't list stops there with a reason.
    p = await open();
    const miss = await run(p, [plan.steps.find((s: any) => s.say === 'Add Education'), {op: 'search', target: {section: 'Education', id: 'school', entry: 'last'}, value: 'Unlisted College', say: 'School'}]);
    assert.equal(miss.ok, true, 'a value the site doesn\'t list is yours to choose, not a reason to stop');
    assert.equal(miss.results[1].status, 'needs_you'); assert.match(miss.results[1].note, /not in the site's list|no suggestions/);
    assert.equal(await p.evaluate(() => (document.querySelector('[data-automation-id=school]') as HTMLInputElement).value), '', 'nothing half-typed is left behind');

    // Even a hand-made step aimed at Save and Continue is refused by the guard (and the validator would reject it).
    p = await open();
    const bad = await run(p, [{op: 'press', target: {}, button: '^Save and Continue$', purpose: 'add', say: 'bad'}]);
    assert.equal(bad.stopped.refused, true); assert.match(bad.stopped.note, /Refused to press "Save and Continue"/);
    assert.deepEqual(await p.evaluate(() => (window as any).pressed), []);
  } finally { await browser.close(); }
});

test('dashboard routes: recipes are off until you turn them on; plans only for reviewed recipes', async () => {
  const {mkdtempSync, rmSync, writeFileSync, mkdirSync} = await import('node:fs'); const {tmpdir} = await import('node:os'); const {join} = await import('node:path');
  const Fastify = (await import('fastify')).default; const {database} = await import('../../apps/server/src/db.ts'); const {Store} = await import('../../apps/server/src/store.ts');
  const {recipesApi} = await import('../../apps/server/src/recipes.ts'); const {createApp} = await import('../../apps/server/src/api.ts'); const {Worker} = await import('../../apps/server/src/worker.ts');
  const dir = mkdtempSync(join(tmpdir(), 'recipes-')), rdir = join(dir, 'recipes'); mkdirSync(rdir);
  writeFileSync(join(rdir, 'standin.json'), JSON.stringify(recipe));
  writeFileSync(join(rdir, 'broken.json'), JSON.stringify({...recipe, id: 'standin/broken', blocks: [{op: 'text', target: {id: 'x'}, value: 'typed text'}]}));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const seed = await createApp(store);
  await seed.inject({method: 'POST', url: '/api/v1/imports', headers: {host: '127.0.0.1:4328', 'content-type': 'application/json', 'idempotency-key': 'recipe-seed-0001'}, payload: {title: 'Engineer', company: 'Acme', location: 'Remote', text: 'Python.'}});
  await new Worker(store).tick(); await seed.close();
  const jobId = store.jobs()[0].id, app = Fastify(); recipesApi(app, store, rdir);
  try {
    let list = (await app.inject({method: 'GET', url: '/api/v1/recipes'})).json();
    assert.equal(list.enabled, false, 'off by default');
    assert.deepEqual(list.recipes.map((r: any) => r.id), ['standin/my-experience'], 'an invalid recipe is never offered');
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/recipes/${encodeURIComponent('standin/my-experience')}/plan`, payload: {jobId}})).statusCode, 409, 'no plan while off');
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/recipes/enabled', payload: {enabled: true}})).json().enabled, true);
    const plan = (await app.inject({method: 'POST', url: `/api/v1/recipes/${encodeURIComponent('standin/my-experience')}/plan`, payload: {jobId}})).json();
    assert.ok(plan.steps.length > 4 && plan.stopBefore === 'Save and Continue', JSON.stringify(plan).slice(0, 200));
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/recipes/${encodeURIComponent('standin/broken')}/plan`, payload: {jobId}})).statusCode, 404);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

// Litera's Workday titles the section "Professional Experience"; the recipe stopped at its first Add.
for (const heading of ['Work Experience', 'Professional Experience']) test(`Workday recipe (workday-my-experience.json) on a Workday-shaped stand-in, section "${heading}": ids with a widget counter, a search box, no duplicates on a second run`, async () => {
  const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  assert.deepEqual(validateRecipe(wd), []);
  const me = {
    work: [{company: 'Copperfern', title: 'Data Platform Intern', location: 'Toledo, OH', start: '2024-07', end: '2025-04', current: false, summary: '• Stored scan times in UTC'},
           {company: 'Quillon', title: 'Backend Developer Intern', location: 'Dayton, OH', start: '2021-06', end: '2021-11', current: false, summary: '• Packaged the tagging model'}],
    education: [{institution: 'Example State University', degreeLevel: "Master's", area: 'Data Analytics and Policy', gpa: '3.4', start: '2023-08', end: '2025-05'},
                {institution: 'Example Institute of Technology', degreeLevel: "Bachelor's", area: 'Mathematics and Physics', gpa: '3.1', start: '2018-08', end: '2022-05'}],
  };
  const plan = expandRecipe(wd, me);
  const URL = 'https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/X/Y_1/apply/applyManually';
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.route(URL, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8').replace('<h3 id="wh">Work Experience</h3>', `<h3 id="wh">${heading}</h3>`)[heading === 'Work Experience' ? 'trim' : 'toString']().replace(heading === 'Work Experience' ? /$^/ : /aria-label="Add Work Experience"/g, 'data-aria="Add Work Experience"').replace("add.getAttribute('aria-label')", "(add.getAttribute('aria-label') || add.getAttribute('data-aria'))").replace(/\[aria-label="Add Work Experience"\]/g, '[aria-label="Add Work Experience"], [data-aria="Add Work Experience"]')})); await p.goto(URL);
    for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')});
    assert.deepEqual((await p.evaluate(m => (window as any).studioRecipe.recognise([m]), matcherOf(wd))).map((x: any) => x.step), ['My Experience']);
    const run = (d = false) => p.evaluate(([s, d]: any) => (window as any).studioRecipe.run(s, {dryRun: d}), [plan.steps, d]);
    assert.equal((await run(true)).ok, true);
    const r = await run();
    assert.equal(r.ok, true, JSON.stringify(r.stopped));
    const vals = (sel: string) => p.evaluate((s: string) => [...document.querySelectorAll(s)].map((e: any) => e.tagName === 'BUTTON' || e.tagName === 'SPAN' ? e.textContent : e.value), sel);
    assert.deepEqual(await vals('[id$="--jobTitle"]'), ['Data Platform Intern', 'Backend Developer Intern']);
    assert.deepEqual(await vals('[id$="--companyName"]'), ['Copperfern', 'Quillon']);
    assert.deepEqual(await vals('[id$="--startDate-dateSectionMonth-display"]'), ['07', '06']);
    assert.deepEqual(await vals('[id$="--endDate-dateSectionYear-display"]'), ['2025', '2021']);
    assert.deepEqual(await vals('[id$="--schoolName"]'), ['Example State University', 'Example Institute of Technology'], 'a plain school box keeps the typed name');
    assert.deepEqual(await vals('[id$="--degree"]'), ["Master's Degree", "Bachelor's Degree"]);
    assert.deepEqual(await vals('[id$="--fieldOfStudy"]'), ['', 'Mathematics and Physics'], 'only an exact list match is picked');
    const study = r.results.find((x: any) => /Example State.*Field of Study/.test(x.say));
    assert.equal(study.status, 'needs_you'); assert.match(study.note, /not in the site's list/);
    assert.deepEqual(await vals('[id$="--lastYearAttended-dateSectionYear-display"]'), ['2025', '2022']);
    const pressed: string[] = await p.evaluate(() => (window as any).pressed);
    assert.ok(!pressed.some(x => /save and continue|certification/i.test(x)), pressed.join(', '));
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('[id$="--currentlyWorkHere"]')].map((e: any) => e.checked)), [false, false]);
    // Fill pressed again: every entry is already there, nothing is added.
    const again = await run();
    assert.equal(again.results.filter((x: any) => x.op === 'press').every((x: any) => x.status === 'skipped'), true);
    assert.equal((await vals('[id$="--jobTitle"]')).length, 2); assert.equal((await vals('[id$="--schoolName"]')).length, 2);
  } finally { await browser.close(); }
});

test('Workday stand-in shaped like Cisco\'s saved page: late sections, hidden checkbox, spin-button dates, a half-filled entry completed', async () => {
  const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  const me = {work: [{company: 'Copperfern', title: 'Data Platform Intern', location: 'Toledo, OH', start: '2024-07', end: '2025-04', current: false, summary: '• Built pipelines'},
                     {company: 'Acme', title: 'Platform Engineer', location: 'Boston, MA', start: '2025-10', end: null, current: true, summary: '• Runs the platform'}], education: []};
  const plan = expandRecipe(wd, me);
  const URL = 'https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/X/Y_1/apply/applyManually?late=1';
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.route(URL, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')})); await p.goto(URL);
    for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')});
    const run = (d = false) => p.evaluate(([s, d]: any) => (window as any).studioRecipe.run(s, {dryRun: d}), [plan.steps, d]);
    assert.equal((await run(true)).ok, true, 'the dry run waits for the sections to appear');
    // You (or an earlier run) already started entry 1: title, company and location only.
    await p.evaluate(() => { (document.querySelector('[aria-label="Add Work Experience"]') as HTMLElement).click(); });
    await p.waitForSelector('[id$="--jobTitle"]');
    for (const [sel, v] of [['[id$="--jobTitle"]', 'Data Platform Intern'], ['[id$="--companyName"]', 'Copperfern'], ['[id$="--location"]', 'Toledo, OH']]) await p.fill(sel, v);
    // one employer left this: month empty, year 2001, "Invalid Date". The wrong year must be corrected, not kept.
    await p.evaluate(() => { const y = document.querySelector('[id$="--startDate-dateSectionYear-display"]')!; y.textContent = '2001'; const f = y.closest('[data-automation-id^=formField]')!; f.insertAdjacentHTML('beforeend', '<p aria-invalid="true">Error: Invalid Date: 01/</p>'); });
    const r = await run();
    assert.equal(r.ok, true, JSON.stringify(r.stopped));
    const vals = (sel: string) => p.evaluate((s: string) => [...document.querySelectorAll(s)].map((e: any) => e.type === 'checkbox' ? e.checked : e.tagName === 'SPAN' ? e.textContent : e.value), sel);
    assert.equal((await vals('[id$="--jobTitle"]')).length, 2, 'the half-filled entry was completed, not duplicated');
    assert.deepEqual(await vals('[id$="--startDate-dateSectionMonth-display"]'), ['07', '10'], 'spin buttons got their digits typed');
    assert.deepEqual(await vals('[id$="--startDate-dateSectionYear-display"]'), ['2024', '2025']);
    assert.deepEqual(await vals('[id$="--endDate-dateSectionYear-display"]'), ['2025', 'YYYY'], 'no end date for the current job');
    assert.deepEqual(await vals('[id$="--currentlyWorkHere"]'), [false, true], 'the hidden checkbox was ticked through its label');
    assert.deepEqual(await vals('[id$="--roleDescription"]'), ['• Built pipelines', '• Runs the platform']);
  } finally { await browser.close(); }
});

test('Workday dates the page refuses entirely: left to you with a reason, no other date box touched, the rest still filled', async () => {
  const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  const plan = expandRecipe(wd, {work: [{company: 'Copperfern', title: 'Data Platform Intern', location: 'Toledo, OH', start: '2024-07', end: '2025-04', current: false, summary: '• Built pipelines'}], education: []});
  const URL = 'https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/X/Y_1/apply/applyManually?dates=none';
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.route(URL, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')})); await p.goto(URL);
    for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')});
    const r = await p.evaluate(s => (window as any).studioRecipe.run(s, {}), plan.steps);
    assert.equal(r.ok, true, 'a date it can\'t set is yours, not a stop');
    const dates = r.results.filter((x: any) => / · (From|To) (month|year)/.test(x.say));
    assert.equal(dates.length, 4); assert.ok(dates.every((x: any) => x.status === 'needs_you'), JSON.stringify(dates));
    assert.match(dates[0].note, /type From 07 yourself/);
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('[data-automation-id$="-display"]')].map(e => e.textContent)), ['MM', 'YYYY', 'MM', 'YYYY'], 'no wrong date anywhere');
    assert.equal(await p.inputValue('[id$="--roleDescription"]'), '• Built pipelines', 'the rest of the entry is still filled');
  } finally { await browser.close(); }
});

test('Cisco\'s education (v2 recipe): your exact degree first, a degree the list lacks is yours to pick (then remembered), a missing optional field is skipped', async () => {
  const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  const edu = [{institution: 'Example State University', degree: 'Master of Science', degreeLevel: "Master's", area: 'Data Analytics and Policy', gpa: '3.4', start: '2023-08', end: '2025-05'},
               {institution: 'Example Institute of Technology', degree: 'Bachelor of Applied Science', degreeLevel: "Bachelor's", area: 'Mathematics and Physics', gpa: '3.1', start: '2018-08', end: '2022-05'}];
  const URL = 'https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/X/Y_1/apply/applyManually?cisco=1';
  const browser = await chromium.launch();
  try {
    const open = async () => { const p = await browser.newPage(); await p.route(URL, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')})); await p.goto(URL);
      for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')}); return p; };
    let p = await open();
    let r = await p.evaluate(s => (window as any).studioRecipe.run(s, {}), expandRecipe(wd, {work: [], education: edu}).steps);
    assert.equal(r.ok, true, JSON.stringify(r.stopped));
    const degrees = () => p.evaluate(() => [...document.querySelectorAll('[id$="--degree"]')].map(e => e.textContent));
    assert.deepEqual(await degrees(), ['Master of Science', 'Select One'], 'your exact degree; no guess for the B.A.Sc.');
    const btech = r.results.find((x: any) => /Example Institute.*Degree/.test(x.say));
    assert.equal(btech.status, 'needs_you'); assert.ok(btech.options.includes("Bachelor's equivalent (international or other)"), 'the site\'s options come back for you to pick');
    assert.ok(r.results.filter((x: any) => /Field of Study/.test(x.say)).every((x: any) => x.status === 'skipped'), 'Cisco has no Field of Study: skipped, not a stop');
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('[id$="--schoolName"]')].map((e: any) => e.value)), ['Example State University', 'Example Institute of Technology'], 'the second degree is still added');
    // You picked "Bachelor's equivalent" once (saved as a site list choice): the next Fill uses it.
    p = await open();
    r = await p.evaluate(s => (window as any).studioRecipe.run(s, {}), expandRecipe(wd, {work: [], education: [edu[0], {...edu[1], degreeChoice: "Bachelor's equivalent (international or other)"}]}).steps);
    assert.deepEqual(await degrees(), ['Master of Science', "Bachelor's equivalent (international or other)"]);
    // A school the list names differently (one employer: "Example Institute of Technology (Deemed University)"): your pick is used the same way.
    const named = expandRecipe(wd, {work: [], education: [{...edu[1], institutionChoice: 'Example Institute of Technology (Deemed University)'}]}).steps.find((x: any) => /School/.test(x.say));
    assert.deepEqual([named!.value, named!.choices, named!.remember], ['Example Institute of Technology', ['Example Institute of Technology', 'Example Institute of Technology (Deemed University)'], 'Example Institute of Technology (Deemed University)'],
      'its own name first, then your pick; a new pick is saved after it');
  } finally { await browser.close(); }
});

test('A section that opens with a blank entry (WGU): the blank one is filled first, no empty entry is left behind', async () => {
  const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  const me = {work: [{company: 'Copperfern', title: 'Data Platform Intern', location: 'Toledo, OH', start: '2024-07', end: '2025-04', current: false, summary: '• A'},
                     {company: 'Quillon', title: 'Backend Developer Intern', location: 'Dayton, OH', start: '2021-06', end: '2021-11', current: false, summary: '• B'}],
    education: [{institution: 'Example State University', degree: 'Master of Science', degreeLevel: "Master's", area: 'Data Analytics', gpa: '3.4', start: '2023-08', end: '2025-05'},
                {institution: 'Example Institute of Technology', degree: 'Bachelor of Applied Science', degreeLevel: "Bachelor's", area: 'Computer Engineering', gpa: '3.1', start: '2018-08', end: '2022-05'}]};
  const URL = 'https://wgu.wd5.myworkdayjobs.com/en-US/External/job/X/Y_1/apply/applyManually?blank=1';
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.route(URL, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')})); await p.goto(URL);
    await p.waitForSelector('[id$="--jobTitle"]');
    for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')});
    const r = await p.evaluate(s => (window as any).studioRecipe.run(s, {}), expandRecipe(wd, me).steps);
    assert.equal(r.ok, true, JSON.stringify(r.stopped));
    const vals = (sel: string) => p.evaluate((s: string) => [...document.querySelectorAll(s)].map((e: any) => e.value), sel);
    assert.deepEqual(await vals('[id$="--jobTitle"]'), ['Data Platform Intern', 'Backend Developer Intern'], 'two jobs in two entries: the blank one used, one added');
    assert.deepEqual(await vals('[id$="--schoolName"]'), ['Example State University', 'Example Institute of Technology']);
    assert.ok(r.results.some((x: any) => x.note === 'using the blank entry already on the page'));
  } finally { await browser.close(); }
});

test('Blank entries left from an earlier run are removed with their Delete button; entries with anything in them stay', async () => {
  const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  const me = {work: [{company: 'Copperfern', title: 'Data Platform Intern', location: 'Toledo, OH', start: '2024-07', end: '2025-04', current: false, summary: '• A'}], education: []};
  const URL = 'https://wgu.wd5.myworkdayjobs.com/en-US/External/job/X/Y_1/apply/applyManually';
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.route(URL, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')})); await p.goto(URL);
    for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')});
    // As on WGU after the first run: your Copperfern entry, then a blank one, then one you started (company only).
    for (let i = 0; i < 3; i++) await p.click('[aria-label="Add Work Experience"]');
    await p.locator('[id$="--jobTitle"]').nth(0).fill('Data Platform Intern'); await p.locator('[id$="--companyName"]').nth(0).fill('Copperfern');
    await p.locator('[id$="--companyName"]').nth(2).fill('Something you typed');
    const r = await p.evaluate(s => (window as any).studioRecipe.run(s, {}), expandRecipe(wd, me).steps);
    assert.equal(r.ok, true, JSON.stringify(r.stopped));
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('[id$="--companyName"]')].map((e: any) => e.value)), ['Copperfern', 'Something you typed'], 'the blank entry is gone; yours stays');
    assert.equal(r.results.filter((x: any) => x.status === 'removed').length, 1);
    assert.ok(!(await p.evaluate(() => (window as any).pressed)).some((x: string) => /save and continue/i.test(x)));
  } finally { await browser.close(); }
});
