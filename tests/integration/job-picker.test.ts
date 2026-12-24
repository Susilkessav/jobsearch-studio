import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';

test('job chooser searches beyond sixty, confirms separately, and cancels with Escape', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage(); await page.setContent('<main></main>');
    await page.addScriptTag({content: readFileSync('extension/job-picker.js', 'utf8')});
    await page.evaluate(() => {
      const w = window as any;
      const jobs = Array.from({length: 80}, (_, i) => ({jobId: `j${i}`, company: 'Baseten',
        title: `Software Engineer – Inference ${i}`, location: i === 79 ? 'New York' : 'US',
        status: i === 79 ? 'Submitted' : 'Saved', active: i !== 79, url: `https://example.com/jobs/${i}`}));
      w.changes = 0; w.picker = w.studioJobPicker({jobs, value: 'j0'});
      w.picker.onchange = () => w.changes++; document.querySelector('main')!.append(w.picker);
    });
    const search = page.getByRole('textbox', {name: 'Search jobs'});
    assert.equal(await search.isVisible(), false);
    await page.getByRole('button', {name: /Change/}).click();
    await search.fill('https://example.com/jobs/79');
    await page.getByRole('button', {name: /Inference 79/}).click();
    assert.equal(await page.evaluate('window.picker.value'), 'j0');
    await page.getByRole('button', {name: 'Use this job'}).click();
    assert.equal(await page.evaluate('window.picker.value'), 'j79');
    assert.equal(await page.evaluate('window.changes'), 1);
    await page.getByRole('button', {name: /Change/}).click(); await search.press('Escape');
    assert.equal(await search.isVisible(), false);
    assert.equal(await page.evaluate('window.picker.value'), 'j79');
  } finally { await browser.close(); }
});

test('the chooser asks Studio for more of your jobs as you type (a job just imported)', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage(); await page.setContent('<main></main>');
    await page.addScriptTag({content: readFileSync('extension/job-picker.js', 'utf8')});
    // As text: the test runner names functions in a way the page can't run.
    await page.evaluate(`window.asked = [];
      window.picker = window.studioJobPicker({jobs: [{jobId: 'r1', company: 'Quill AI', title: 'ML Engineer I', active: true}], value: '',
        find: async q => { window.asked.push(q); return /zeph/i.test(q) ? [{jobId: 'new1', company: 'Zephyr Labs', title: 'Data Engineer I', status: 'To decide · No approved resume yet'}] : []; }});
      document.querySelector('main').append(window.picker);`);
    await page.getByRole('button', {name: /Choose a job/}).click();
    await page.getByRole('textbox', {name: 'Search jobs'}).fill('zeph');
    await page.getByRole('button', {name: /Zephyr Labs/}).click();
    await page.getByRole('button', {name: 'Use this job'}).click();
    assert.equal(await page.evaluate('window.picker.value'), 'new1');
    assert.deepEqual(await page.evaluate('window.asked'), ['zeph'], 'asked once, after typing stopped');
    assert.match(await page.getByRole('button', {name: /Zephyr Labs/}).innerText(), /Data Engineer I/);
  } finally { await browser.close(); }
});

test('LinkedIn offers every job and asks when a company has several roles', async () => {
  const db = database(':memory:'), store = new Store(db), worker = new Worker(store);
  for (let i = 0; i < 65; i++) {
    store.enqueue('import', 'manual', `picker-${i}`, {title: `Software Engineer ${i}`, company: i < 2 ? 'Baseten' : `Company ${i}`,
      location: 'US', text: `Company ${i} hires a Software Engineer ${i} using Python and SQL.`});
    await worker.run(store.claim('picker')!);
  }
  const app = Fastify(); outreach(app, store, {ask: async () => { throw new Error('Choosing jobs must not call a model'); }});
  try {
    const response = (await app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft',
      payload: {name: 'Alex Example', company: 'Baseten', box: 'message'}})).json();
    assert.equal(response.needJob, true);
    assert.equal(response.jobs.length, 65);
    assert.equal(response.jobs.filter((j: any) => j.reason === 'At their company').length, 2);
    assert.equal(new Set(response.jobs.map((j: any) => j.jobId)).size, 65);
    const panel = (await app.inject({url: '/api/v1/outreach/for?company=Baseten'})).json();
    assert.equal(panel.matched.length, 2);
    assert.equal(panel.others.length, 63);
    assert.ok(panel.others.every((j: any) => j.title && j.status));
  } finally { await app.close(); db.close(); }
});
