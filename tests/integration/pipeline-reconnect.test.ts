import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {chromium} from 'playwright';

test('Pipeline clears a temporary load error after a live refresh succeeds', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent',
    build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      (window as any).EventSource = class {
        onmessage: any;
        constructor() { (window as any).studioRefresh = () => this.onmessage?.({data: JSON.stringify({kind: 'reconnect', at: Date.now()})}); }
      };
    });
    let available = false, loads = 0;
    await page.route('http://studio.test/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/v1/applications') {
        loads++;
        return route.fulfill(available ? {json: {applications: []}} : {status: 503, json: {error: 'Temporary outage'}});
      }
      if (path === '/api/v1/auto') return route.fulfill({json: {mode: 'trial', queue: []}});
      if (path === '/api/v1/sources') return route.fulfill({json: {sources: []}});
      if (path === '/api/v1/stats') return route.fulfill({json: {total: 0, inbox: 0}});
      if (path === '/api/v1/needs') return route.fulfill({json: {questions: [], applications: 0, accounts: []}});
      if (path.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const file = files.get(path === '/' ? '/index.html' : path);
      if (!file) return route.abort();
      return route.fulfill({body: file.code ?? file.source,
        contentType: path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html'});
    });
    await page.goto('http://studio.test/#applications');
    await page.getByRole('alert').filter({hasText: 'Temporary outage'}).waitFor();
    available = true;
    await page.evaluate(() => (window as any).studioRefresh());
    await page.getByLabel('Find an application').waitFor({timeout: 10000});
    assert.ok(loads >= 2);
    assert.equal(await page.getByRole('alert').filter({hasText: 'Temporary outage'}).count(), 0);
  } finally { await browser.close(); }
});
