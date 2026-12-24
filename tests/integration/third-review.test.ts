// Third safety review: a bare "Georgia" may be the country, "When are you available for work?" may mean hours,
// and another posting's id after a form's own address is a conflict. Made-up data.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {plainWording} from '../../apps/server/src/wordings.ts';
import {atsFormPage} from '../../apps/server/src/posting-match.ts';

test('a bare "Georgia" never shares a US approval; Atlanta and other states still do', () => {
  useAuthorization('Yes', 'Yes');
  for (const q of ['Can you legally work in Georgia?', 'Are you willing to relocate to Georgia?', 'Are you authorized to work in Georgia?'])
    assert.equal(plainWording(q), null, q);
  assert.equal(plainWording('Are you willing to relocate to Atlanta?'), 'relocate');
  assert.equal(plainWording('Are you willing to relocate to Texas?'), 'relocate');
});

test('"When are you available for work?" may ask about hours, so it never reuses a start date', () => {
  assert.equal(plainWording('When are you available for work?'), null);
  assert.equal(plainWording('What is your earliest start date?'), 'start:date');
});

test("a form's own page with another posting's id after its address is not one posting's form", () => {
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
  assert.equal(atsFormPage(`https://jobs.ashbyhq.com/acme/${A}/application`), true);
  assert.equal(atsFormPage(`https://jobs.lever.co/acme/${A}/apply`), true);
  assert.equal(atsFormPage(`https://jobs.lever.co/acme/${A}/apply?lever-source=LinkedIn`), true, 'an ordinary source tag');
  for (const bad of [`https://jobs.ashbyhq.com/acme/${A}/application#/${B}`, `https://jobs.lever.co/acme/${A}/apply?lever-via=${B}`,
    `https://jobs.lever.co/acme/${A}/apply#${B}`, 'https://job-boards.greenhouse.io/acme/jobs/1234567?ref=7654321'])
    assert.equal(atsFormPage(bad), false, bad);
});

// Review 5: the run reason is the extension's text. What the server keeps never holds an email address or a long
// number (a code, a phone), whatever the extension sends.
test('a run reason is kept without email addresses or long numbers', async () => {
  const {autoFixture, gh} = await import('./auto-fixture.ts'), f = await autoFixture();
  try {
    const id = await f.add('Acme', gh('acme')); await f.act(id, 'schedule'); const run = await f.next();
    const r = await f.report(run, 'left_for_you', {code: 'other', submit: 'no', reason: 'Stopped: alex@example.com typed code 482913, phone 6175550142'});
    assert.equal(r.status ?? 200, 200, JSON.stringify(r));
    const kept = JSON.stringify([f.db.prepare('SELECT reason FROM auto_runs').all(), f.db.prepare('SELECT reason FROM auto_apply').all(),
      f.db.prepare("SELECT details_json FROM job_events WHERE kind='auto_apply'").all()]);
    for (const secret of ['alex@example.com', '482913', '6175550142']) assert.ok(!kept.includes(secret), `kept ${secret}: ${kept}`);
    assert.match(kept, /Stopped/, 'the rest of the reason is kept');
  } finally { await f.close(); }
});

// Review 6: the hidden fields Studio clears are every one that belongs to the form, even one placed outside it, and a
// token that renews itself doesn't count as a change (so normal forms still submit). A posting id still does.
test('the form check sees hidden fields outside the form, and ignores tokens that renew themselves', async () => {
  const {chromium} = await import('playwright'), {readFileSync} = await import('node:fs');
  const b = await chromium.launch(), page = await b.newPage();
  try {
    await page.setContent(`<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
      <label for="email">Email</label><input id="email"><input type="file" id="resume"><input type="hidden" name="csrf_token" value="t1"><input type="hidden" name="timestamp" value="1">
      <button type="submit">Submit application</button></form><input type="hidden" id="pid" name="jobPostingId" form="application-form" value="111">`);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const sends = () => page.evaluate(() => (globalThis as any).studioSubmissionCheck().sends as string);
    const first = await sends();
    await page.evaluate(() => { (document.querySelector('[name=csrf_token]') as HTMLInputElement).value = 't2'; (document.querySelector('[name=timestamp]') as HTMLInputElement).value = '2'; });
    assert.equal(await sends(), first, 'a renewed token or timestamp is not a change');
    await page.evaluate(() => { (document.getElementById('pid') as HTMLInputElement).value = '222'; });
    assert.notEqual(await sends(), first, 'another posting id, even outside the form, is a change');
  } finally { await b.close(); }
});
