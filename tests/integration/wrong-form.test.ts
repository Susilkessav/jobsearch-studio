// The second safety review (B1–B4, H1), on the real server, background.js, panel and filler.js. A run fills only a form
// whose own document, freshly loaded, is one posting's form page on a system Studio knows. The review's attacks must never
// fill, offer for review, clear or submit. Then the emailed-code press: the same form exactly, and one more server check.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {form, gh, mailbox, THANKS, world, type World} from './panel-fixture.ts';

type Make = Parameters<typeof world>[1];
const on = (name: string, make: Make, f: (w: World) => Promise<void>) => test(name, async () => {
  const b = await chromium.launch(), w = await world(b, make); mailbox.length = 0;
  try { await f(w); } catch (e) { console.log(`REPORT ${JSON.stringify(w.of('/report$').map(x => x.body))}\nSTEPS ${JSON.stringify(w.of('/step$').map(x => x.body.text).slice(-3))}\nMATCH ${JSON.stringify(w.of('/match$').map(x => [x.body, x.reply?.match?.proof, x.reply?.code]))}\nLOG ${w.log.slice(-40).join(' | ')}`); throw e; } finally { await w.close(); await b.close(); }
});
const run = async (w: World, url: string, wait = 90000) => { const id = await w.add('Acme', url); await w.schedule(id); const a = await w.look(); assert.ok(a, 'a run page opened'); await w.finish(a!, wait); return id; };
const report = (w: World) => { const all = w.of('/report$'); assert.equal(all.length, 1); return all[0].body; };
const never = (w: World) => {
  assert.deepEqual([w.submits, w.of('/fill-log$').length, w.of('/ready$').length, w.dispatches().length, w.db.prepare('SELECT count(*) FROM auto_packet_reviews').pluck().get()], [0, 0, 0, 0, 0]);
  assert.ok(!w.log.some(x => x.startsWith('TYPED')), w.log.join(' | ')); assert.deepEqual([report(w).outcome, report(w).submit], ['left_for_you', 'no']);
};

// ---- The review's attacks (p1–p4).
const typed = `<script>addEventListener('input', e => did('TYPED ' + e.target.id), true)</script>`;
const inner = form().split('<script>')[0];
const opens = `did('OTHER FORM'); document.getElementById('slot').innerHTML = document.getElementById('tpl').innerHTML; document.querySelector('#slot form').onsubmit = e => { e.preventDefault(); pressedSubmit(); };`;
const btn = (words = 'Apply') => `<button type="button" onclick="${opens}">${words}</button>`, slot = `<div id="slot"></div><template id="tpl">${inner}</template>${typed}`;
const ID = 'https://careers.acme.example/jobs/12345', SLUG = 'https://careers.acme.example/jobs/data-engineer', F = 'https://careers.acme.example/apply', trusted = ['careers.acme.example', 'Ashby', 'Lever', 'SmartRecruiters'];
const any = (extra = '') => form({more: typed + extra});
for (const mode of ['on', 'trial']) for (const [name, url, pages] of [
  ["p1: a related job's Apply opens its form on the job's own numbered page", ID, {[ID]: `<aside class="related-jobs"><h3>Backend Engineer</h3>${btn()}</aside><h1>Data Engineer</h1><button>Apply now</button>${slot}`}],
  ['p4 c1b: the same from a list with no telling names', ID, {[ID]: `<ul><li><h3>Backend Engineer</h3>${btn()}</li></ul><h1>Data Engineer</h1><button>Apply now</button>${slot}`}],
  ['p4 c1a: the same on a page with no number', SLUG, {[SLUG]: `<aside><h3>Backend Engineer</h3>${btn()}</aside><h1>Data Engineer</h1><button>Apply now</button>${slot}`}],
  ['p2: every Apply is a # link', SLUG, {[SLUG]: `<h1>Data Engineer</h1><div><b>Backend Engineer</b> <a href="#" onclick="${opens}">Apply</a></div><h2>About</h2><a href="#">Apply</a>${slot}`}],
  ["p3: its own button is worded otherwise, and the only Apply is another job's", SLUG, {[SLUG]: `<h1>Data Engineer</h1><button>Start application</button><div><b>Backend Engineer</b> <a href="${F}?slug=backend">Apply</a></div>`, [F]: any()}],
  ['p4: a redirect after its own Apply goes to another job', SLUG, {[SLUG]: `<h1>Data Engineer</h1><a href="${F}?slug=data">Apply</a>`, [F]: (u: URL) => u.search.includes('data') ? `<script>setTimeout(() => location.replace('${F}?slug=backend'), 300)</script>` : any()}],
  ["an inline form already on an employer's own numbered page", ID, {[ID]: any()}],
] as const) on(`${mode}: ${name}: never filled, reviewed, cleared or sent`, {trusted, settings: {mode}, pages: pages as any}, async w => { await run(w, url); never(w); });

// ---- The same address on a system Studio knows.
const U = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222';
const ASHBY = `https://jobs.ashbyhq.com/acme/${U}`, LEVER = `https://jobs.lever.co/acme/${U}`;
for (const [name, own, opened] of [['Ashby', ASHBY, `${ASHBY}/application`], ['Lever', LEVER, `${LEVER}/apply`]] as const) {
  // Nothing marks it as another job's, so it is pressed, and undone. One in a related-jobs block is never pressed (phase 4).
  on(`${name}: another job's button in a related-jobs block is never pressed`, {trusted, pages: {[opened]: `<h1>Data Engineer</h1><aside><h3>Backend Engineer</h3>${btn()}</aside>${slot}`}}, async w => {
    await run(w, own); assert.ok(!w.log.includes('OTHER FORM'), 'not pressed'); never(w);
  });
  on(`${name}: a related job's button that swaps the form at the same address is undone by a fresh load`, {trusted, pages: {[opened]: `<h1>Data Engineer</h1><div><h3>Backend Engineer</h3>${btn()}</div>${slot}`}}, async w => {
    await run(w, own); assert.ok(w.log.includes('OTHER FORM'), 'it was pressed'); never(w); assert.equal(report(w).code, 'identity_unknown');
  });
  on(`${name}: a related job's button that also changes the address is a conflict`, {trusted, pages: {[opened]: `<h1>Data Engineer</h1>${btn().replace('did(', `history.pushState({}, '', '${new URL(opened).pathname.replace(U, U2)}'); did(`)}${slot}`, [opened.replace(U, U2)]: any()}}, async w => {
    await run(w, own); never(w); assert.equal(report(w).code, 'identity_conflict');
  });
}
on('A press whose page never loads afresh proves nothing', {trusted, pages: {[`${ASHBY}/application`]: `<h1>Data Engineer</h1>${btn()}${slot}`}}, async w => {
  w.noReload = true; await run(w, ASHBY); never(w);
});

// ---- What still runs by itself: each one fills, is cleared, is pressed once and confirmed.
const embed = 'https://job-boards.greenhouse.io/embed/job_app', OWN = 'https://careers.acme.example/job/8402093?gh_jid=8402093';
const ashbyForm = (f: string) => `<div class="ashby-application-form-container">${f.replace('<form', '<form').replace('</form>', '</form>')}</div>`;
for (const [name, url, pages] of [
  ['Greenhouse', gh('acme'), {[gh('acme')]: form()}],
  ["Greenhouse in the employer's page", OWN, {[OWN]: `<iframe style="width:600px;height:500px" src="${embed}?for=acme&token=8402093"></iframe><script>addEventListener('message', () => { document.body.innerHTML = ${JSON.stringify(THANKS)}; })</script>`, [embed]: form({after: "parent.postMessage('sent', '*');"})}],
  ['Ashby', ASHBY, {[`${ASHBY}/application`]: ashbyForm(form())}],
  ['Lever', LEVER, {[`${LEVER}/apply`]: form()}],
] as const) on(`${name}: filled, cleared, pressed once, confirmed`, {trusted, pages: pages as any}, async w => {
  const id = await run(w, url), ready = w.of('/ready$')[0].body, frame = /employer/.test(name) ? `${embed}?for=acme&token=8402093` : undefined;
  assert.deepEqual([ready.fresh, ready.formUrl, ready.frameUrl], [true, frame ?? ready.url, frame]); assert.ok(!('path' in ready));
  assert.deepEqual([w.submits, report(w).outcome, report(w).submit, w.run(id).code], [1, 'submitted', 'yes', 'confirmed']);
  assert.equal(w.of('/extension/path').length, 0);
});
on("SmartRecruiters: a one-click form that can't be looked up stops clearly", {trusted, pages: {'https://jobs.smartrecruiters.com/Acme/744000012345-data': `<h1>Data Engineer</h1><a href="/oneclick-ui/company/Acme/publication/${U}">I'm interested</a>`, [`https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/${U}`]: any()}}, async w => {
  await run(w, 'https://jobs.smartrecruiters.com/Acme/744000012345-data'); never(w); assert.equal(report(w).code, 'identity_unknown'); assert.match(report(w).reason, /prove/i);
});

// ---- The emailed-code press.
const boxes = `<fieldset id=ev><legend>We sent a code to your email</legend>${Array.from({length: 8}, (_, i) => `<input id="security-input-${i}" maxlength="1">`).join('')}</fieldset>`;
const coded = (then = '') => form({extra: '<label for="opt">Team</label><select id="opt"><option value="">Select</option><option>One</option></select>', after: `if (!document.getElementById('ev')) { document.querySelector('form').insertAdjacentHTML('afterbegin', ${JSON.stringify(boxes)}); ${then} }
  else { did('SECOND'); document.body.innerHTML = ${JSON.stringify(THANKS)}; }`});
const send = () => { mailbox.push({from: 'Acme <no-reply@us.greenhouse-mail.io>', subject: 'Security code for your application to Acme', text: 'Your security code is Xy7kPq2m for Acme.'}); };
const once = async (w: World) => { send(); const id = await run(w, gh('acme')), r = report(w);
  assert.deepEqual([w.submits, r.outcome, r.submit, w.run(id).submit, w.dispatches()[0].state], [1, 'outcome_unknown', 'yes', 'yes', 'unknown'], JSON.stringify(r)); return id; };
on('The code step unchanged: one more server check, then one more press, confirmed', {pages: {[gh('acme')]: coded()}}, async w => {
  send(); const id = await run(w, gh('acme')); assert.equal(w.submits, 2);
  assert.deepEqual(w.of('/press-code$').map(c => [c.body.firstPress, c.reply.ok]), [['yes', true]]); assert.equal(w.run(id).code, 'confirmed');
});
for (const [name, then] of [
  ['a value changed', "document.getElementById('first_name').value = 'Someone';"],
  ['a new sensitive answer', `document.querySelector('form').insertAdjacentHTML('beforeend', '<label for=late>Do you require sponsorship?</label><input id=late required value=No>');`],
  ['a new optional field', `document.querySelector('form').insertAdjacentHTML('beforeend', '<label for=late>Nickname</label><input id=late>');`],
  ['a field removed', "document.getElementById('opt').remove();"], ['a field reworded', "document.querySelector('label[for=last_name]').textContent = 'Reference last name';"],
  ['its choices changed', "document.getElementById('opt').append(new Option('Two'));"],
  ['the file cleared, its name still shown', "document.getElementById('resume').required = false; document.getElementById('resume').value = '';"],
  ['the form sent elsewhere', "document.querySelector('form').action = 'https://elsewhere.example/';"], ['sent elsewhere by its button', "document.querySelector('form button').formAction = 'https://elsewhere.example/';"],
  ['a field marked invalid', "document.getElementById('last_name').setAttribute('aria-invalid', 'true');"],
] as const) on(`At the code step, ${name}: pressed once only`, {pages: {[gh('acme')]: coded(then)}}, async w => { await once(w); assert.ok(!w.log.includes('SECOND')); });

for (const [name, change] of [
  ['Off', (w: World) => w.ask('PUT', '/auto/settings', {mode: 'off'})], ['Trial', (w: World) => w.ask('PUT', '/auto/settings', {mode: 'trial'})],
  ['Pause', (w: World) => w.ask('POST', '/auto/trust/Greenhouse', {action: 'pause'})],
  ['a setting changed', (w: World) => w.ask('PUT', '/auto/settings', {cap: 7})],
  ['the claim lost', async (w: World) => w.db.exec('DELETE FROM posting_claims')],
  ['used before', async (w: World) => w.db.exec('UPDATE auto_runs SET code_used_at=1')],
  ['5 minutes gone', async (w: World) => w.db.exec('UPDATE auto_runs SET press_allowed_at=press_allowed_at-300000')],
  ['the dispatch no longer pending', async (w: World) => w.db.exec("UPDATE auto_dispatches SET state='unknown'")],
] as const) on(`/press-code refuses when: ${name}`, {pages: {[gh('acme')]: coded()}}, async w => {
  w.hooks['/press-code$'] = async ({reply}) => { await change(w); return reply(); };
  try { await once(w); assert.equal(w.of('/press-code$')[0].reply.ok, false); } finally { if (name === 'Pause') await w.ask('POST', '/auto/trust/Greenhouse', {action: 'resume'}); }
});
for (const [name, hook] of [['a refusal', async () => ({status: 200, body: {ok: false, why: 'no'}})], ['an error', async () => ({status: 500, body: {}})], ['an old server (404)', async () => ({status: 404, body: {}})],
  ['no reply', async () => 'drop'], ['too slow', async () => 'hang']] as const)
  on(`/press-code answers with ${name}: not pressed again, and the first press stays yes`, {pages: {[gh('acme')]: coded()}}, async w => { w.hooks['/press-code$'] = hook as any; await once(w); });
on('/press-code: its use is saved before a lost reply, and only for a first press the page knows it made', {pages: {[gh('acme')]: coded()}}, async w => {
  w.hooks['/press-code$'] = async ({body, reply}) => {
    const ask = (b: object) => w.ask('POST', `/auto/${w.store.jobs()[0].id}/press-code`, b, w.ext);
    assert.equal((await ask({...body, firstPress: 'maybe'})).status, 400); assert.equal((await ask({...body, dispatchId: 'other'})).body.ok, false);
    assert.equal((await reply()).body.ok, true); assert.ok(w.run(w.store.jobs()[0].id).code_used_at); assert.equal((await ask(body)).body.ok, false, 'once'); return 'drop'; };
  await once(w);
});
