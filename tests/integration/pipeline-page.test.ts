// Pipeline (docs/DASHBOARD-CLEANUP.md phase 4): it opens on the applications, not on their questions; what only
// your company limit holds is one folded group with its own Apply anyway; each row shows one action, the rest under More.
import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright';
import {build} from 'vite';

test('Pipeline: what needs you first, the company limit folded with Apply anyway, one action a row', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  const row = (id: string, say: string, section = 'packet') => ({id, title: `Role ${id}`, company: `Co ${id}`, tab: 'needs', stage: 'ready', label: '', activityAt: Date.now(), dispatch: null, next: {say, section}});
  const limit = 'Company limit: you have 2 Co applications already (A; B). Press Apply anyway on this job to send it too.';
  let queue = [{job_id: 'asks', state: 'left_for_you', reason: '1 question needs your answer'}, ...['x', 'y'].map(job_id => ({job_id, state: 'left_for_you', reason: limit}))];
  const posts: string[] = [];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}});
    await page.route('http://studio.test/**', async route => {
      const u = new URL(route.request().url()), path = u.pathname.replace('/api/v1', '');
      if (route.request().method() === 'POST') { posts.push(`${path} ${route.request().postData()}`); queue = queue.filter(q => q.job_id !== 'x'); return route.fulfill({json: {}}); }
      if (path === '/applications') return route.fulfill({json: {applications: [row('x', limit), row('y', limit), row('asks', 'Answer 1 question.', 'answers')].filter(r => queue.some(q => q.job_id === r.id))}});
      if (path === '/auto') return route.fulfill({json: {mode: 'trial', queue}});
      if (path === '/needs') return route.fulfill({json: {applications: 1, accounts: [], questions: [{key: 'q', label: 'Which office?', jobs: [{jobId: 'asks', company: 'Co asks', title: 'Role asks'}]}]}});
      if (path === '/events') return route.fulfill({contentType: 'text/event-stream', body: 'retry: 600000\n\n'});
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname); if (!f) return route.abort();
      return route.fulfill({contentType: f.fileName.endsWith('.js') ? 'text/javascript' : f.fileName.endsWith('.css') ? 'text/css' : 'text/html', body: f.code ?? Buffer.from(f.source)});
    });
    await page.goto('http://studio.test/#applications');
    const asks = page.locator('.row[data-job-id="asks"]');
    await asks.waitFor();
    assert.ok((await asks.boundingBox())!.y < 900, 'the first application shows without scrolling');
    assert.equal(await page.getByRole('region', {name: 'Needs you'}).count(), 0, 'its questions are a page of their own');
    assert.equal(await asks.getByRole('link', {name: 'Answer', exact: true}).getAttribute('href'), '#application/asks/answers');
    assert.equal(await asks.getByRole('link', {name: 'Open', exact: true}).isVisible(), false, 'the rest is under More');
    await asks.getByText('More', {exact: true}).click();
    await asks.getByRole('link', {name: 'Open', exact: true}).waitFor();

    assert.equal(await page.locator('.row[data-job-id="x"]').count(), 0, 'held by the limit: folded');
    await page.getByText('Held by your company limit').click();
    await page.locator('.row[data-job-id="x"]').getByRole('button', {name: 'Apply anyway'}).click();
    await page.getByText('Noted: Auto-apply will send this one too.').waitFor();
    assert.deepEqual(posts, ['/jobs/x/company-limit {"action":"override"}']);
    await page.locator('.row[data-job-id="x"]').waitFor({state: 'detached'});

    await page.getByRole('link', {name: 'Answer them'}).click();
    await page.getByRole('region', {name: 'Needs you'}).getByText('1 of 1').waitFor();
  } finally { await browser.close(); }
});
