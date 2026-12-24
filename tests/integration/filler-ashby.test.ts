// Ashby (saved real one employer application page, HAR replay; anything not recorded, including any submission, is aborted).
// Synthetic test data only. Fills text fields, the resume, Yes/No buttons as one question, and the Location type-ahead;
// a sensitive Yes/No without an answer and the Submit button stay yours.
import test from 'node:test';
import assert from 'node:assert/strict';
import {recorded} from './recorded.ts';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {samePosting} from '../../apps/server/src/posting-match.ts';

const URL = 'https://jobs.ashbyhq.com/reducto/66e1299c-aaa9-4bee-b326-26afbd8b86ea/application';
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const answers = Object.fromEntries(Object.entries({
  'Name': 'Test Person', 'Email': 'test.person@example.com', 'Phone Number': '6175550100', 'Location': 'Boston, MA',
  'LinkedIn': 'https://linkedin.com/in/test-person', 'Do you have a college degree?': 'Yes', 'Have you worked at a startup?': 'No',
}).map(([q, a]) => [norm(q), a]));
const resume = {name: 'Test_Person_Resume.pdf', base64: Buffer.from('%PDF-1.4\n% synthetic test file\n').toString('base64')};

test('filler on a saved Ashby form: text, resume, Yes/No and Location; unanswered questions stay yours', recorded('tests/fixtures/ashby-reducto.har'), async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({bypassCSP: true}); // the extension injects past CSP; addScriptTag can't
    await context.routeFromHAR('tests/fixtures/ashby-reducto.har', {notFound: 'abort'});
    const page = await context.newPage();
    const posts: string[] = []; page.on('request', q => { if (q.method() === 'POST' && /submit/i.test(q.url() + (q.postData() || '').slice(0, 300))) posts.push(q.url()); });
    await page.goto(URL); await page.waitForSelector('.ashby-application-form-container #_systemfield_name');
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const scan: any = await page.evaluate(() => (window as any).studioScan());
    const yn = scan.fields.find((f: any) => f.label === 'Do you have a college degree?');
    assert.deepEqual([yn?.type, yn?.options, yn?.required], ['select', ['Yes', 'No'], true], 'Yes/No is one question');
    assert.ok(scan.fields.find((f: any) => f.label === 'Name')?.required, 'Ashby marks required on the title label');

    const r: any = await page.evaluate(([answers, resume]) => (window as any).studioFill({answers, resume, settleMs: 800}), [answers, resume]);
    const by = (label: string) => r.fields.find((f: any) => f.label.startsWith(label));
    assert.equal(await page.inputValue('#_systemfield_name'), 'Test Person');
    assert.equal(by('Email').status, 'filled');
    assert.equal(by('Do you have a college degree?').status, 'filled');
    assert.equal(await page.locator('.ashby-application-form-field-entry', {hasText: 'college degree'}).locator('button[data-option="yes"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.ashby-application-form-field-entry', {hasText: 'worked at a startup'}).locator('button[data-option="no"]').getAttribute('aria-pressed'), 'true');
    assert.equal(by('Location').status, 'filled'); assert.match(by('Location').value, /^Boston, Massachusetts/);
    const sponsor = by('Will you now or in the future require');
    assert.equal(sponsor.status, 'needs_you', 'no answer given: left for you');
    assert.equal(await page.locator('.ashby-application-form-field-entry', {hasText: 'sponsor'}).locator('button[aria-pressed="true"]').count(), 0);
    assert.equal(by('Resume').status, 'filled');
    // live on Tenex: Ashby has no upload box Studio recognised, so the check before Submit said "Fill did not see the
    // page accept the resume" on a complete Fill. The container showing the file's name now counts.
    const check: any = await page.evaluate(() => (window as any).studioSubmissionCheck());
    assert.deepEqual([check.uploadWhy, check.uploadsVerified], ['', true]);
    // live on Clera: with the resume attached, its bin was taken for Submit (Ashby gives its buttons no type);
    // the real Submit sits beside the form, not in it. The click is stopped before the page sees it, so nothing is sent.
    await page.evaluate(() => { (window as any).hits = []; document.addEventListener('click', e => { e.preventDefault(); e.stopImmediatePropagation(); (window as any).hits.push((e.target as HTMLElement).closest('button')?.innerText.trim()); }, true); });
    assert.deepEqual(await page.evaluate(() => (window as any).studioSubmit({grant: 'G'})), {ok: true, pressed: true});
    assert.deepEqual(await page.evaluate(() => (window as any).hits), ['Submit Application']);
    // A required question beside the form (Ashby's survey goes there) was never read: Submit is left for you.
    await page.evaluate(() => document.querySelector('.ashby-application-form-container')!.insertAdjacentHTML('afterend', '<div class="ashby-survey-form-container"><label class="_required_1">Survey question</label><input></div>'));
    assert.match((await page.evaluate(() => (window as any).studioSubmit({grant: 'G'}))).error, /required question is outside the form/);
    assert.deepEqual(await page.evaluate(() => (window as any).hits), ['Submit Application'], 'not pressed again');
    assert.deepEqual(posts, [], 'nothing is submitted');
  } finally { await browser.close(); }
});

test('an Ashby application page is the same posting as the job page', () => {
  assert.ok(samePosting('https://jobs.ashbyhq.com/reducto/66e1299c-aaa9-4bee-b326-26afbd8b86ea', URL));
  assert.ok(!samePosting('https://jobs.ashbyhq.com/reducto/aac35219-c38c-4490-8050-cee52e7dcf6b', URL));
});
