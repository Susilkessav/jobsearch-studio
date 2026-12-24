// One handoff when a run stops (docs/UNIVERSAL-APPLYING.md §4.6 and §8's handoff tests): why, the one thing to do, every
// question known, Show me only on the very page it stopped on, and Continue only when nothing may have been sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {chromium} from 'playwright';
import {form, gh, world} from './panel-fixture.ts';
import {autoFixture, gh as posting} from './auto-fixture.ts';
import {handoffOf} from '../../apps/server/src/handoff.ts';
import {EXACT, NEXT, nextOf} from '../../apps/server/src/auto-dispatch.ts';
import {applicationStates} from '../../apps/server/src/application-state.ts';
import {managedExtensionVersion} from '../../apps/server/src/auto.ts';
import {DETAILS, RUN_CODES, type RunCode} from '../../packages/contracts/src/run-codes.ts';

const studio = {runner: true, version: managedExtensionVersion, contract: 2};

test('Every stop has one next action; a refusal, another job and a possible submission have no Continue', async () => {
  for (const code of RUN_CODES) { const n = NEXT[code]; assert.ok(n?.say, code); if (['identity_conflict', 'already_applied', 'already_claimed', 'submit_unknown', 'confirmed'].includes(code)) assert.equal(n.again, false, code); }
  for (const d of Object.keys(EXACT)) assert.ok(Object.hasOwn(DETAILS, d), d);
  const at = Date.now(), refused = {code: 'wall' as RunCode, detail: 'site_refused', ended_at: at, posting_key: 'a'};
  assert.deepEqual([nextOf(refused, 'a', at).again, nextOf(refused, 'a', at + 25 * 3600000).again], [false, true], 'left alone for a day');
  const other = {code: 'identity_conflict' as RunCode, detail: null, ended_at: at, posting_key: 'a'};
  assert.deepEqual([nextOf(other, 'a').again, nextOf(other, 'b').again], [false, true], 'only a changed link opens it again');

  const f = await autoFixture();
  const stop = async (name: string, code: string, more: object = {}) => { const id = await f.add(name, posting(name.toLowerCase())); await f.act(id, 'schedule'); f.clock.t += 6 * 60000;
    const run = await f.next(); assert.equal(run.jobId, id); const r = await f.report(run, 'left_for_you', {code, submit: 'no', reason: `Stopped: ${name}`, ...more}); assert.equal(r.status, 200, JSON.stringify(r)); return {id, run}; };
  const say = (id: string) => applicationStates(f.store, f.store.jobs([id])).get(id)!.next;
  try {
    const wall = await stop('Alpha', 'wall', {detail: 'captcha'}); let h = (await handoffOf(f.store, wall.id))!;
    assert.deepEqual([h.next, h.show, h.chrome, h.again, h.code, h.detail, h.runId], ['page', true, false, true, 'wall', 'captcha', wall.run.runId]);
    assert.equal(say(wall.id).say, `${h.say}.`, 'the same words on every screen');
    const wrong = await stop('Beta', 'identity_conflict'); h = (await handoffOf(f.store, wrong.id))!;
    assert.deepEqual([h.show, h.chrome, h.again, h.then, say(wrong.id).again], [false, false, false, '', false], "another job's page is never shown as this one's");
    // Something newer than the run stopped it: the old run doesn't explain it.
    f.db.prepare("UPDATE auto_apply SET updated_at=updated_at+60000,reason='You marked it a duplicate' WHERE job_id=?").run(wall.id);
    assert.equal(await handoffOf(f.store, wall.id), null); assert.equal(say(wall.id).say, 'You marked it a duplicate');
    // A restart loses nothing: it is worked out from the record.
    await f.restartServer(); assert.equal((await handoffOf(f.store, wrong.id))!.code, 'identity_conflict');

    // Submit may have been pressed: only "was it sent?". "It wasn't sent" never starts anything.
    const id = await f.add('Gamma', posting('gamma')); await f.act(id, 'schedule'); f.clock.t += 6 * 60000;
    const run = await f.next(), armed = await f.ready(run); assert.equal(armed.ok, true, JSON.stringify(armed)); await f.press(run, armed.dispatchId);
    await f.report(run, 'outcome_unknown', {dispatchId: armed.dispatchId, submit: 'maybe', reason: 'No confirmation page'}); h = (await handoffOf(f.store, id))!;
    assert.deepEqual([h.next, h.show, h.chrome, h.again, h.questions], ['sent', false, false, false, []]);
    assert.equal((await f.act(id, 'retry')).status, 409);
    const no = await f.post(`/jobs/${id}/auto/not-submitted`, {dispatchId: armed.dispatchId}, {'content-type': 'application/json'}); assert.equal(no.status, 200, JSON.stringify(no));
    assert.equal(f.row(id).state, 'left_for_you'); assert.equal((await f.next()).none, true, 'nothing runs by itself');
    h = (await handoffOf(f.store, id))!; assert.match(h.say, /You said it wasn’t sent/);
  } finally { await f.close(); }
});

test('Open in my Chrome: only your Chrome takes it, once, and it can never submit by itself', async () => {
  const f = await autoFixture({mode: 'on', standing: true, runner: 'studio'});
  try {
    const id = await f.add('Acme', posting('acme')); await f.act(id, 'schedule'); f.clock.t += 6 * 60000;
    const first = await f.next(studio); assert.equal(first.jobId, id); assert.ok(first.grant);
    await f.report(first, 'left_for_you', {code: 'wall', detail: 'captcha', submit: 'no', reason: 'A CAPTCHA'});
    let h = (await handoffOf(f.store, id))!; assert.deepEqual([h.browser, h.show, h.chrome], ['studio', false, true]);
    assert.equal((await f.act(id, 'retry', {chrome: true})).status, 200); await f.act(id, 'retry', {chrome: true}); // pressed twice
    f.db.prepare('UPDATE auto_apply SET due_at=? WHERE job_id=?').run(f.clock.t - 13 * 3600000, id); assert.equal((await f.next(studio)).none, true, "however long it waits, not Studio's browser");
    const mine = await f.next(); assert.equal(mine.jobId, id); assert.equal(mine.grant, null);
    assert.equal((await f.next()).none, true, 'one run'); assert.equal((f.db.prepare('SELECT count(*) n FROM auto_runs').get() as any).n, 2);
    const asked = await f.ready(mine); assert.equal(asked.ok, false); assert.match(asked.why.join(), /you press Submit there/); assert.equal(asked.code, 'site_untrusted');
    await f.report(mine, 'would_submit', {code: 'site_untrusted', submit: 'no'});
    // Running it again without "in my Chrome" gives it back to the usual browser.
    f.clock.t += 6 * 60000; await f.act(id, 'retry'); assert.ok((await f.next(studio)).grant);
  } finally { await f.close(); }
});

// background.js itself, on a made-up Chrome: what it brings forward, and what it refuses to.
async function showMe(change: (c: any) => void, from = 'http://127.0.0.1:4328/') {
  const c: any = {local: {'held-j1': {tabId: 7, url: 'https://x.test/apply', documentId: 'doc-1', runId: 'r1'}}, tab: {id: 7, windowId: 1, url: 'https://x.test/apply'}, doc: 'doc-1', run: 'r1', front: [] as number[], ran: 0};
  change(c); const listeners: any[] = [], none = new Proxy({}, {get: () => () => {}});
  const chrome = {storage: {local: {get: async () => c.local, set: async () => {}, remove: async (k: string) => { delete c.local[k]; }}, session: {get: async () => ({}), set: async () => {}}},
    tabs: {get: async () => { if (!c.tab) throw new Error('No tab'); return c.tab; }, update: async (id: number) => { c.front.push(id); }, onActivated: none, onUpdated: none, onRemoved: none, query: async () => []},
    windows: {update: async () => {}}, scripting: {executeScript: async () => { c.ran++; return [{documentId: c.doc, result: c.tab.url}]; }},
    runtime: {onMessage: {addListener: (f: any) => listeners.push(f)}, onInstalled: none, onStartup: none, getManifest: () => ({version: '1'}), getURL: (x: string) => x}, alarms: {create() {}, onAlarm: none}, sidePanel: {setPanelBehavior: async () => {}}, commands: {onCommand: none}, action: none};
  vm.runInNewContext(readFileSync('extension/background.js', 'utf8'), {chrome, console, URL, setTimeout, clearTimeout, setInterval: () => 0, fetch: async () => { throw new Error('off'); }, AbortSignal});
  const ok = await new Promise(done => { let used = false; for (const l of listeners) if (l({studioShow: {jobId: 'j1', runId: c.run, field: 'email'}}, {frameId: 0, url: from}, (r: any) => { used = true; done(r.ok); }) === true) used = true; if (!used) done('ignored'); });
  return {ok, front: c.front, held: !!c.local['held-j1']};
}
test('Show me brings forward only the very page the run stopped on', async () => {
  assert.deepEqual(await showMe(() => {}), {ok: true, front: [7], held: true});
  for (const [why, change] of Object.entries({
    'the tab shows another posting': (c: any) => { c.tab.url = 'https://x.test/other'; }, 'it was reloaded, or Chrome reused its number': (c: any) => { c.doc = 'doc-2'; },
    'the tab closed': (c: any) => { c.tab = null; }, 'a later run took over': (c: any) => { c.run = 'r2'; }})) {
    const r = await showMe(change); assert.deepEqual([r.ok, r.front], [false, []], why); }
  assert.deepEqual((await showMe(() => {}, 'https://evil.test/')).front, [], 'only Studio may ask');
});

test('A stopped run keeps which page it was, and nothing typed on it', async () => {
  const url = gh('acme'), b = await chromium.launch(), w = await world(b, {pages: {[url]: form({extra: '<label for="q1">Why this team?</label><input id="q1" required>'})}});
  try {
    const id = await w.add('Acme', url); await w.schedule(id); const p = await w.finish((await w.look())!);
    const held = (await p.evaluate(() => (window as any).chrome.storage.local.get(null)))[`held-${id}`];
    assert.deepEqual(Object.keys(held).sort(), ['at', 'documentId', 'runId', 'tabId', 'url']); assert.equal(held.url, url); assert.equal(held.runId, w.run(id).id);
    const {handoff: h} = (await w.ask('GET', `/jobs/${id}/handoff`)).body;
    assert.deepEqual([h.code, h.next, h.show, w.submits], ['question_open', 'answer', true, 0]); assert.match(JSON.stringify(h.questions), /Why this team/);
    assert.equal((await w.ask('GET', '/jobs/nope/handoff')).status, 404);
  } finally { await w.close(); await b.close(); }
});
