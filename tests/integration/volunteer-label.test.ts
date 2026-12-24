import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import {chromium} from 'playwright';
import {factOwners, kbForModels, misattributed, modelMay, resolve, suggest, topFacts, unlabeledMention} from '../../apps/server/src/answers.ts';
import {database} from '../../apps/server/src/db.ts';
import {buildProfile} from '../../apps/server/src/profile.ts';
import {Store} from '../../apps/server/src/store.ts';

// Volunteer work always says so: Mapleroot is unpaid and must never read as a paid job.
test('a volunteer role says so on forms, to models and in what they write', () => {
  const db = database(':memory:');
  try {
    const titles = buildProfile(new Store(db)).work.map(w => w.title);
    assert.deepEqual(titles.filter(t => /Volunteer/.test(t)), ['Web Developer (Volunteer)'], 'only the volunteer role');
  } finally { db.close(); }
  assert.match(kbForModels(), /- Web Developer \(Volunteer\) at Mapleroot/);
  const voice = topFacts('JavaScript debugging with Claude and LLMs', 40).find(f => f.id === 'mapleroot.reminders');
  assert.match(voice!.text, /^As a volunteer at Mapleroot: /);

  const said = (t: string) => misattributed(t, factOwners()).filter(x => /volunteer/.test(x));
  assert.deepEqual(said('At Mapleroot, I fixed a planting assistant that answered its own reminders.'),
    ['it names Mapleroot without saying it is volunteer work']);
  assert.deepEqual(said('As a volunteer at Mapleroot, I fixed a planting assistant that answered its own reminders.'), []);
  assert.equal(said('I volunteer at a food bank. At Mapleroot, I fixed the planting assistant.').length, 1, 'other volunteering is not the label');
  assert.deepEqual(said('At Copperfern, I cut failed loads 31%.'), []);
});

// Seen live: 11 open jobs were offered "Current Company: Mapleroot".
test('the model never offers volunteer work as your current job, nor names it without saying so', async () => {
  const db = database(':memory:'), store = new Store(db);
  const srv = createServer((_, res) => res.end(JSON.stringify({message: {content: JSON.stringify({answers: ['company', 'title', 'org']
    .map(id => ({id, answer: 'Mapleroot', evidence: 'Web Developer (Volunteer) at Mapleroot', reason: 'x'}))})}})));
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    const fields = [{id: 'company', label: 'Current Company', type: 'text'}, {id: 'title', label: 'Current Title', type: 'text'},
      {id: 'org', label: 'Name of one organization you know well', type: 'text'}];
    const rows = resolve(store, fields.map(f => ({...f, required: true})));
    assert.deepEqual(rows.map(r => modelMay(r)), [false, false, true]);
    await suggest(rows, fields, {}, `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, 'test');
    assert.deepEqual(rows.map(r => r.value), [null, null, null]);
    assert.match(rows[2].note || '', /without saying it is volunteer work/);
  } finally { srv.close(); db.close(); }
  assert.equal(unlabeledMention('Former Mapleroot employee here.'), 'Mapleroot');
  assert.equal(unlabeledMention('Mapleroot (volunteer)'), null);
});

// A site that read the resume may keep the title without its label: that entry gets the label, never a second one.
test('a form entry without the label gets it, on Kula and in recipes', async () => {
  const browser = await chromium.launch(), title = 'Web Developer (Volunteer)';
  try {
    const open = async (url: string, body: string) => {
      const page = await browser.newPage();
      await page.route('**/*', r => r.fulfill({contentType: 'text/html', body})); await page.goto(url);
      for (const f of ['filler', 'recipes']) await page.addScriptTag({content: readFileSync(`extension/${f}.js`, 'utf8')});
      return page;
    };
    const recipe = await open('https://acme.wd1.myworkdayjobs.com/apply',
      `<button onclick="window.added = true">Add</button><input data-automation-id="jobTitle" value="Web Developer">`);
    const target = {id: 'jobTitle'};
    const step = {op: 'press', target: {}, button: '^Add$', purpose: 'add', group: 'work-0', say: 'Add', skipIf: {target, value: title}};
    const run = (dry: boolean) => recipe.evaluate(([s, d]: any) => (window as any).studioRecipe.run([s], {dryRun: d}), [step, dry] as any);
    assert.equal((await run(true) as any).results[0].status, 'skipped');
    assert.equal(await recipe.inputValue('[data-automation-id=jobTitle]'), 'Web Developer', 'a dry run types nothing');
    assert.equal((await run(false) as any).results[0].status, 'skipped');
    assert.equal(await recipe.inputValue('[data-automation-id=jobTitle]'), title);
    assert.equal(await recipe.evaluate(() => (window as any).added), undefined, 'no second entry');

    const kula = await open('https://careers.kula.ai/test/example/apply', '<form></form>');
    assert.deepEqual(await kula.evaluate(t => ['Web Developer', t, 'Web Developer – Volunteer', 'Data Engineer', ''].map(x => (window as any).studioUnlabeled(x, t)), title),
      [true, false, false, false, false]);
    assert.equal(await kula.evaluate(() => (window as any).studioUnlabeled('Data Engineer', 'Data Engineer')), false, 'paid roles are left alone');
  } finally { await browser.close(); }
});
