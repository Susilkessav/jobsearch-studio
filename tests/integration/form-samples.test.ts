// "Save this form for testing": a saved form keeps its questions and loses everything personal, and the scorer finds
// the form, reads its questions and counts what today's rules answer (step 1 of reports/Universal form filling.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {saveSample, scrubSample, SITE_CAP} from '../../apps/server/src/form-samples.ts';
import {scoreSamples} from '../../ops/form-samples.ts';

const me = {name: {full: 'Jordan Q Example', first: 'Jordan', last: 'Example'}, contact: {email: 'jordan.example@mail.test', phone: '+1 (617) 555-0142'},
  location: {street: '12 Elm Road', postalCode: '80000'}, links: {linkedin: 'https://linkedin.com/in/jordan-x'}};
const page = `<html><head><meta name="csrf-token" content="SECRET1"><script>window.t="SECRET2"</script></head><body>
<p>Signed in as Jordan Q Example (jordan.example@mail.test) · 617-555-0142 · 12 Elm Road</p>
<form id="application-form"><input type="hidden" name="authenticity_token" value="SECRET3">
<label for="n">Full name ✱</label><input id="n" name="name" value="Jordan Q Example">
<label for="e">Email ✱</label><input id="e" name="email" type="email" value="jordan.example@mail.test">
<label for="w">Why us?</label><textarea id="w" name="why">My private answer</textarea>
<fieldset><legend>Willing to relocate?</legend><label><input type="radio" name="rel" value="Yes" checked>Yes</label><label><input type="radio" name="rel" value="No">No</label></fieldset>
<label for="c">Country</label><select id="c" name="country"><option>Canada</option><option selected>United States</option></select>
<iframe src="https://tracker.example/x"></iframe></form></body></html>`;

test('a saved form keeps its questions and options, and none of your details, answers or tokens', () => {
  const s = scrubSample(page, me);
  for (const gone of ['SECRET1', 'SECRET2', 'SECRET3', 'Jordan', 'Example St', 'jordan.example', '555-0142', '12 Elm Road', 'My private answer', 'checked', 'selected', 'tracker.example'])
    assert.ok(!s.includes(gone), `removed: ${gone}`);
  for (const kept of ['Full name ✱', 'Why us?', 'Willing to relocate?', 'value="Yes"', 'value="No"', '<option>Canada</option>', 'United States'])
    assert.ok(s.includes(kept), `kept: ${kept}`);
});

test('saved forms are scored by site: form found, questions read, answered by the rules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'samples-')), db = database(':memory:'), store = new Store(db);
  try {
    const r = saveSample('https://jobs.lever.co/acme/048a7a1a-b9c2-4d81-8b09-bb3a799588a6/apply', page, me, dir);
    assert.equal(r.platform, 'Lever'); assert.match(readFileSync(join(dir, r.file), 'utf8'), /^<!-- studio-sample https:\/\/jobs\.lever\.co\/acme\//);
    saveSample('https://careers.example.com/apply/1', '<html><body><p>Loading the application…</p><div id="root"></div></body></html>', me, dir);
    const s = await scoreSamples(store, dir);
    const lever = s.find(x => x.platform === 'Lever')!, site = s.find(x => x.platform === 'company site')!;
    assert.equal(lever.found, true); assert.ok(lever.fields >= 4, 'name, email, why, relocate, country');
    assert.ok(lever.fill >= 2, 'name and email come from your KB');
    assert.equal(site.found, false, 'a page whose form is built later in JavaScript is reported as not found');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

// Fill saves each new form layout by itself (reliability plan step 2): one per layout, at most SITE_CAP per site,
// and your details removed as for a page you save yourself.
test('Fill keeps one copy per form layout, at most 10 per site, with your details removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-samples-')), me = {contact: {email: 'real.person@gmail.com'}, name: {full: 'Real Person'}};
  try {
    const page = (n: number) => `<html><body><form><label>Real Person</label><input name="q${n}" value="real.person@gmail.com"></form></body></html>`;
    assert.ok(saveSample('https://job-boards.greenhouse.io/acme/jobs/1', page(1), me, dir, 'INPUT:text:q1').file);
    assert.equal(saveSample('https://job-boards.greenhouse.io/beta/jobs/2', page(1), me, dir, 'INPUT:text:q1').skipped, true, 'same layout, another job');
    for (let n = 2; n <= SITE_CAP + 3; n++) saveSample(`https://job-boards.greenhouse.io/acme/jobs/${n}`, page(n), me, dir, `INPUT:text:q${n}`);
    const kept = readdirSync(dir);
    assert.equal(kept.length, SITE_CAP);
    assert.ok(saveSample('https://jobs.lever.co/acme/1/apply', page(1), me, dir, 'INPUT:text:q1').file, 'another site has its own 10');
    for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /real\.person|Real Person/);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
