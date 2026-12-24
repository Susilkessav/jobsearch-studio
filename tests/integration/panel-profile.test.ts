import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {profile} from '../../apps/server/src/answers.ts';

test('contact copy endpoint requires pairing and returns only basic profile values', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'panel-profile-'));
  const db = database(join(dir, 'test.sqlite')), app = await createApp(new Store(db));
  const headers = {host: '127.0.0.1:4328', origin: 'chrome-extension://test'};
  try {
    const url = '/api/v1/extension/contact';
    assert.equal((await app.inject({url, headers})).statusCode, 403);
    const response = await app.inject({url, headers: {...headers, 'x-studio-token': extensionToken()}});
    assert.equal(response.statusCode, 200);
    const {fields} = response.json(), p = profile();
    assert.deepEqual(fields.map((f: any) => f.label), ['Name', 'First name', 'Last name', 'Email', 'Phone',
      'Address', 'Street address', 'Apartment / unit', 'City', 'State', 'State code', 'ZIP / postal code',
      'Country', 'GitHub', 'Portfolio', 'LinkedIn']);
    const value = (label: string) => fields.find((f: any) => f.label === label).value;
    assert.equal(value('Name'), p.name.full);
    assert.equal(value('Email'), p.contact.email);
    assert.equal(value('Phone'), p.contact.phone);
    assert.equal(value('Portfolio'), p.links.website || '');
    assert.equal(value('Address'), [p.location.street, p.location.street2, p.location.city,
      p.location.state || p.location.stateCode, p.location.postalCode, p.location.country].filter(Boolean).join(', '));
    assert.ok(fields.every((f: any) => Object.keys(f).join(',') === 'label,value'));
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Profile is available on any page, copies exact values and all details, and handles missing data and offline Studio', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport: {width: 340, height: 800}});
    const fields = [
      {label: 'Name', value: 'Alex <Example>'}, {label: 'Email', value: 'alex@example.test'},
      {label: 'Phone', value: '+1 555 010 0200'}, {label: 'Address', value: '1 Main St, Boston, MA, 02115'},
      {label: 'GitHub', value: 'https://github.com/alex'}, {label: 'Portfolio', value: ''},
      {label: 'LinkedIn', value: 'https://www.linkedin.com/in/alex/'},
    ];
    let offline = false, pageReads = 0;
    await page.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html',
      body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await page.route('http://127.0.0.1:4328/api/v1/**', r => {
      const path = new URL(r.request().url()).pathname;
      if (path.endsWith('/extension/contact')) return offline ? r.abort() : r.fulfill({json: {fields}});
      return r.fulfill({json: path.endsWith('/extension/match') ? {match: null, ready: []} : {}});
    });
    await page.addInitScript(`(() => {
      const none = {addListener() {}, removeListener() {}};
      window.chrome = {
        storage: {local: {get: async () => ({token: 'test'}), set: async () => {}}, session: {get: async () => ({}), set: async () => {}}},
        tabs: {query: async () => [{id: 1, url: 'https://example.test/', title: 'Example'}], onActivated: none, onUpdated: none},
        permissions: {contains: async () => true}, runtime: {getManifest: () => ({version: 'test'}), onMessage: none},
        scripting: {executeScript: async () => { window.pageReads++; return [{result: null}]; }},
      };
      window.pageReads = 0;
      Object.defineProperty(navigator, 'clipboard', {value: {writeText: async (value) => { window.copied = value; }}});
    })();`);
    await page.goto('http://panel.test/sidepanel.html');
    await page.locator('#job .muted').first().waitFor();
    pageReads = await page.evaluate(() => (window as any).pageReads);
    await page.getByRole('button', {name: 'Profile', exact: true}).click();
    await page.getByRole('button', {name: 'Copy Email', exact: true}).waitFor();
    assert.equal(await page.locator('#tools').isVisible(), false);
    assert.equal(await page.locator('#profilefields').innerText().then(t => t.includes('Alex <Example>')), true);
    for (const f of fields.filter(f => f.value)) {
      await page.getByRole('button', {name: `Copy ${f.label}`, exact: true}).click();
      await page.waitForFunction(value => (window as any).copied === value, f.value);
      assert.equal(await page.locator('#profilemsg').innerText(), `${f.label} copied.`);
      assert.equal(await page.getByRole('button', {name: `Copy ${f.label}`, exact: true}).innerText(), 'Copied ✓');
    }
    assert.equal(await page.getByRole('button', {name: 'Copy Portfolio', exact: true}).isDisabled(), true);
    await page.getByRole('button', {name: 'Copy all', exact: true}).click();
    await page.waitForFunction(() => document.getElementById('profilemsg')?.textContent === 'Profile copied.');
    assert.equal(await page.locator('#copyprofile').innerText(), 'Copied ✓');
    await page.waitForFunction(() => document.getElementById('copyprofile')?.textContent === 'Copy all');
    assert.equal(await page.getByRole('button', {name: 'Copy Email', exact: true}).innerText(), 'Copy');
    assert.equal(await page.evaluate(() => (window as any).copied), fields.filter(f => f.value).map(f => `${f.label}: ${f.value}`).join('\n'));
    assert.equal(await page.evaluate(() => (window as any).pageReads), pageReads, 'copying never reads or fills the website');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'fits a narrow side panel');
    await page.evaluate(() => {
      (navigator.clipboard as any).writeText = async () => { throw new Error('blocked'); };
      document.execCommand = () => false;
    });
    await page.getByRole('button', {name: 'Copy Email', exact: true}).click();
    await page.waitForFunction(() => document.getElementById('profilemsg')?.textContent?.startsWith('Copy failed:'));
    assert.equal(await page.getByRole('button', {name: 'Copy Email', exact: true}).innerText(), 'Copy failed');
    offline = true;
    await page.getByRole('button', {name: 'Refresh profile', exact: true}).click();
    await page.waitForFunction(() => document.getElementById('profilemsg')?.textContent?.includes('Could not load'));
    assert.equal(await page.locator('#copyprofile').isDisabled(), true);
    assert.equal(await page.locator('#profilefields').innerText(), '');
    offline = false;
    await page.getByRole('button', {name: 'Refresh profile', exact: true}).click();
    await page.getByRole('button', {name: 'Copy Email', exact: true}).waitFor();
    await page.getByRole('button', {name: 'Page tools', exact: true}).click();
    assert.equal(await page.locator('#tools').isVisible(), true);
    assert.equal(await page.locator('#profile').isVisible(), false);
  } finally { await browser.close(); }
});
