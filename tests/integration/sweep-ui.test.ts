// The answer sweep, one Save per page (owner's ask): the 10 questions most jobs ask on one page; Save sends
// every filled box (Studio's suggestion included), leaves blank ones open, and the 11th question moves up.
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {chromium} from 'playwright';

test('answer sweep: a page of 10 questions, one Save for every filled box, blanks stay', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  const jobs = [{jobId: 'a', company: 'Acme', title: 'SWE'}, {jobId: 'b', company: 'Beta', title: 'SWE'}];
  let questions = Array.from({length: 11}, (_, i) => ({key: `q${i}`, label: `Question ${i}?`, sensitive: false, eeo: false, page: false, type: 'text',
    value: i === 1 ? 'Suggested' : null, source: i === 1 ? 'model' : null, jobs}));
  const saved: any[] = [];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('http://studio.test/**', async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/needs/answer') {
        const b = route.request().postDataJSON(); saved.push(b); questions = questions.filter(q => q.key !== b.key);
        return route.fulfill({json: {saved: 2, left: []}});
      }
      if (u.pathname === '/api/v1/needs') return route.fulfill({json: {applications: 0, accounts: [], questions: u.searchParams.has('all') ? questions : []}});
      if (u.pathname === '/api/v1/applications') return route.fulfill({json: {applications: []}});
      if (u.pathname === '/api/v1/events') return route.fulfill({contentType: 'text/event-stream', body: 'retry: 600000\n\n'});
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname); if (!f) return route.abort();
      return route.fulfill({contentType: f.fileName.endsWith('.js') ? 'text/javascript' : f.fileName.endsWith('.css') ? 'text/css' : 'text/html', body: f.code ?? Buffer.from(f.source)});
    });
    await page.goto('http://studio.test/#applications/questions');
    await page.getByRole('button', {name: 'Start the answer sweep'}).click();
    const sweep = page.getByRole('region', {name: 'Answer sweep'});
    await sweep.getByLabel('Question 0?').waitFor();
    assert.equal(await sweep.locator('.sweep-card').count(), 10, 'a page of 10');
    assert.equal(await sweep.getByLabel('Question 10?').count(), 0);
    await sweep.getByText('1 more after these').waitFor();
    await sweep.getByLabel('Question 0?').fill('Typed');
    await sweep.getByLabel('Question 2?').fill('Also typed');
    await sweep.getByRole('button', {name: 'Save 3 answers'}).click();
    await page.getByText('Saved 3 answers on 6 jobs.').waitFor();
    assert.deepEqual(saved, [{key: 'q0', value: 'Typed', all: true}, {key: 'q1', value: 'Suggested', all: true}, {key: 'q2', value: 'Also typed', all: true}]);
    // Saved ones leave; the blank ones stay and the 11th moves up.
    await sweep.getByLabel('Question 10?').waitFor();
    assert.equal(await sweep.locator('.sweep-card').count(), 8);
    await sweep.getByRole('button', {name: 'Skip the 8 blank'}).click();
    await sweep.getByText('Nothing left to ask.', {exact: false}).waitFor();
  } finally { await browser.close(); }
});
