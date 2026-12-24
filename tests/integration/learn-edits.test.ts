// Learn from your edits: the dashboard refuses what must never be learned, whatever the extension sends, and the
// page watcher only reads the form when you press the page's own Save and Continue (it opens and presses nothing).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Fastify from 'fastify';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {learn} from '../../apps/server/src/learn.ts';

test('Learned edits: sensitive, demographic, per-job and written answers are refused; list choices are saved', async () => {
  const db = database(':memory:'), app = Fastify(); let time = 1000;
  learn(app, new Store(db), () => ++time);
  try {
    const post = (edits: object[]) => app.inject({method: 'POST', url: '/api/v1/learn-edits', payload: {edits}});
    assert.equal((await post([{kind: 'answer', label: 'LinkedIn Profile', value: 'x'}])).statusCode, 409, 'off until you turn it on');
    await app.inject({method: 'PUT', url: '/api/v1/learn-edits', payload: {days: 7}});
    const r = await post([
      {kind: 'answer', label: 'What are your salary expectations?', value: '$1'},
      {kind: 'answer', label: 'Gender', value: 'Prefer not to say'},
      {kind: 'answer', label: 'Will you now or in the future require sponsorship?', value: 'Yes'},
      {kind: 'answer', label: 'Do you know anyone who works here?', value: 'Yes'},
      {kind: 'answer', label: 'Anything else you want us to know?', value: 'A paragraph', type: 'textarea'},
      {kind: 'answer', label: 'LinkedIn Profile', value: 'https://linkedin.com/in/me'},
      {kind: 'list_choice', label: 'Bachelor of Science', value: "Bachelor's Degree"},
    ]);
    assert.equal(r.statusCode, 200, r.body);
    const d = r.json();
    assert.deepEqual(d.saved, ['LinkedIn Profile', 'Site list choice for Bachelor of Science']);
    assert.deepEqual(d.skipped.map((x: any) => x.why), ['sensitive', 'demographic', 'sensitive', 'per job', 'written for this job']);
    assert.deepEqual((db.prepare('SELECT question_text FROM profile_answers ORDER BY question_text').all() as any[]).map(a => a.question_text), ['LinkedIn Profile', 'Site list choice for Bachelor of Science']);
  } finally { await app.close(); db.close(); }
});

test('The page watcher hands over the form as you left it when you press Save and Continue, opening nothing', async () => {
  const URL = 'https://wgu.wd5.myworkdayjobs.com/en-US/External/job/X/Y_1/apply/applyManually';
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.route(URL, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')})); await p.goto(URL);
    await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); // injected again on every Fill: still one listener
    await p.click('[aria-label="Add Work Experience"]');
    await p.locator('[id$="--jobTitle"]').fill('Data Platform Intern');
    await p.evaluate(() => { (window as any).got = []; document.addEventListener('studio-edits', (e: any) => (window as any).got.push(JSON.parse(e.detail))); (window as any).studioWatchEdits(); (window as any).studioWatchEdits(); });
    await p.click('[aria-label="Add Work Experience"]'); // not an advance button: nothing is handed over
    assert.equal(await p.evaluate(() => (window as any).got.length), 0);
    await p.evaluate(() => { (window as any).pressed = []; });
    await p.click('text=Save and Continue');
    const got = await p.evaluate(() => (window as any).got);
    assert.equal(got.length, 1, 'one hand-over per press');
    assert.deepEqual(got[0].fields.filter((f: any) => /jobTitle$/.test(f.id)).map((f: any) => f.value), ['Data Platform Intern', '']);
    assert.deepEqual(await p.evaluate(() => (window as any).pressed), ['Save and Continue'], 'it pressed nothing itself');
    assert.equal(await p.evaluate(() => [...document.querySelectorAll('[role=listbox]')].every((l: any) => l.hidden)), true, 'no list was opened');
  } finally { await browser.close(); }
});

test('A Workday dropdown with an unlinked label is read by its question, and a placeholder is never learned', async () => {
  const db = database(':memory:'), app = Fastify(); let time = 1000;
  learn(app, new Store(db), () => ++time);
  try {
    await app.inject({method: 'PUT', url: '/api/v1/learn-edits', payload: {days: 1}});
    const r = (await app.inject({method: 'POST', url: '/api/v1/learn-edits', payload: {edits: [{kind: 'answer', label: 'Select One Required', value: 'No'}, {kind: 'answer', label: 'Country', value: 'United States of America'}]}})).json();
    assert.deepEqual([r.saved, r.skipped.map((x: any) => x.why)], [['Country'], ['not a question (a placeholder)']]);
  } finally { await app.close(); db.close(); }
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(), URL = 'https://acme.wd1.myworkdayjobs.com/x';
    await p.route(URL, r => r.fulfill({contentType: 'text/html', body: `<div data-automation-id="applyFlowPage"><div data-automation-id="formField-q1"><legend><div data-automation-id="richText">Are you at least 18 years old?</div></legend>
      <button type="button" aria-haspopup="listbox" aria-label="Select One Required" id="q1">Select One</button></div></div>`}));
    await p.goto(URL); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const f = await p.evaluate(() => (window as any).studioSnapshot().fields);
    assert.deepEqual(f.map((x: any) => x.label), ['Are you at least 18 years old?']);
  } finally { await browser.close(); }
});
