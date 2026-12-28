// The early public version (apps/server/src/beta.ts): it never submits, and LinkedIn, Gmail, startups and job-site
// accounts are refused by the server and not shown. The other tests run with STUDIO_FULL=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {openMadeUp} from '../../ops/made-up.ts';
import {allControls, LEFT_OUT, lost, readControls} from '../../ops/pages.ts';
import {autoMode} from '../../apps/server/src/auto.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

test('The early version leaves out what it says it does', {timeout: 120000}, async t => {
  const full = process.env.STUDIO_FULL; delete process.env.STUDIO_FULL;
  const studio = await openMadeUp({scale: 0.01}), {app, store, db} = studio;
  const ask = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({method, url: `/api/v1${url}`, ...(payload ? {payload} : {}), headers: {'x-studio-token': extensionToken()}});
  try {
    await t.test('Auto-apply can be Off or Trial, never On', async () => {
      assert.equal((await ask('PUT', '/auto/settings', {mode: 'on'})).statusCode, 403);
      assert.equal((await ask('PUT', '/auto/settings', {standing: true})).statusCode, 403);
      db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('auto_mode','\"on\"') ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run();
      assert.equal(autoMode(store), 'trial', 'an On saved by another version is only Trial');
      assert.equal((await ask('PUT', '/auto/settings', {mode: 'off'})).statusCode, 200);
      assert.equal(autoMode(store), 'off');
    });
    await t.test('the server refuses the rest', async () => {
      for (const [m, u] of [['GET', '/startups'], ['POST', '/startups/capture'], ['GET', '/posts'], ['POST', '/posts/capture'], ['POST', '/apify/run'], ['POST', '/bluesky/run'],
        ['POST', '/outreach/linkedin-draft'], ['POST', '/outreach/linkedin-sent'], ['POST', '/extension/linkedin-applied'], ['PUT', '/sending'], ['PUT', '/send-rule'], ['POST', '/messages/x/approve-send'],
        ['POST', '/messages%2fx/approve-send'], ['POST', '/contacts/x/find-email'], ['POST', '/mail-receipts/scan'], ['POST', '/extension/account/login'], ['POST', '/extension/account/code'], ['PUT', '/lanes'], ['POST', '/auto/trust/x']] as const)
        assert.equal((await ask(m, u, m === 'GET' ? undefined : {})).statusCode, 404, `${m} ${u}`);
      assert.deepEqual((await ask('GET', '/extension/account?host=a.example.com&url=https://a.example.com/')).json(), {off: true, configured: false, account: false, gmail: false}, 'the side panel says to sign in yourself');
    });
    await t.test('the dashboard shows none of it, and no page breaks', async () => {
      const page = await studio.page();
      for (const [at, gone] of [['today', /Startups:/], ['inbox', /Hiring posts/], ['people', /Startups|Review email schedule/], ['rules', /Submit without asking|Job-site accounts|Sites that may submit/], ['sources', /Collected each day|Hacker News/], ['settings', /Gmail/], ['answers', /Outreach/], ['startups', /Outbox/], ['insights', /$^/]] as const) {
        await page.goto(`${studio.base}/#${at}`); await page.locator('main h1, main h2').first().waitFor(); await page.waitForTimeout(400);
        assert.doesNotMatch(await page.locator('main').innerText(), gone, at);
      }
      await page.goto(`${studio.base}/#rules`); const mode = page.getByRole('group', {name: 'Auto-apply', exact: true}); await mode.waitFor();
      assert.deepEqual(await mode.getByRole('button').allInnerTexts(), ['Off (stop)', 'Trial']);
      assert.deepEqual(studio.errors, [], 'a page threw');
    });
  } finally { await studio.close(); if (full !== undefined) process.env.STUDIO_FULL = full; }
});

// The other page tests run with every part on, which nobody using this version has. So every page is opened again here as people get it.
test('Every page as people get it: none leads to, names or asks for a part that is left out', {timeout: 240000}, async () => {
  const full = process.env.STUDIO_FULL; delete process.env.STUDIO_FULL;
  const studio = await openMadeUp(), wrong: string[] = [];
  try {
    const now = await allControls(studio, async (page, name) => {
      const {text, links} = await page.evaluate(() => ({text: document.body.innerText, links: [...document.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href')!.slice(1))}));
      for (const l of links) if (LEFT_OUT.test(l)) wrong.push(`#${name} links to #${l}`);
      for (const m of text.match(/.*(Startups|Hiring posts|Studio draft|Submit without asking|Lane C|6 PM|Gmail|doesn't do that yet).*/g) || []) wrong.push(`#${name} says "${m.slice(0, 120)}"`);
    });
    assert.deepEqual(wrong, []);
    assert.deepEqual(studio.errors, [], 'a page threw');
    assert.ok(Object.keys(readControls()).length > 40, 'the list of controls is there');
    assert.deepEqual(lost(readControls(), now), [], 'gone from the page. On purpose? npm run pages -- --accept');
    // Settings → System says what this person said, never someone else's fixed list.
    const page = await studio.page(); await page.goto(`${studio.base}/#settings`);
    const card = await page.locator('.side-card', {hasText: 'What Studio looks for'}).innerText();
    assert.match(card, /US, India/); assert.match(card, /2 years/); assert.match(card, /You need it/); assert.doesNotMatch(card, /United States|first release/);
  } finally { await studio.close(); if (full !== undefined) process.env.STUDIO_FULL = full; }
});

test('The extension has no way onto LinkedIn', () => {
  const m = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
  assert.equal(m.version_name, 'early preview', 'what the side panel and background read');
  assert.doesNotMatch(JSON.stringify([m.host_permissions, m.content_scripts, m.commands ?? null]), /linkedin/i);
});
