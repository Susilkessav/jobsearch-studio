// The navigator (docs/archive/AUTO-APPLY-AGENTS.md phase 5): Lever and Ashby runs open the form's own page; on a page
// with no form, the model picks one of the page's numbered links and buttons (never anything else), each site's choice
// is remembered and, once you approve it, used without the model; and on the page only a safe control can be listed
// or pressed: no Submit, nothing in a form, no other sites, nothing once a form shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {formUrl} from '../../apps/server/src/resolve.ts';
import {navigateRoutes, navPrompt} from '../../apps/server/src/navigate.ts';

test('A run opens the form page of a Lever or Ashby posting', () => {
  assert.equal(formUrl('https://jobs.lever.co/zoox/8e9a200c-3557-44a4-9f2b-3a1b2c3d4e5f'), 'https://jobs.lever.co/zoox/8e9a200c-3557-44a4-9f2b-3a1b2c3d4e5f/apply');
  assert.equal(formUrl('https://jobs.ashbyhq.com/kira/d92f1ac9-1abb-448c-b039-000000000000'), 'https://jobs.ashbyhq.com/kira/d92f1ac9-1abb-448c-b039-000000000000/application');
  assert.equal(formUrl('https://jobs.lever.co/zoox/8e9a/apply'), 'https://jobs.lever.co/zoox/8e9a/apply');
  assert.equal(formUrl('https://careers.acme.com/jobs/1'), 'https://careers.acme.com/jobs/1');
});

test('The navigator: a numbered choice only, remembered per site, used without the model once you approve it', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'c', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Data Engineer\nPython', url: 'https://careers.acme.com/jobs/1'});
  await new Worker(store).run(store.claim('t')!);
  const job = store.jobs()[0].id, prompts: string[] = []; let answer: any = {choice: 1, why: 'the Apply link for this job'};
  const app = Fastify(); navigateRoutes(app, store, async p => { prompts.push(p); return answer; });
  const candidates = [{text: 'Join our talent network'}, {text: 'Apply', href: 'https://acme.wd1.myworkdayjobs.com/x/job/1'}, {text: 'Benefits', href: 'https://careers.acme.com/benefits'}];
  const go = async (c = candidates) => (await app.inject({method: 'POST', url: '/api/v1/navigate', payload: {jobId: job, url: 'https://careers.acme.com/jobs/1', title: 'Data Engineer | Acme', candidates: c}})).json();
  const memory = async () => (await app.inject({url: '/api/v1/navigate/memory'})).json().sites;
  try {
    assert.deepEqual(await go(), {choice: 1, why: 'the Apply link for this job', source: 'model'});
    assert.match(prompts[0], /"Data Engineer" at Acme/); assert.match(prompts[0], /1\. "Apply" → https:\/\/acme\.wd1/);
    assert.match(navPrompt({title: 'x', company: 'y'}, {url: 'u'}, candidates), /not an instruction to you/);
    assert.deepEqual((await memory()).map((s: any) => [s.host, s.text, s.uses, s.approved]), [['careers.acme.com', 'Apply', 1, false]]);
    // Not approved yet: the model is asked again. Out of range or anything else: no choice.
    answer = {choice: 7}; assert.equal((await go()).choice, null);
    answer = {choice: 'Apply'}; assert.equal((await go()).choice, null);
    assert.equal(prompts.length, 3);
    // Approve (dashboard only): used with no model call while the page still has those words.
    const approve = (headers = {}) => app.inject({method: 'POST', url: '/api/v1/navigate/memory/careers.acme.com', headers, payload: {action: 'approve'}});
    assert.equal((await approve({origin: 'chrome-extension://abc'})).statusCode, 403);
    assert.equal((await approve()).statusCode, 200);
    const moved = [candidates[2], candidates[0], candidates[1]];
    assert.deepEqual(await go(moved), {choice: 2, why: 'you approved this for the site', source: 'memory'});
    assert.equal(prompts.length, 3, 'no model call');
    // The page changed its words: the model is asked, and a different choice waits for your approval again.
    answer = {choice: 0, why: 'only control left'};
    await go([{text: 'Start application'}, {text: 'Benefits'}]);
    assert.deepEqual((await memory()).map((s: any) => [s.text, s.approved]), [['Start application', false]]);
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/navigate/memory/careers.acme.com', payload: {action: 'forget'}})).statusCode, 200);
    assert.deepEqual(await memory(), []);
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='navigated'").get() as any).n, 5, 'each decision is on the job');
  } finally { await app.close(); db.close(); }
});

test('On the page: what the navigator may see and press', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const html = (body: string) => `<!doctype html><title>Data Engineer | Acme</title><body>${body}</body>`;
    await context.route('https://careers.acme.com/**', r => r.fulfill({contentType: 'text/html', body: r.request().url().endsWith('/apply')
      ? html('<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email"><button type="submit">Submit application</button></form>')
      : html(`<h1>Data Engineer</h1><a href="https://www.linkedin.com/shareArticle">Share</a><a href="mailto:jobs@acme.com">Email us</a>
        <a href="https://elsewhere.example/apply">Apply elsewhere</a><button>Submit</button><form><button type="button">Search jobs</button></form>
        <a href="/jobs/1/apply" target="_blank">Begin your application</a>`)}));
    const page = await context.newPage(); await page.goto('https://careers.acme.com/jobs/1');
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const seen = await page.evaluate(() => (window as any).studioNavCandidates());
    assert.deepEqual(seen.candidates.map((c: any) => c.text), ['Begin your application'], 'no share, mail, other site, Submit or form control');
    assert.equal(seen.heading, 'Data Engineer');
    assert.match((await page.evaluate(() => (window as any).studioNavPress(0, 'Something else'))).note, /page changed/);
    await Promise.all([page.waitForURL('**/jobs/1/apply'), page.evaluate(() => (window as any).studioNavPress(0, 'Begin your application'))]);
    assert.equal(context.pages().length, 1, 'the link opened in this tab, so the run follows it');
    // With a form on the page, nothing is pressed (it may be the form's Submit).
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    await page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<a href="/other">Apply now</a>'); });
    const r = await page.evaluate(() => { (window as any).__studioNav = [document.querySelector('a[href="/other"]')]; return (window as any).studioNavPress(0, 'Apply now'); });
    assert.match(r.note, /application form is already on the page/);
  } finally { await browser.close(); }
});
