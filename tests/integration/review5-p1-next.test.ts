// Probe: Next on a non-Workday multi-step form. Rule: Next ends the run. WRONG: a press with no server check, typing after Next.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {world, type World} from './panel-fixture.ts';
const U = '11111111-1111-4111-8111-111111111111', LEVER = `https://jobs.lever.co/acme/${U}`;
const typed = `<script>addEventListener('input', e => did('TYPED ' + e.target.id), true)</script>`;
// Step 1 of 2: its "Continue" really sends the application (counts as Submit).
const step1 = `<p>Step 1 of 2</p><form id="application-form"><label for="first_name">First Name</label><input id="first_name">
<label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email">
<fieldset><label for="resume">Resume</label><input id="resume" type="file" required><span id="uploaded"></span></fieldset><button type="submit">Continue</button></form>
<script>document.getElementById('resume').addEventListener('change', e => document.getElementById('uploaded').textContent = e.target.files[0].name);document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); pressedSubmit(); document.body.innerHTML = '<p>Step 2 of 2</p><form id=f2><label for=phone>Phone</label><input id=phone><label for=q>Why us?</label><input id=q><button type=submit>Submit application</button></form>'; });</script>${typed}`;
for (const mode of ['trial', 'on']) test(`${mode}: a numbered step's Continue that sends`, async () => {
  const b = await chromium.launch(), w: World = await world(b, {trusted: ['Lever'], settings: {mode}, pages: {[`${LEVER}/apply`]: step1}});
  try {
    const id = await w.add('Acme', LEVER); await w.schedule(id); const a = await w.look(); assert.ok(a); await w.finish(a!, 90000);
    console.log('PROBE', mode, JSON.stringify({submits: w.submits, ready: w.of('/ready$').length, press: w.of('/press$').length, report: w.of('/report$').map(x => [x.body.outcome, x.body.submit, x.body.code, x.body.reason]), fill: w.of('/fill-log$').map(x=>x.body.summary), typed: w.log.filter(x => x.startsWith('TYPED')), log: w.log.slice(-25)}));
    assert.equal(w.submits, 0, 'Studio pressed a button that sent the application, with no server check');
  } finally { await w.close(); await b.close(); }
});
