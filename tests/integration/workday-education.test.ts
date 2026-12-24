// Workday education: the open fields on Workday were Degree, Field of Study and School. A degree is matched by
// every name it goes by and never by another degree of its level; a pick you make on one employer's list adds to the
// names you accept instead of replacing the last one; a search box is searched again by each name you accept.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {database, id} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {norm, pickOption, resolve} from '../../apps/server/src/answers.ts';
import {buildProfile, choiceLabel} from '../../apps/server/src/profile.ts';
import {expandRecipe, type Recipe} from '../../apps/server/src/recipes.ts';

const CISCO = ['Doctor of Medicine (MD)', 'Associate of Science', 'Bachelor of Science', 'Master of Education', 'Master of Laws', 'Master of Engineering',
  'Master of Arts', 'Master of Business Administration', 'Master of Science', "Master's equivalent (international or other)", "Bachelor's equivalent (international or other)"];

test('A degree by its names, never another degree of its level', () => {
  assert.equal(pickOption('Master of Science', CISCO, 'degree'), 'Master of Science', 'not "Master of Education", the first master\'s listed');
  assert.equal(pickOption("Master's Degree", CISCO.filter(o => o !== 'Master of Science'), 'degree'), null, 'no master\'s that is yours: ask');
  assert.equal(pickOption('Master of Science', ['Associate', 'Bachelor of Science (B.S)', 'Master of Science (M.S)', 'Doctorate'], 'degree'), 'Master of Science (M.S)');
  assert.equal(pickOption('Bachelor of Applied Science', ['Bachelor of Science (B.S)', 'Master of Science (M.S)'], 'degree'), null, 'a B.A.Sc. is not a B.S. unless you say so');
  assert.equal(pickOption('Master of Science', ['Bachelors Degree', 'Masters Degree'], 'degree'), 'Masters Degree');
  assert.equal(pickOption('Master of Science', ['MS', 'BS', 'PhD'], 'degree'), 'MS');
  assert.equal(pickOption("Master's Degree", ["Bachelor's Degree (BA, BS)", "Master's Degree (MA, MS, MBA)"], 'degree'), "Master's Degree (MA, MS, MBA)");
  assert.equal(pickOption('Master of Science', ['Master of Science in Nursing'], 'degree'), null);
});

test('Your picks for a list add up; the plan tries the real name, its other names, then every pick', () => {
  const db = database(':memory:'), store = new Store(db);
  const pick = (value: string, answer: string) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,?)")
    .run(id(), norm(choiceLabel(value)), choiceLabel(value), answer, Date.now());
  try {
    const e0 = buildProfile(store).education[0];
    // A Workday list read ahead (the regular fill): your degree's own name, not the first master's on the list.
    assert.equal(resolve(store, [{id: 'education-7--degree', label: 'Degree', type: 'select', options: CISCO} as any])[0].value, e0.degree);
    pick(e0.degree, `${e0.degree} (M.S)`); pick(`${e0.degree} (M.S)`, 'Master / Higher University Degree / Diploma');
    const e = buildProfile(store).education[0];
    assert.deepEqual(e.degreeChoices, [`${e0.degree} (M.S)`, 'Master / Higher University Degree / Diploma'], 'both picks, oldest first');
    const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
    const step = expandRecipe(wd, {work: [], education: [e]}).steps.find(s => /Degree$/.test(s.say.split(':')[0]))!;
    assert.equal(step.value, e0.degree, 'the real name first');
    assert.ok(step.choices!.includes('Master / Higher University Degree / Diploma') && step.choices!.includes("Master's Degree"));
    assert.equal(step.remember, 'Master / Higher University Degree / Diploma', 'a new pick is saved after the last one');
  } finally { db.close(); }
});

test('On the page: an earlier pick that this list has is used; a search box is searched again by a name you accept', async () => {
  const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  const edu = [{institution: 'Example State University', degree: 'Master of Science', degreeLevel: "Master's", area: 'Applied Data Engineering', areaChoices: ['Computer Engineering'], gpa: '3.4', start: '2023-08', end: '2025-05'},
    {institution: 'Example Institute of Technology', degree: 'Bachelor of Applied Science', degreeLevel: "Bachelor's", area: 'Mathematics and Physics', gpa: '3.1', start: '2018-08', end: '2022-05',
      degreeChoices: ['Bachelor of Science (B.S)', "Bachelor's equivalent (international or other)"]}];
  const browser = await chromium.launch();
  const open = async (url: string) => { const p = await browser.newPage(); await p.route(url, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')})); await p.goto(url);
    for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')}); return p; };
  try {
    let p = await open('https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/X/Y_1/apply/applyManually?cisco=1');
    let r = await p.evaluate(s => (window as any).studioRecipe.run(s, {}), expandRecipe(wd, {work: [], education: edu as any}).steps);
    assert.equal(r.ok, true, JSON.stringify(r.stopped));
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('[id$="--degree"]')].map(e => e.textContent)), ['Master of Science', "Bachelor's equivalent (international or other)"],
      'B.S. (your first pick) isn\'t on this list; your second pick is');
    p = await open('https://acme.wd1.myworkdayjobs.com/en-US/External/job/X/Y_1/apply/applyManually');
    r = await p.evaluate(s => (window as any).studioRecipe.run(s, {}), expandRecipe(wd, {work: [], education: [edu[0]] as any}).steps);
    const study = r.results.find((x: any) => /Field of Study/.test(x.say));
    assert.equal(study.status, 'filled', JSON.stringify(study));
    assert.equal(await p.evaluate(() => (document.querySelector('[id$="--fieldOfStudy"]') as HTMLInputElement).value), 'Computer Engineering', 'no result for its own name; found by your pick');
  } finally { await browser.close(); }
});
