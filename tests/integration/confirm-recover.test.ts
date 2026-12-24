// Universal applying phase 7: what shows after Submit (frames, new tabs, errors, an unrelated thank-you), which
// confirmation addresses count, which runs go again by themselves before Submit, and what waits on a hold. Made-up pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {autoTick} from '../../apps/server/src/auto.ts';
import {closeOpenRuns} from '../../apps/server/src/auto-dispatch.ts';
import {exactTab, runnerExtension} from '../../apps/server/src/runner.ts';
import {recordSubmission} from '../../apps/server/src/tracking.ts';
import {autoFixture, type AutoFixture} from './auto-fixture.ts';
import {form, gh, THANKS, VERSION, world, type World} from './panel-fixture.ts';

type Make = Parameters<typeof world>[1];
const on = (name: string, make: Make, f: (w: World) => Promise<void>) => test(name, async () => {
  const b = await chromium.launch(); const w = await world(b, make);
  try { await f(w); } catch (e) { console.log(`REPORT ${JSON.stringify(w.of('/report$').map(x => x.body))}\nLOG ${w.log.slice(-40).join(' | ')}`); throw e; } finally { await w.close(); await b.close(); }
});
const run = async (w: World) => { const id = await w.add('Acme', U); await w.schedule(id); const a = await w.look(); assert.ok(a); await w.finish(a!);
  const all = w.of('/report$'); assert.equal(all.length, 1); return {id, r: all[0].body}; };
const U = gh('acme'), DONE = `${U}/confirmation`, OTHER = `${gh('acme', 9)}/confirmation`;

on('The thank-you page opens in a new tab: confirmed', {pages: {[U]: form({after: `window.open('${DONE}')`}), [DONE]: THANKS}}, async w => {
  const {id, r} = await run(w); assert.deepEqual([w.submits, r.outcome, r.submit, w.run(id).code], [1, 'submitted', 'yes', 'confirmed']);
});
on('The thank-you page shows in a frame added after Submit: confirmed', {pages: {[DONE]: THANKS,
  [U]: form({after: `const f = document.createElement('iframe'); f.src = '${DONE}'; document.body.append(f);`})}}, async w => {
  const {id, r} = await run(w); assert.deepEqual([w.submits, r.outcome, w.run(id).code], [1, 'submitted', 'confirmed']);
});
on("Another job's thank-you page never confirms this one", {pages: {[U]: form({after: `window.open('${OTHER}')`}), [OTHER]: THANKS}}, async w => {
  const {id, r} = await run(w); assert.deepEqual([w.submits, r.outcome, w.run(id).code, w.dispatches()[0].state], [1, 'outcome_unknown', 'submit_unknown', 'unknown']);
  assert.match(r.reason, /isn't this application's/);
});
on('An error after Submit is still unknown, is never sent again, and says so', {pages: {[U]: form({after: `document.body.insertAdjacentHTML('beforeend', '<p>We could not submit your application, ada@example.com.</p>')`})}}, async w => {
  const {id, r} = await run(w); assert.deepEqual([w.submits, r.outcome, w.run(id).submit, w.dispatches()[0].state], [1, 'outcome_unknown', 'yes', 'unknown']);
  assert.match(r.reason, /doesn't prove that nothing was sent/); assert.doesNotMatch(r.reason, /ada@/);
  assert.equal(await w.look(), null, 'nothing runs again by itself');
});
on('A lost answer while recording the confirmation is asked again', {pages: {[U]: form()}}, async w => {
  let n = 0; w.hooks['/submitted$'] = async () => ++n === 1 ? 'drop' : undefined;
  const {id, r} = await run(w); assert.deepEqual([w.submits, n, r.outcome, w.run(id).code], [1, 2, 'submitted', 'confirmed']);
});
for (const [say, more, why] of [['Two Submit buttons', '<button type="submit">Submit</button>', /2 Submit buttons/], ['A greyed-out Submit', '<script>document.querySelector("button").disabled = true</script>', /greyed out/]] as const)
  on(`${say}: nothing is pressed`, {pages: {[U]: form(say.startsWith('Two') ? {extra: more} : {more})}}, async w => {
    const {id, r} = await run(w); assert.deepEqual([w.submits, w.run(id).submit], [0, 'no']); assert.match(r.reason, why);
  });

test('confirmation addresses: each platform\'s own, and never another posting\'s', async () => {
  const L = '3f451587-5ce2-4e98-9d75-70b412f55157', X = '9a451587-5ce2-4e98-9d75-70b412f55157';
  for (const [url, yes, no] of [
    [gh('acme'), `${gh('acme')}/confirmation`, `${gh('acme', 2)}/confirmation`],
    ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=77', 'https://job-boards.greenhouse.io/embed/job_app/confirmation?for=acme&token=77', 'https://job-boards.greenhouse.io/embed/job_app/confirmation?for=acme&token=78'],
    [`https://jobs.lever.co/acme/${L}/apply`, `https://jobs.lever.co/acme/${L}/thanks`, `https://jobs.lever.co/acme/${X}/thanks`],
    [`https://jobs.ashbyhq.com/acme/${L}/application`, `https://jobs.ashbyhq.com/acme/${L}/application?submitted=true`, `https://jobs.ashbyhq.com/acme/${X}/application`],
    ['https://apply.workable.com/acme/j/ABCDEF1234/apply/', 'https://apply.workable.com/acme/j/ABCDEF1234/', 'https://apply.workable.com/acme/j/ZZZZZZ1234/'],
  ]) {
    const f = await autoFixture();
    try {
      const id = await f.add('acme', url); f.store.event(id, 'autofill', {attempt: 'a1', url, summary: {}});
      const say = (u: string) => f.post(`/jobs/${id}/submitted`, {evidence: 'confirmation_page', attempt: 'a1', url: u, text: 'Thank you for applying!'});
      assert.equal((await say(no)).status, 422, no); assert.equal((await say(yes)).status, 200, yes);
    } finally { await f.close(); }
  }
});

const MIN = 60000, studio = {runner: true, version: VERSION, contract: 2};
const started = async (f: AutoFixture, c = 'acme') => { const id = await f.add(c, gh(c)); await f.act(id, 'schedule'); const r = await f.next(studio); assert.equal(r.jobId, id, JSON.stringify(r)); return {id, r}; };
const cutOff = {code: 'interrupted', detail: 'tab_lost', submit: 'no', reason: 'No tab with id: 1'};

test('cut off before Submit in Studio\'s browser: again after 30 seconds, then 2 minutes, then it is yours', async () => {
  const f = await autoFixture({mode: 'on', standing: true, runner: 'studio'});
  try {
    let {id, r} = await started(f);
    for (const wait of [30_000, 120_000]) {
      await f.report(r, 'left_for_you', cutOff);
      assert.deepEqual([f.row(id).state, f.row(id).due_at], ['scheduled', f.clock.t + wait]); assert.match(f.row(id).reason, /runs again by itself/);
      f.clock.t += wait - 1000; assert.equal((await f.next(studio)).none, true, 'not before its time');
      f.clock.t += 1000; r = await f.next(studio); assert.equal(r.jobId, id);
    }
    await f.report(r, 'left_for_you', cutOff); assert.equal(f.row(id).state, 'left_for_you');
    assert.equal((f.db.prepare('SELECT count(*) n FROM auto_dispatches').get() as any).n, 0);
  } finally { await f.close(); }
});
test('never again by itself: a wall, a question, a page that did not load, your own Chrome, or anything armed', async () => {
  const f = await autoFixture({mode: 'on', standing: true, runner: 'studio'});
  try {
    let n = 0; for (const b of [{code: 'wall', detail: 'captcha'}, {code: 'question_open'}, {code: 'identity_conflict'}, {code: 'interrupted', detail: 'network_error'}, {code: 'interrupted', detail: 'internal_error'}]) {
      const {id, r} = await started(f, `co${++n}`); await f.report(r, 'left_for_you', {...b, submit: 'no', reason: 'x'}); assert.equal(f.row(id).state, 'left_for_you', JSON.stringify(b)); }
    const {id, r} = await started(f, 'armed'), a = await f.ready(r); assert.equal(a.ok, true, JSON.stringify(a));
    await f.report(r, 'aborted', {...cutOff, dispatchId: a.dispatchId}); assert.equal(f.row(id).state, 'left_for_you');
    await f.put({runner: 'chrome'}); const c = await f.add('mine', gh('mine')); await f.act(c, 'schedule');
    await f.report(await f.next(), 'left_for_you', cutOff); assert.equal(f.row(c).state, 'left_for_you');
  } finally { await f.close(); }
});
test('a restart: an unarmed run in Studio\'s browser goes again; what its page then says still counts; an armed one never', async () => {
  const f = await autoFixture({mode: 'on', standing: true, runner: 'studio'});
  try {
    const one = await started(f); await f.restartServer(); closeOpenRuns(f.store, f.clock.t); autoTick(f.store, f.clock.t);
    assert.deepEqual([f.row(one.id).state, f.row(one.id).due_at], ['scheduled', f.clock.t + 30_000]);
    f.clock.t += 30_000; assert.equal((await f.next(studio)).jobId, one.id, 'its claim was let go');
    const two = await started(f, 'two'); await f.restartServer(); closeOpenRuns(f.store, f.clock.t);
    await f.report(two.r, 'left_for_you', {code: 'question_open', submit: 'no', reason: 'one question'}); assert.equal(f.row(two.id).state, 'left_for_you');
    const three = await started(f, 'three'); assert.equal((await f.ready(three.r)).ok, true);
    await f.restartServer(); closeOpenRuns(f.store, f.clock.t);
    for (let i = 0; i < 3; i++) { autoTick(f.store, f.clock.t); f.clock.t += 26 * MIN; assert.notEqual(f.row(three.id).state, 'scheduled'); }
  } finally { await f.close(); }
});
test('a hold that appears during a run: it waits in the queue, uses no try, and goes when the hold ends', async () => {
  const f = await autoFixture({mode: 'on', standing: true, runner: 'studio'});
  try {
    const a = await started(f, 'one'), b = await started(f, 'two');
    const sent = await f.ready(a.r); assert.equal(sent.ok, true, JSON.stringify(sent));
    const no = await f.ready(b.r); assert.deepEqual([no.ok, no.detail], [false, 'global_hold']);
    await f.report(b.r, 'left_for_you', {code: 'limit_reached', detail: 'global_hold', submit: 'no', reason: 'held'});
    assert.deepEqual([f.row(b.id).state, f.row(b.id).attempts], ['scheduled', 0]);
    assert.equal((await f.next(studio)).none, true); assert.match(f.row(b.id).reason, /paused until you check/);
    assert.equal((await f.receipt(a.id, sent)).status, 200); assert.equal((await f.next(studio)).jobId, b.id);
  } finally { await f.close(); }
});
test('over the company limit: no run is started for it, and it says why', async () => {
  const f = await autoFixture({mode: 'on', standing: true, runner: 'studio', companyCap: 1});
  try {
    const first = await started(f, 'one'); assert.equal((await f.receipt(first.id, await f.ready(first.r))).status, 200);
    const id = await f.add('one', gh('one-other-board', 2), 'Backend Engineer'); await f.act(id, 'schedule'); f.clock.t += 6 * MIN;
    assert.equal((await f.next(studio)).none, true); assert.equal(f.row(id).state, 'left_for_you'); assert.match(f.row(id).reason, /^Company limit:/);
  } finally { await f.close(); }
});
test('the confirmation email arriving twice records one submission, and never says Studio pressed', async () => {
  const f = await autoFixture();
  try {
    const id = await f.add('acme', gh('acme')); await f.act(id, 'schedule'); const r = await f.next(), a = await f.ready(r); await f.press(r, a.dispatchId);
    for (const mailId of ['m1', 'm2']) try { recordSubmission(f.store, id, {evidence: 'email', mailAt: f.clock.t + 1000, mailId}, () => f.clock.t); } catch (e: any) { assert.equal(e.statusCode, 409); }
    assert.equal((f.db.prepare("SELECT count(*) n FROM job_events WHERE kind='submitted'").get() as any).n, 1);
    assert.deepEqual([f.dispatch(a.dispatchId).state, f.run(r.runId).submit], ['confirmed', 'maybe']);
  } finally { await f.close(); }
});
test('two runs on one site: each run\'s own tab is found, also after its run page has closed', {timeout: 60000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exact-tab-')), ext = runnerExtension(join(dir, 'ext'), 1); // port 1: reaches no Studio
  writeFileSync(join(ext, 'sidepanel.html'), 'run page');
  const web = createServer((_, r) => r.end('<p>form</p>')).listen(0); await new Promise(r => web.once('listening', r));
  const c = await chromium.launchPersistentContext(join(dir, 'p'), {channel: 'chromium', headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`]});
  try {
    const ours = (w: {url(): string}) => w.url().endsWith('/background.js'), worker = c.serviceWorkers().find(ours) || await c.waitForEvent('serviceworker', ours);
    const at = `http://127.0.0.1:${(web.address() as AddressInfo).port}`, open = async (job: string) => { const page = await c.newPage(); await page.goto(`${at}/${job}`);
      const tab = await worker.evaluate((u: string) => (globalThis as any).chrome.tabs.query({}).then((t: any[]) => t.find(x => x.url === u).id), page.url());
      const run = await c.newPage(); await run.goto(worker.url().replace('background.js', `sidepanel.html?auto=${job}&tab=${tab}`)); return {page, run}; };
    const a = await open('a'), b = await open('b');
    assert.equal(await exactTab(c, 'a'), a.page); assert.equal(await exactTab(c, 'b'), b.page); assert.equal(await exactTab(c, 'other'), null);
    await a.run.close(); assert.equal(await exactTab(c, 'a'), a.page); await a.page.close(); assert.equal(await exactTab(c, 'a'), null);
  } finally { await c.close(); web.close(); rmSync(dir, {recursive: true, force: true}); }
});
