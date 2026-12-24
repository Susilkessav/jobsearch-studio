// The side panel by page (docs/archive/CALM-STUDIO.md phase 8): beside a job form, Fill and its helpers; beside a
// LinkedIn profile, outreach; beside a LinkedIn or X post search, Capture hiring posts. The testing tools are folded,
// and no resume fingerprint is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('The panel shows only what fits the page it is beside', async () => {
  const browser = await chromium.launch();
  try {
    const shown = async (url: string) => {
      const context = await browser.newContext(), panel = await context.newPage();
      await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
      await panel.route('http://127.0.0.1:4328/api/v1/**', r => { const path = new URL(r.request().url()).pathname;
        return r.fulfill({contentType: 'application/json', body: JSON.stringify(path.endsWith('/extension/match') ? {match: {id: 'j1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: 'e514e03697e55f9f'}, ready: []} : {})}); });
      await panel.addInitScript(`(() => { const store = {token: 't'}, none = {addListener() {}, removeListener() {}};
        window.chrome = {storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async () => ({}), set: async () => {}}},
          tabs: {query: async () => [{id: 1, url: ${JSON.stringify(url)}, title: 'x'}], onActivated: none, onUpdated: none}, permissions: {contains: async () => true, request: async () => true},
          runtime: {getManifest: () => ({version: 'x'}), onMessage: none},
          scripting: {executeScript: async () => [{result: null, frameId: 0}]}}; })();`);
      await panel.goto('http://panel.test/sidepanel.html'); await panel.waitForSelector('#job b, #job .muted', {state: 'attached'});
      await panel.waitForTimeout(300);
      const visible = await panel.evaluate(() => ['#fill', '#emailcode', '#receipt', '#captureposts', '#snapshot', '#sample'].filter(id => { const el = document.querySelector(id) as HTMLElement; return !!el && el.offsetParent !== null && !el.closest('details:not([open])'); }));
      const text = await panel.locator('#job').innerText(), jobVisible = await panel.locator('#job').isVisible();
      await context.close();
      return {visible, text, jobVisible};
    };
    const job = await shown('https://job-boards.greenhouse.io/acme/jobs/1');
    assert.deepEqual(job.visible, ['#fill', '#emailcode', '#receipt'], 'a job page: Fill and its helpers; testing tools folded');
    assert.ok(!/e514e03697e5/.test(job.text), 'no resume fingerprint'); assert.match(job.text, /Approved resume ✓/);
    const profile = await shown('https://www.linkedin.com/in/someone/');
    assert.deepEqual(profile.visible, [], 'a profile: nothing for forms or posts');
    assert.equal(profile.jobVisible, false, 'the application card is hidden too');
    assert.deepEqual((await shown('https://x.com/search?q=hiring%20data%20engineer&f=live')).visible, ['#captureposts']);
    assert.deepEqual((await shown('https://www.linkedin.com/search/results/content/?keywords=hiring')).visible, ['#captureposts']);
  } finally { await browser.close(); }
});
