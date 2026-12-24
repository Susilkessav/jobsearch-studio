// A Fill you press claims its posting before it does anything, on the real server (C4 item 2): never at the same time as a
// run or another tab's Fill, and always let go. What it matches is good for that Fill only. Made-up pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium, type Page} from 'playwright';
import {form, gh, VERSION, world, type World} from './panel-fixture.ts';

type Make = Parameters<typeof world>[1];
const URL1 = gh('acme'), touches = `<script>for (const t of ['focusin', 'input', 'change', 'click']) addEventListener(t, e => did('TOUCH ' + (e.target.id || t)), {capture: true})</script>`;
const plain: Make = {pages: {[URL1]: form({more: touches, extra: '<label for="why">Why us?</label><textarea id="why"></textarea>'})}};
const on = (name: string, make: Make, f: (w: World) => Promise<void>) => test(name, async () => {
  const b = await chromium.launch(); const w = await world(b, make);
  try { await f(w); } catch (e) { console.log(`LOG ${w.log.slice(-50).join(' | ')}`); throw e; } finally { await w.close(); await b.close(); }
});
const enabled = (p: Page) => p.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled, null, {timeout: 30000});
const says = (p: Page, re: RegExp) => p.waitForFunction(s => new RegExp(s).test(document.getElementById('msg')!.textContent || ''), re.source, {timeout: 30000})
  .catch(async e => { throw new Error(`${e.message}\nMSG ${await p.locator('#msg').textContent()}`); });
const filled = (p: Page) => p.waitForFunction(() => /filled ·/i.test(document.getElementById('report')!.innerText), null, {timeout: 30000}).then(() => enabled(p));
const open = async (w: World, url = URL1) => { const id = await w.add('Acme', url), t = await w.tab(url), panel = await w.panel(); await enabled(panel); w.log.length = 0; return {id, page: t.page, panel}; };
const released = async (w: World) => { for (let i = 0; i < 40 && w.claims().length; i++) await new Promise(x => setTimeout(x, 50)); assert.deepEqual(w.claims(), []); };

on('A pressed Fill claims first, matches for that Fill only, and lets go; it never submits', plain, async w => {
  const {id, panel} = await open(w); let held: any[] = [];
  w.hooks['/extension/resolve$'] = async ({reply}) => { held = w.claims(); return reply(); };
  await panel.click('#fill'); await filled(panel);
  const claimed = w.log.indexOf('/extension/claim'), touched = w.log.findIndex(x => x.startsWith('TOUCH'));
  assert.ok(claimed >= 0 && claimed < touched, w.log.join(' | '));
  // Opening the panel looks the page up too, with no job chosen. Fill's own checks come after its claim.
  const order = w.calls.filter(c => c.path === '/extension/claim' || (c.path === '/extension/match' && c.body.jobId)).map(c => c.path);
  assert.equal(order[0], '/extension/claim');
  assert.deepEqual([held.length, held[0].kind, held[0].job_id], [1, 'fill', id]);
  assert.match(w.of('/extension/claim$')[0].body.holder, /^[0-9a-f]{32}$/);
  for (const m of w.of('/extension/match$').filter(m => m.body.jobId)) assert.deepEqual([m.body.jobId, typeof m.body.title, 'auto' in m.body, 'path' in m.body], [id, 'string', false, false]);
  assert.equal(w.of('/extension/path/').length, 0, 'a Fill you press has no path to turn into proof');
  await released(w); assert.equal(w.submits, 0);
  // "Fill these" and a draft edit the page too: each claims again first, and lets go.
  for (const [what, act] of [['Fill these', () => panel.evaluate(() => (0, eval)('fillMore')())],
    ['a draft', () => panel.evaluate(() => (0, eval)("draftOne(document.createElement('button'), {id: 'why', label: 'Why us?'})"))]] as const) {
    w.log.length = 0; w.hooks['/application/draft$'] = async () => ({status: 200, body: {value: 'A made-up draft.', note: 'Drafted'}});
    await panel.evaluate(() => { if (!document.getElementById('fillmore')) document.getElementById('review')!.innerHTML = '<input data-id="why" value="A made-up answer"><button id="fillmore"></button>'; });
    await act(); const c = w.log.indexOf('/extension/claim'), t = w.log.findIndex(x => x.startsWith('TOUCH'));
    assert.ok(c >= 0 && (t < 0 || c < t), `${what}: ${w.log.join(' | ')}`); await released(w);
  }
});

on('While a run has the posting, a Fill you press fills nothing and says why', plain, async w => {
  const id = await w.add('Acme', URL1); await w.schedule(id); assert.ok(await w.look());
  const t = await w.tab(URL1), panel = await w.panel(); await enabled(panel); w.log.length = 0;
  await panel.click('#fill'); await says(panel, /Auto-apply is working on this posting/);
  assert.ok(!w.log.some(x => x.startsWith('TOUCH')), w.log.join(' | ')); assert.equal(await t.page.inputValue('#first_name'), '');
  assert.deepEqual(w.claims().map(c => c.kind), ['run'], "the run's claim is untouched");
  // Nor does any other button that edits the page: Allow (Fill again) and the emailed code.
  for (const b of ['allowframe', 'emailcode']) { await panel.evaluate(x => { document.getElementById('msg')!.textContent = ''; document.getElementById(x)!.click(); }, b); await says(panel, /Auto-apply is working on this posting/); }
  assert.ok(!w.log.some(x => x.startsWith('TOUCH')));
});
on('While a Fill you pressed has the posting, no run starts; once it lets go, one does', plain, async w => {
  const {id, panel} = await open(w); await w.schedule(id); let during: string | null = 'not asked';
  w.hooks['/extension/resolve$'] = async ({reply}) => { during = await w.look(); return reply(); };
  await panel.click('#fill'); await filled(panel); await released(w);
  assert.equal(during, null); assert.ok(await w.look(), VERSION);
});
on('Two tabs: the second Fill fills nothing', plain, async w => {
  const {panel} = await open(w); const other = await w.panel(); await enabled(other); let said = '';
  w.hooks['/extension/resolve$'] = async ({reply}) => { w.hooks['/extension/resolve$'] = async x => x.reply(); await other.click('#fill'); await says(other, /another tab has this posting/); said = 'yes'; return reply(); };
  await panel.click('#fill'); await filled(panel); assert.equal(said, 'yes'); await released(w);
});

for (const [name, hook, filling] of [
  ['an old server without claims (404)', async () => ({status: 404, body: {error: 'Not Found'}}), true],
  ['an error', async () => ({status: 500, body: {error: 'broken'}}), false], ['no answer', async () => 'drop' as const, false],
] as const) on(`The claim gets ${name}: ${filling ? 'Fill goes on as before' : 'nothing is filled'}`, plain, async w => {
  w.hooks['/extension/claim'] = hook as any;
  const {page, panel} = await open(w); await panel.click('#fill');
  if (filling) { await filled(panel); assert.equal(await page.inputValue('#first_name'), 'Alex'); }
  else { await says(panel, /broken|fetch/i); await enabled(panel); assert.equal(await page.inputValue('#first_name'), ''); assert.ok(!w.log.some(x => x.startsWith('TOUCH'))); }
  assert.equal(w.submits, 0);
});
on('It is let go when Fill fails part-way, and when the panel closes', plain, async w => {
  const {panel} = await open(w);
  w.hooks['/extension/resolve$'] = async () => ({status: 500, body: {error: 'resolve broke'}});
  await panel.click('#fill'); await says(panel, /resolve broke/); await released(w);
  let claims = 0;
  w.hooks['/extension/resolve$'] = async ({reply}) => { claims = w.claims().length; await panel.evaluate(() => { dispatchEvent(new Event('pagehide')); }); await released(w); return reply(); };
  await panel.click('#fill'); await says(panel, /This panel closed/); assert.equal(claims, 1);
  assert.equal(await [...w.tabs.values()][0].inputValue('#first_name'), '', 'and nothing more is filled');
});
on('It is renewed while Fill works; a no, or too long with no answer, stops the Fill before it types', plain, async w => {
  const {page, panel} = await open(w); let n = 0;
  await panel.clock.install();
  w.hooks['/extension/resolve$'] = async ({reply}) => { n = w.of('/extension/claim$').length; await panel.clock.runFor(61000); await new Promise(x => setTimeout(x, 300)); assert.ok(w.of('/extension/claim$').length > n, 'asked again');
    w.hooks['/extension/claim$'] = async () => ({status: 200, body: {ok: false, code: 'already_claimed', why: 'Someone else has it now.'}});
    await panel.clock.runFor(61000); await new Promise(x => setTimeout(x, 300)); return reply(); };
  await panel.click('#fill'); const ticking = setInterval(() => void panel.clock.runFor(500).catch(() => {}), 100);
  try { await says(panel, /Someone else has it now/); } finally { clearInterval(ticking); }
  assert.equal(await page.inputValue('#first_name'), '');
});
