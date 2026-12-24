// Ashby's Education History (_systemfield_education_history): required on 26 open forms, read as a plain box with
// no rule, so it sat under Needs you on every one. Saved Plaid application page (HAR replay; anything not recorded,
// a submission included, is aborted). Ashby saves each change through ApiSetFormValue and searches schools through
// ApiSearchSchoolByCanonicalName: both are answered here from the recorded responses, nothing reaches Ashby.
import test from 'node:test';
import assert from 'node:assert/strict';
import {recorded as onlyWith} from './recorded.ts';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {ashbyFields, needs} from '../../apps/server/src/forms.ts';
import {resolve} from '../../apps/server/src/answers.ts';
import {enroll} from '../../apps/server/src/auto.ts';
import {buildProfile} from '../../apps/server/src/profile.ts';

const HAR = 'tests/fixtures/ashby-plaid-education.har';
const URL = 'https://jobs.ashbyhq.com/plaid/8d8378cf-edf2-4c86-afcc-49df91ece2e4/application';
const har = (existsSync(HAR) ? JSON.parse(readFileSync(HAR, 'utf8')).log.entries : []) as any[];
const recorded = (op: string) => har.filter(e => e.request.url.endsWith(`op=${op}`));
const posting = har.length && JSON.parse(recorded('ApiJobPosting')[0].response.content.text).data.jobPosting;

test('Fill enters both degrees into Ashby\'s Education History, and a second Fill adds nothing', onlyWith(HAR), async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ashby-edu-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const profile = buildProfile(store), [latest, previous] = profile.education;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({bypassCSP: true});
    await context.routeFromHAR(HAR, {notFound: 'abort'});
    const saved: any[] = [];
    // Ashby echoes the value it saved; the page redraws from that echo.
    await context.route(/op=ApiSetFormValue/, r => { const v = JSON.parse(r.request().postData()!).variables; saved.push(v);
      const d = JSON.parse(recorded('ApiSetFormValue')[0].response.content.text);
      for (const s of d.data.setFormValue.sections) for (const f of s.fieldEntries) if (f.field.path === v.path) f.fieldValue = {value: v.value, __typename: 'JSONBox'};
      return r.fulfill({contentType: 'application/json', body: JSON.stringify(d)}); });
    await context.route(/op=ApiSearchSchoolByCanonicalName/, r => { const name = JSON.parse(r.request().postData()!).variables.name.toLowerCase();
      const hit = recorded('ApiSearchSchoolByCanonicalName').find(e => { const n = JSON.parse(e.request.postData.text).variables.name.toLowerCase(); return n && name.startsWith(n); });
      return r.fulfill({contentType: 'application/json', body: hit ? hit.response.content.text : '{"data":{"result":[]}}'}); });
    const page = await context.newPage();
    const posts: string[] = []; page.on('request', q => { if (q.method() === 'POST' && /submit/i.test(q.url() + (q.postData() || '').slice(0, 300))) posts.push(q.url()); });
    await page.goto(URL); await page.waitForSelector('[data-field-path="_systemfield_education_history"] input[role="combobox"]');
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});

    const scan: any = await page.evaluate(() => (window as any).studioScan());
    assert.ok(scan.ok && !scan.fields.some((f: any) => /^(School|Degree|Field of Study|Still Student)/.test(f.label)), 'the entry boxes are not questions of their own');

    const fill = () => page.evaluate(profile => (window as any).studioFillProfile({profile}), profile as any);
    const r: any = await fill();
    assert.deepEqual(r.sections[0].entries.map((e: any) => [e.label, e.status]), [[`${latest.institution} (Master's)`, 'filled'], [`${previous.institution} (Bachelor's)`, 'filled']], JSON.stringify(r));
    const entries = page.locator('.ashby-application-form-input-education-entry');
    assert.equal(await entries.count(), 2, 'one entry was on the page, the second added once');
    for (const [i, e] of [latest, previous].entries()) {
      const box = entries.nth(i);
      assert.equal(await box.locator('input[role="combobox"]').inputValue(), e.institution);
      assert.equal(await box.locator('input[id$="-degree"]').inputValue(), e.degree);
      assert.equal(await box.locator('input[id$="-major"]').inputValue(), e.area);
    }
    // What Ashby was asked to save (it saves a moment after the last change): both schools from its own list (Example State
    // in the US, not the one in China), with dates.
    const edu = () => saved.filter(v => v.path === '_systemfield_education_history').pop()?.value || [];
    for (let t = 0; t < 50 && !edu()[1]?.endDate; t++) await page.waitForTimeout(100);
    const last = edu();
    assert.deepEqual(last.map((x: any) => [x.schoolName, x.degree, x.major, x.startDate, x.endDate]), [
      [latest.institution, latest.degree, latest.area, `${latest.start}-01`, `${latest.end}-01`],
      [previous.institution, previous.degree, previous.area, `${previous.start}-01`, `${previous.end}-01`]]);
    assert.ok(last.every((x: any) => x.canonicalSchoolId));
    assert.equal(JSON.parse(recorded('ApiSearchSchoolByCanonicalName')[0].response.content.text).data.result.find((s: any) => s.id === last[0].canonicalSchoolId).country, 'United States');

    const again: any = await fill();
    assert.deepEqual(again.sections[0].entries.map((e: any) => e.status), ['kept', 'kept']);
    assert.equal(await entries.count(), 2, 'no duplicate entries on a second Fill');
    assert.deepEqual(posts, [], 'nothing is submitted');
  } finally { await browser.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Education History has a rule from your facts, so Needs you no longer asks it', onlyWith(HAR), async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ashby-edu-needs-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), worker = new Worker(store);
  try {
    const fields = ashbyFields(posting), edu = fields.find(f => f.id === '_systemfield_education_history')!;
    assert.equal(edu.label, 'Education History');
    const [row] = resolve(store, [{...edu, required: true}]);
    assert.equal(row.status, 'fill');
    assert.match(row.value!, /Example State University.*; .*Example Institute of Technology/);

    store.enqueue('import', 'manual', 'plaid-edu', {url: URL.replace(/\/application$/, ''), title: 'Software Engineer', company: 'Plaid', location: 'New York, NY', text: 'Python.'});
    await worker.run(store.claim('t')!);
    const job = store.jobs()[0];
    // one employer's forms mark it required; Plaid's doesn't, so the saved read is marked as theirs are.
    store.event(job.id, 'form_schema', {ats: 'ashby', board: 'plaid', ashbyId: posting.id, fetchedAt: Date.now(),
      fields: fields.map(f => ({...f, section: 'question', ...(f.id === edu.id ? {required: true} : {})}))});
    enroll(store, job.id, 'APPLY');
    const open = await needs(store);
    assert.equal(open.applications, 1);
    assert.ok(!open.questions.some(q => q.jobs.some(j => j.fieldId === edu.id)), JSON.stringify(open.questions.map(q => q.label)));
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});
