import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('the form fallback searches ready jobs and confirms selection without starting Fill', async () => {
  const browser = await chromium.launch();
  try {
    const panel = await browser.newPage({viewport: {width: 390, height: 800}});
    const requests: string[] = [];
    await panel.route('http://panel.test/**', r => r.fulfill({
      contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html',
      body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8'),
    }));
    await panel.route('http://127.0.0.1:4328/api/v1/**', r => {
      const path = new URL(r.request().url()).pathname; requests.push(path);
      const ready = Array.from({length: 80}, (_, i) => ({id: `j${i}`, company: 'Baseten',
        title: `Software Engineer – Inference Platform ${i}`, location: i === 79 ? 'New York' : 'San Francisco',
        url: `https://jobs.example.com/${i}`, artifactSha: 'approved-resume'}));
      return r.fulfill({json: path.endsWith('/extension/match') ? {match: null, ready} : {}});
    });
    await panel.addInitScript(`(() => {
      const none = {addListener() {}, removeListener() {}};
      window.chrome = {
        storage: {local: {get: async () => ({token: 'test'}), set: async () => {}}, session: {get: async () => ({}), set: async () => {}}},
        tabs: {query: async () => [{id: 1, url: 'https://careers.example.com/search', title: 'Careers'}], onActivated: none, onUpdated: none},
        permissions: {contains: async () => true, request: async () => true},
        runtime: {getManifest: () => ({version: '0.17.85'}), onMessage: none},
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.getByRole('button', {name: 'Choose a job…', exact: true}).click();
    const fill = panel.getByRole('button', {name: 'Fill this form', exact: true});
    assert.equal(await fill.isDisabled(), true);
    await panel.getByRole('textbox', {name: 'Search jobs'}).fill('Baseten New York');
    await panel.getByRole('button', {name: /Inference Platform 79/}).click();
    assert.equal(await fill.isDisabled(), true, 'highlighting a result does not select it for Fill');
    await panel.getByRole('button', {name: 'Use this job'}).click();
    assert.equal(await fill.isEnabled(), true);
    assert.match(await panel.locator('#pick').innerText(), /Inference Platform 79[\s\S]*New York[\s\S]*Approved resume/);
    await panel.locator('#pick > button').click();
    await panel.getByRole('textbox', {name: 'Search jobs'}).fill('no such company');
    await panel.getByText('0 jobs — try All jobs or another search').waitFor();
    await panel.getByRole('textbox', {name: 'Search jobs'}).press('Escape');
    assert.match(await panel.locator('#pick').innerText(), /Inference Platform 79/);
    assert.equal(await panel.locator('select#pick').count(), 0);
    assert.ok(requests.every(path => /\/(extension\/match|events|outreach\/for|startups\/for-page)$/.test(path)),
      `choosing a job must not call Fill or submit APIs: ${requests.join(', ')}`);
  } finally { await browser.close(); }
});
