// Ashby's drawn radios: since Ashby's Dec 2026 stylesheet the real radio input sits at opacity 0 under a drawn
// circle, and Fill read it as hidden, so one employer's work-authorization and sponsorship questions were never seen ("5 filled
// · 0 open"). They are read through the control's small box or its label; a trap radio in a big box stays unseen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('Fill reads radio questions whose inputs Ashby draws over, and not a hidden trap', async () => {
  const html = readFileSync('tests/fixtures/ashby-drawn-radios.html', 'utf8'), filler = readFileSync('extension/filler.js', 'utf8');
  const url = 'https://jobs.ashbyhq.com/Etched/8e280db7-f954-4467-b3ea-b9b4386d6632/application';
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({bypassCSP: true}), page = await ctx.newPage();
    await ctx.route('**/*', r => r.request().url() === url ? r.fulfill({contentType: 'text/html; charset=utf-8', body: html}) : r.abort());
    await page.goto(url); await page.addScriptTag({content: filler});
    const scan: any = await page.evaluate(() => (window as any).studioScan());
    const labels = scan.fields.map((f: any) => f.label);
    assert.ok(labels.includes('Are you legally authorized to work in the United States?'), labels.join(' | '));
    assert.ok(labels.includes('Will you now or in the future require employer sponsorship for employment visa status (e.g., H-1B)?'), labels.join(' | '));
    const auth = scan.fields.find((f: any) => f.label.startsWith('Are you legally authorized'));
    assert.equal(auth.options.length, 2, 'both choices read');
    assert.ok(!scan.fields.some((f: any) => /trap/.test(f.id || '')), 'a trap radio in a large box is not read');
  } finally { await browser.close(); }
});
