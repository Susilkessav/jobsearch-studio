// A thank-you page that replaces the form without loading (Ashby) is recorded even when the tab closes seconds later
//. The real extension in a real browser; the employer page and Studio are made up here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {runnerExtension} from '../../apps/server/src/runner.ts';

test('the thank-you page is recorded within seconds, once, and a form page never is', {timeout: 60000}, async () => {
  const sent = [] as any[], studio = createServer((q, r) => { let b = ''; q.on('data', d => b += d).on('end', () => { if (q.url?.endsWith('/submitted')) sent.push({path: q.url, ...JSON.parse(b)}); r.setHeader('content-type', 'application/json'); r.end('{"none":true}'); }); }).listen(0);
  await new Promise(r => studio.once('listening', r));
  const dir = mkdtempSync(join(tmpdir(), 'quick-close-')), ext = runnerExtension(join(dir, 'ext'), (studio.address() as AddressInfo).port);
  const c = await chromium.launchPersistentContext(join(dir, 'p'), {channel: 'chromium', headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`]});
  try {
    const url = 'https://jobs.ashbyhq.com/acme/3f451587-5ce2-4e98-9d75-70b412f55157/application';
    await c.route('https://**/*', r => r.fulfill({contentType: 'text/html', body: '<form><label>Name<input></label><button type="button">Submit Application</button></form><p id="n"></p>'}));
    const ours = (w: {url(): string}) => w.url().endsWith('/background.js'), worker = c.serviceWorkers().find(ours) || await c.waitForEvent('serviceworker', ours), page = await c.newPage(); await page.goto(url);
    for (let i = 0; i < 50 && !await worker.evaluate(() => !!(globalThis as any).chrome?.storage?.local).catch(() => false); i++) await page.waitForTimeout(200);
    await worker.evaluate(async (u: string) => { const ch = (globalThis as any).chrome, t = (await ch.tabs.query({})).find((x: any) => x.url === u); await ch.storage.local.set({token: 't', [`watch-${t.id}`]: {jobId: 'j1', attempt: 'a1', at: Date.now()}}); }, url);
    await page.waitForTimeout(500); await page.evaluate(() => { document.getElementById('n')!.textContent = 'Saved'; }); await page.waitForTimeout(800);
    assert.equal(sent.length, 0, 'the form is still there');
    await page.evaluate(() => { document.body.innerHTML = '<h1>Thank you for applying!</h1>'; });
    for (let i = 0; i < 40 && !sent.length; i++) await page.waitForTimeout(100);
    await page.close(); await new Promise(r => setTimeout(r, 500));
    assert.equal(sent.length, 1); assert.deepEqual([sent[0].path, sent[0].evidence, sent[0].attempt], ['/api/v1/jobs/j1/submitted', 'confirmation_page', 'a1']); assert.match(sent[0].text, /Thank you/);
  } finally { await c.close(); studio.close(); rmSync(dir, {recursive: true, force: true}); }
});
