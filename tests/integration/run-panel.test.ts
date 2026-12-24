// An automatic run from start to finish on the real server (contracts C2 and C4): what it opens, proves, fills, checks,
// presses and reports. Made-up employers and pages; the only Submit is a button that counts itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {form, gh, SHA, THANKS, VERSION, world, type World} from './panel-fixture.ts';

type Make = Parameters<typeof world>[1];
const on = (name: string, make: Make, f: (w: World) => Promise<void>) => test(name, async () => {
  const b = await chromium.launch(); const w = await world(b, make);
  try { await f(w); } catch (e) { console.log(`REPORT ${JSON.stringify(w.of('/report$').map(x => x.body))}\nLOG ${w.log.slice(-40).join(' | ')}`); throw e; } finally { await w.close(); await b.close(); }
});
const URL1 = gh('acme'), plain: Make = {pages: {[URL1]: form()}};
const start = async (w: World, url = URL1) => { const id = await w.add('Acme', url); await w.schedule(id); const address = await w.look(); assert.ok(address, 'a run page opened'); return {id, address: address!}; };
const report = (w: World) => { const all = w.of('/report$'); assert.equal(all.length, 1, JSON.stringify(all.map(x => [x.body, x.reply]))); assert.equal(all[0].status, 200, JSON.stringify(all[0])); return all[0].body; };

on('A whole run: proven, filled, checked twice, Submit pressed once, confirmed, and one full record', plain, async w => {
  const {id, address} = await start(w);
  const q = new URL(address).searchParams, next = w.of('/auto/next')[0];
  assert.equal(next.body.version, VERSION); assert.deepEqual([q.get('run'), q.get('contract')], [next.reply.runId, '2']);
  await w.finish(address);
  assert.equal(w.submits, 1);
  const order = w.log.filter(x => /ready|press$|SUBMIT|submitted|report/.test(x));
  assert.deepEqual(order.map(x => x.replace(/.*\//, '')), ['ready', 'press', 'SUBMIT', 'submitted', 'report']);
  const ready = w.of('/ready$')[0].body;
  assert.deepEqual([ready.runId, ready.contract, ready.url, ready.formUrl, ready.frameUrl, ready.fresh], [next.reply.runId, 2, URL1, URL1, undefined, true]);
  const r = report(w), d = w.dispatches()[0];
  assert.deepEqual([r.outcome, r.runId, r.submit, r.dispatchId], ['submitted', next.reply.runId, 'yes', d.id]);
  const run = w.run(id); assert.deepEqual([run.code, run.submit, run.ext_version, d.state], ['confirmed', 'yes', VERSION, 'confirmed']);
  for (const m of w.of('/extension/match$')) assert.deepEqual([m.body.jobId, m.body.auto, typeof m.body.title, 'via' in m.body], [id, '1', 'string', false], JSON.stringify(m.body));
  assert.equal(w.of('/extension/claim').length, 0, 'a run already has its claim'); assert.deepEqual(w.claims(), [], 'and lets it go at the end');
});

on('An old server never arms: no contract, so no clearance is sent, nothing is pressed, and its run still ends', plain, async w => {
  w.hooks['/auto/next$'] = async ({reply}) => { const r = await reply(), {runId, contract, ...old} = r.body; return {status: r.status, body: old}; };
  for (const p of ['/press$', '/extension/claim', '/extension/path/']) w.hooks[p] = async () => ({status: 404, body: {message: 'Route not found', error: 'Not Found', statusCode: 404}});
  const {address} = await start(w); assert.ok(new URL(address).searchParams.get('grant'), 'it had a clearance to use');
  await w.finish(address);
  assert.equal(w.submits, 0); assert.ok(!w.of('/ready$')[0].body.grant, 'the clearance never left the extension'); assert.deepEqual(w.dispatches(), []);
  assert.ok(['left_for_you', 'would_submit'].includes(report(w).outcome));
});
on('An old server that arms anyway: still nothing is pressed', plain, async w => {
  w.hooks['/auto/next$'] = async ({reply}) => { const r = await reply(), {runId, contract, ...old} = r.body; return {status: r.status, body: old}; };
  w.hooks['/ready$'] = async () => ({status: 200, body: {ok: true, why: [], dispatchId: 'd-old', expiresAt: Date.now() + 15000}});
  w.hooks['/report$'] = async () => ({status: 200, body: {ok: true}});
  await w.finish((await start(w)).address);
  assert.equal(w.submits, 0); const r = report(w); assert.deepEqual([r.outcome, r.dispatchId, r.submit], ['aborted', 'd-old', 'no']);
});

for (const [name, hook] of [
  ['refused', async () => ({status: 200, body: {ok: false, why: 'automatic submission is paused', code: 'site_paused'}})],
  ['error', async () => ({status: 500, body: {error: 'broken'}})], ['missing', async () => ({status: 404, body: {error: 'Not Found'}})],
  ['no reply', async () => 'drop' as const], ['too slow', async () => 'hang' as const],
] as const) on(`The last server check (${name}) presses nothing and says so`, plain, async w => {
  w.hooks['/press$'] = hook as any;
  const {id, address} = await start(w); await w.finish(address);
  assert.equal(w.submits, 0); assert.equal(w.of('/press$').length, 1, 'asked once');
  const r = report(w), d = w.dispatches()[0];
  assert.deepEqual([r.outcome, r.dispatchId, r.submit, r.stopped, r.code], ['aborted', d.id, 'no', 'before_press', name === 'refused' ? 'site_paused' : 'interrupted']);
  assert.deepEqual([d.state, w.run(id).submit], ['aborted', 'no']);
});

on('An old extension (no run, no contract) is never armed by this server, with a real clearance', plain, async w => {
  const id = await w.add('Acme', URL1); await w.schedule(id);
  const old = async (path: string, body: object) => (await w.ask('POST', path, body, w.ext)).body;
  const next = await old('/auto/next', {}); assert.ok(next.grant);
  const version = (w.db.prepare('SELECT id FROM job_versions WHERE job_id=?').get(id) as any).id;
  const {attempt} = await old('/extension/fill-log', {jobId: id, url: URL1, jobVersionId: version, uploadedSha: SHA, summary: {}});
  const r = await old(`/auto/${id}/ready`, {grant: next.grant, attempt, url: URL1, formKey: '1'.repeat(64), requiredOpen: 0, needsYou: 0, failed: 0, captcha: false, uploadsVerified: true, fields: []});
  assert.equal(r.ok, false); assert.match(r.why.join(), /reload the extension/); assert.deepEqual(w.dispatches(), []);
});

// ---- After the press is sent, only the page can say it didn't happen; nothing is pressed again.
const PRESS = /studioSubmit\(\{\s*grant: true/;
on('The press is lost: maybe, never pressed again, even when the form still shows', {pages: {[URL1]: form({after: ''})}}, async w => {
  const {id, address} = await start(w);
  Object.assign(w.scripts, {on: PRESS, lose: true});
  w.hooks['/report$'] = async ({reply}) => reply();
  await w.finish(address, 90000);
  assert.equal(w.submits, 1);
  const r = report(w); assert.deepEqual([r.outcome, r.submit, r.dispatchId], ['outcome_unknown', 'maybe', w.dispatches()[0].id]);
  assert.deepEqual([w.run(id).submit, w.run(id).code, w.dispatches()[0].state], ['maybe', 'submit_unknown', 'unknown']);
  // And it isn't picked again.
  assert.equal(await w.look(), null);
});
on('The press is lost, then a confirmation shows: confirmed, but still maybe', plain, async w => {
  const {id, address} = await start(w);
  Object.assign(w.scripts, {on: PRESS, lose: true});
  await w.finish(address);
  assert.equal(w.submits, 1); const r = report(w); assert.deepEqual([r.outcome, r.submit], ['submitted', 'maybe']);
  assert.deepEqual([w.run(id).submit, w.run(id).code], ['maybe', 'confirmed']);
});
on('The tab closes right after the press: unknown, with yes, at once', {pages: {[URL1]: form({after: 'setTimeout(() => window.close(), 700);'})}}, async w => {
  const {id, address} = await start(w), began = Date.now();
  // A page can't close itself unless it was opened by script, so the test closes it.
  const closing = setInterval(() => { if (w.submits) { clearInterval(closing); setTimeout(() => void [...w.tabs.values()].forEach(p => p.close()), 800); } }, 50);
  try { await w.finish(address); } finally { clearInterval(closing); }
  assert.equal(w.submits, 1); assert.ok(Date.now() - began < 30000);
  const r = report(w); assert.deepEqual([r.outcome, r.submit, r.dispatchId], ['outcome_unknown', 'yes', w.dispatches()[0].id]);
  assert.deepEqual([w.run(id).submit, w.dispatches()[0].state], ['yes', 'unknown']);
});
on('The confirmation shows but recording it fails: unknown, still yes', plain, async w => {
  const {id, address} = await start(w);
  w.hooks['/submitted$'] = async () => ({status: 503, body: {error: 'busy'}});
  await w.finish(address);
  const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit, r.dispatchId], [1, 'outcome_unknown', 'yes', w.dispatches()[0].id]);
  assert.equal(w.run(id).submit, 'yes');
});
on("The /ready answer is lost after it armed: no, and the server lets it go", plain, async w => {
  const {id, address} = await start(w);
  w.hooks['/ready$'] = async ({reply}) => { await reply(); return 'drop'; };
  await w.finish(address);
  const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit, r.code, r.dispatchId], [0, 'aborted', 'no', 'interrupted', undefined]);
  assert.deepEqual([w.dispatches()[0].state, w.run(id).submit], ['aborted', 'no']);
});

// ---- The run page closes part-way.
for (const [when, at, want, kept = 'no'] of [
  ['before the check', '/extension/resolve', ['left_for_you', 'no', 'interrupted']],
  ['while the check is asked', '/ready$', ['aborted', 'no', 'interrupted']],
  // The server had said yes, and a closing page isn't the final check's own word: kept as maybe.
  ['while the last check is asked', '/press$', ['aborted', 'no', 'interrupted'], 'maybe'],
] as const) on(`The run page closes ${when}: nothing is pressed, and it says so`, plain, async w => {
  const {id, address} = await start(w); let panel: any;
  w.hooks[at] = async ({reply}) => { const r = await reply(); await panel.evaluate(() => { dispatchEvent(new Event('pagehide')); }); return r; };
  panel = await w.panel(address);
  for (let i = 0; i < 100 && !w.of('/report$').length; i++) await new Promise(x => setTimeout(x, 200));
  await new Promise(x => setTimeout(x, 2500)); // whatever was still going must not press or report
  const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit, r.code], [0, ...want]);
  assert.equal('stopped' in r, false); assert.equal(w.run(id).submit, kept); if (kept === 'no') assert.deepEqual(w.claims(), []);
});

// ---- Between the check and the press.
for (const [name, change, code] of [
  ['Off', (w: World) => w.ask('PUT', '/auto/settings', {mode: 'off'}), 'interrupted'],
  ['Trial', (w: World) => w.ask('PUT', '/auto/settings', {mode: 'trial'}), 'trial'],
  ['Pause', (w: World) => w.ask('POST', '/auto/trust/Greenhouse', {action: 'pause'}), 'site_paused'],
] as const) on(`${name} between the two checks presses nothing`, plain, async w => {
  const {id, address} = await start(w);
  w.hooks['/ready$'] = async ({reply}) => { const r = await reply(); assert.equal(r.body.ok, true, JSON.stringify(r.body)); await change(w); return r; };
  try {
    await w.finish(address);
    const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit, r.code], [0, 'aborted', 'no', code]);
    assert.deepEqual([w.run(id).submit, w.dispatches()[0].state], ['no', 'aborted']);
  } finally { if (name === 'Pause') await w.ask('POST', '/auto/trust/Greenhouse', {action: 'resume'}); }
});
const tab = (w: World) => [...w.tabs.values()][0];
const TURNSTILE = '<div class="cf-turnstile" style="width:300px;height:65px"><input type="hidden" name="cf-turnstile-response" value="passed"></div>';
for (const [name, change, code] of [
  ['a value', (w: World) => tab(w).fill('#first_name', 'Private-Value'), 'page_invalid'],
  ['the address', (w: World) => tab(w).evaluate(() => { history.pushState({}, '', '?other=1'); }), 'page_invalid'],
  ['the document', (w: World) => tab(w).reload(), 'page_invalid'],
  ['the tab (closed)', (w: World) => tab(w).close(), 'page_invalid'],
  ['a visible, already passed bot check', (w: World) => tab(w).evaluate(h => { document.body.insertAdjacentHTML('beforeend', h); (window as any).__studioPressed = true; }, TURNSTILE), 'wall'],
] as const) on(`Changed after Studio's last yes (${name}): not pressed, and certain of it`, plain, async w => {
  const {id, address} = await start(w);
  w.hooks['/press$'] = async ({reply}) => { const r = await reply(); assert.equal(r.body.ok, true, JSON.stringify(r.body)); await change(w); return r; };
  await w.finish(address);
  const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit, r.stopped, r.code, r.dispatchId], [0, 'aborted', 'no', 'before_press', code, w.dispatches()[0].id], JSON.stringify(r));
  assert.equal(w.run(id).submit, 'no'); assert.doesNotMatch(JSON.stringify(r), /Private-Value|Alex/);
});
on("A bot check that shows while the page makes its own last check: the page's own no", plain, async w => {
  const {address} = await start(w);
  Object.assign(w.scripts, {on: PRESS, before: () => tab(w).evaluate(h => { document.body.insertAdjacentHTML('beforeend', h); }, TURNSTILE)});
  await w.finish(address);
  const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit], [0, 'aborted', 'no']); assert.match(r.reason, /bot check/);
});

for (const [name, reply, says] of [
  ['a conflict', {status: 200, body: {ok: true, submit: 'maybe', conflict: true}}, /may have been sent twice/],
  ['a late refusal (409)', {status: 409, body: {error: 'late'}}, /may have been sent/],
  ['a maybe the server kept', {status: 200, body: {ok: true, submit: 'maybe'}}, /may have been sent/],
] as const) on(`A "no" answered with ${name} is shown as possibly sent, and not asked again`, plain, async w => {
  w.hooks['/report$'] = async () => reply; w.hooks['/press$'] = async () => ({status: 200, body: {ok: false, why: 'made up'}});
  const p = await w.finish((await start(w)).address);
  assert.match((await p.locator('#msg').textContent())!, says); assert.equal(w.of('/report$').length, 1);
  if (name === 'a conflict') assert.match((await tab(w).locator('#studio-ready').textContent())!, /sent twice/);
});
on("The page's script fails after it was sent: maybe, with no word that it stopped", plain, async w => {
  const {id, address} = await start(w);
  Object.assign(w.scripts, {on: PRESS, before: async () => { throw new Error('gone'); }});
  await w.finish(address, 90000);
  const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit, 'stopped' in r, w.run(id).submit], [0, 'outcome_unknown', 'maybe', false, 'maybe']);
});
test('No call the extension makes is one only the owner may make', async () => {
  const {OWNER_ONLY} = await import('../../apps/server/src/auto.ts'), {readFileSync} = await import('node:fs');
  // Every path in the code, whole or built: each ${…} is one part. Account steps and LinkedIn's relay are built from a list.
  const calls = ['sidepanel', 'background', 'linkedin', 'posts', 'recipes', 'filler'].flatMap(f => [...readFileSync(`extension/${f}.js`, 'utf8').matchAll(/(?:api|apiPut|lastWord)\(\s*([`'])(\/.*?)\1|\$\{API\}(\/.*?)`|'(\/(?:outreach|extension)\/[\w/-]+)'/g)]
    .map(m => (m[2] || m[3] || m[4]).replace(/\$\{(?:[^{}]|\{[^}]*\})*\}/g, 'x').split('?')[0]));
  assert.ok(calls.length > 45, String(calls.length));
  for (const r of OWNER_ONLY) { const re = new RegExp(`^${r.replace('/api/v1', '').replace(/:\w+/g, '[^/]+')}$`); assert.deepEqual(calls.filter(c => re.test(c)), [], r); }
});

// Third review M1: Next changes the document Studio checked, and nothing reloads it (that would lose step 1), so what the
// page shows afterwards is no longer proven. The run fills step 1, presses Next, and stops for the owner: no Submit.
const stepped: Make = {pages: {[URL1]: `<p id="step">Step 1 of 2</p><form id="application-form"><label for="first_name">First Name</label><input id="first_name">
  <label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email"><div id="more"></div><button type="button" id="next">Next</button></form>
  <script>document.getElementById('next').addEventListener('click', () => {
    document.getElementById('step').textContent = 'Step 2 of 2'; document.getElementById('next').remove();
    document.getElementById('more').innerHTML = '<fieldset><label for="resume">Resume</label><input id="resume" type="file" required><span id="uploaded"></span></fieldset><button type="submit">Submit application</button>';
    document.getElementById('resume').addEventListener('change', e => document.getElementById('uploaded').textContent = e.target.files[0].name);
  });
  document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); pressedSubmit(); document.body.innerHTML = ${JSON.stringify(THANKS)}; });</script>`}};
on('A form with steps: after Studio presses Next, the next step is never filled or submitted by itself', stepped, async w => {
  const {id, address} = await start(w);
  await w.finish(address);
  assert.equal(w.submits, 0, 'Submit was never pressed');
  assert.equal(w.dispatches().length, 0, 'nothing was cleared to press it');
  const r = report(w); assert.equal(r.outcome, 'left_for_you'); assert.equal(r.submit, 'no');
  assert.equal(w.run(id).submit, 'no');
});
