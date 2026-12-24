// Lever filling: Lever marks required fields with "✱" (not "*"), and its checkbox questions have no fieldset:
// the title is the .application-label of the .application-question block. Hive's form showed "Full name ✱"
// open and "How did you hear about us?" as eight separate required checkboxes. The stand-in uses Lever's markup names.
import test from 'node:test';
import assert from 'node:assert/strict';
import {recorded} from './recorded.ts';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {slotOf} from '../../apps/server/src/answers.ts';
import {samePosting} from '../../apps/server/src/posting-match.ts';

const PAGE = `<!doctype html><meta charset="utf-8"><form id="application-form" action="/hive/1/apply" method="POST">
<ul><li class="application-question"><label><div class="application-label">Full name<span class="required">✱</span></div>
  <div class="application-field"><input type="text" name="name" required></div></label></li>
<li class="application-question"><label><div class="application-label">Email<span class="required">✱</span></div><div class="application-field"><input type="email" name="email" required></div></label></li>
<li class="application-question"><label><div class="application-label">Phone</div><div class="application-field"><input type="text" name="phone"></div></label></li>
<li class="application-question"><label><div class="application-label">Resume/CV<span class="required">✱</span></div><input type="file" name="resume"></label></li>
<li class="application-question custom-question"><div class="application-label"><div class="text">How did you hear about us?<span class="required">✱</span></div></div>
  <div class="application-field"><ul data-qa="checkboxes">${['Friend', 'Recruiter/current employee', 'LinkedIn', 'Other'].map(o => `<li><label><input type="checkbox" name="cards[abc][field0]" value="${o}"><span class="application-answer-alternative">${o}</span></label></li>`).join('')}</ul></div></li>
</ul></form>`;

test('Lever: ✱ is a required marker, a checkbox question is one question, "Full name" is your name', async () => {
  assert.equal(slotOf('Full name', 'name')?.slot, 'full_name', 'Lever names the field "name"');
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); const url = 'https://jobs.lever.co/hive/1/apply';
    await p.route(url, r => r.fulfill({contentType: 'text/html; charset=utf-8', body: PAGE})); await p.goto(url);
    await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const scan = await p.evaluate(() => (window as any).studioScan());
    const f = (label: string) => scan.fields.find((x: any) => x.label === label);
    assert.equal(f('Full name')?.required, true, 'the label is "Full name", not "Full name ✱"');
    const heard = scan.fields.filter((x: any) => /hear about us/i.test(x.label));
    assert.equal(heard.length, 1, 'one question, not one per checkbox');
    assert.deepEqual([heard[0].type, heard[0].required, heard[0].options], ['multiselect', true, ['Friend', 'Recruiter/current employee', 'LinkedIn', 'Other']]);
    assert.ok(!scan.fields.some((x: any) => x.label === 'Friend'));
  } finally { await browser.close(); }
});

// Saved real Hive application page (HAR replay; its captcha and bot-check scripts removed, anything not recorded
// is aborted). Synthetic test data only. Lever hides the resume input behind "Attach resume/CV" and shows the filename in
// capitals; its Location searches on keydown, picks on mousedown, and empties itself on blur unless a suggestion was chosen.
const HIVE = 'https://jobs.lever.co/hive/048a7a1a-b9c2-4d81-8b09-bb3a799588a6/apply';
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const answers = Object.fromEntries(Object.entries({
  'Full name': 'Test Person', 'Email': 'test.person@example.com', 'Phone': '6175550100', 'Current location': 'Boston, MA',
  'LinkedIn URL': 'https://linkedin.com/in/test-person', 'GitHub URL': 'https://github.com/test-person', 'What is/was your GPA?': '3.8',
}).map(([q, a]) => [norm(q), a]));
const resume = {name: 'Test_Person_Resume.pdf', base64: Buffer.from('%PDF-1.4\n% synthetic test file\n').toString('base64')};

test('filler on a saved Lever form: resume, text, Location suggestion; sponsorship and checkboxes stay yours', recorded('tests/fixtures/lever-hive.har'), async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({bypassCSP: true});
    await context.routeFromHAR('tests/fixtures/lever-hive.har', {notFound: 'abort'});
    // Lever's location search, as the real endpoint answered "Boston", trimmed to two places.
    await context.route(u => u.pathname === '/searchLocations', r => r.fulfill({contentType: 'application/json',
      body: JSON.stringify([{name: 'Boston, Lincolnshire, England, GBR', id: 'e2fa'}, {name: 'Boston, MA, USA', id: '2a14'}])}));
    const page = await context.newPage();
    const posts: string[] = []; page.on('request', q => { if (q.method() !== 'GET') posts.push(new URL(q.url()).pathname); });
    await page.goto(HIVE); await page.waitForSelector('#application-form');
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(([answers, resume]) => (window as any).studioFill({answers, resume, settleMs: 800}), [answers, resume]);
    const by = (label: string) => r.fields.find((f: any) => f.label.startsWith(label));
    assert.equal(by('Resume')?.status, 'filled', 'the page shows the attached file');
    assert.equal((await page.locator('.application-question.resume .filename').innerText()).toLowerCase(), 'test_person_resume.pdf');
    assert.equal(await page.inputValue('input[name="name"]'), 'Test Person');
    assert.equal(by('Email').status, 'filled'); assert.equal(by('Phone').status, 'filled');
    assert.equal(by('Current location').status, 'filled');
    assert.equal(await page.inputValue('#location-input'), 'Boston, MA, USA', 'the US Boston, not the first suggestion');
    assert.equal(JSON.parse(await page.inputValue('#selected-location')).id, '2a14', "Lever's own choice is recorded");
    assert.equal(by('What is/was your GPA?').status, 'filled');
    const sponsor = by('Will you now or in the future require sponsorship');
    assert.equal(sponsor.status, 'needs_you', 'sensitive, no answer given: left for you');
    assert.equal(await page.inputValue('textarea[name$="[field1]"] >> nth=0'), '');
    assert.equal(by('How did you hear about us?').status, 'needs_you', "the card's heading is the question, not 'Please check all that apply'");
    assert.equal(await page.locator('ul[data-qa="checkboxes"] input:checked').count(), 0);
    assert.deepEqual(posts.filter(p => p !== '/parseResume'), [], 'nothing is submitted (only Lever reading the resume, aborted here)');
  } finally { await browser.close(); }
});

test('a Lever application page is the same posting as the job page', () => {
  assert.ok(samePosting('https://jobs.lever.co/hive/048a7a1a-b9c2-4d81-8b09-bb3a799588a6', HIVE));
  assert.ok(!samePosting('https://jobs.lever.co/hive/3a98cf1f-5f78-43a7-b160-da01d1127b0d', HIVE));
});
