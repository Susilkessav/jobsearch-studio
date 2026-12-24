// Ashby's EEO questions (one employer): a fieldset titled by a <label>, not a <legend>, whose title is tied to the first
// radio too. Its long choices ("I identify as one or more of the classifications of protected veteran listed above")
// fell to the plain-list rule and each became a question of its own, and the first choice read "Veteran Status".
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const radio = (id: string, text: string) => `<div class="_option"><span class="_container"><span class="_circle"></span><input type="radio" id="${id}" name="x__systemfield_eeoc_veteran_status" value="${id}"></span><label for="${id}">${text}</label></div>`;
const html = `<!doctype html><html><body><form class="ashby-application-form-container"><div><label for="name">Name</label><input id="name" type="text"></div><div><fieldset class="_container _fieldEntry">
  <label for="v1" class="_heading">Veteran Status</label>${radio('v1', 'I identify as one or more of the classifications of protected veteran listed above')}${radio('v2', 'I am not a protected veteran')}${radio('v3', 'I decline to self-identify for protected veteran status')}
</fieldset></div></form></body></html>`;

test('Ashby EEO fieldset titled by a label: one question with every choice named by its own label', async () => {
  const filler = readFileSync('extension/filler.js', 'utf8'), url = 'https://jobs.ashbyhq.com/baseten/x/application';
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({bypassCSP: true}), page = await ctx.newPage();
    await ctx.route('**/*', r => r.request().url() === url ? r.fulfill({contentType: 'text/html', body: html}) : r.abort());
    await page.goto(url); await page.addScriptTag({content: filler});
    const scan: any = await page.evaluate(() => (window as any).studioScan());
    const vet = scan.fields.filter((f: any) => /veteran/i.test(f.label + (f.options || []).join(' ')));
    assert.equal(vet.length, 1, JSON.stringify(scan));
    assert.equal(vet[0].label, 'Veteran Status');
    assert.deepEqual(vet[0].options, ['I identify as one or more of the classifications of protected veteran listed above', 'I am not a protected veteran', 'I decline to self-identify for protected veteran status']);
  } finally { await browser.close(); }
});
