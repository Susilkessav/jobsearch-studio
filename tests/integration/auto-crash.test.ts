// Crash around Submit (1.14, docs/UNIVERSAL-APPLYING.md): the page, the browser and the server stop, one at a time,
// before and after each step of a submission. Once a run is armed it never goes back to the queue by itself, nothing is
// pressed again, and "no" is only ever the page's own word. Also pausing a platform, which stops a Submit not yet pressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {autoTick, retryAuto, testedSite} from '../../apps/server/src/auto.ts';
import {closeOpenRuns} from '../../apps/server/src/auto-dispatch.ts';
import {recordSubmission} from '../../apps/server/src/tracking.ts';
import {autoFixture, gh, type AutoFixture} from './auto-fixture.ts';

const MIN = 60000;
async function armed(f: AutoFixture, company = 'acme') {
  const id = await f.add(company, gh(company)); await f.act(id, 'schedule');
  const run = await f.next({runner: false}), a = await f.ready(run);
  assert.equal(a.ok, true, JSON.stringify(a));
  return {id, run, a, dispatchId: a.dispatchId as string};
}
// Whatever happens next (time, a restart, cleanup, an answered question, the approved resume coming and going), it
// must never be queued again by itself.
async function neverAgain(f: AutoFixture, id: string, say: string) {
  for (let i = 0; i < 4; i++) {
    f.clock.t += 26 * MIN; autoTick(f.store, f.clock.t); await f.restartServer(); closeOpenRuns(f.store, f.clock.t); autoTick(f.store, f.clock.t);
    f.db.prepare('UPDATE artifacts SET approved_at=NULL WHERE job_id=?').run(id); autoTick(f.store, f.clock.t);
    f.db.prepare('UPDATE artifacts SET approved_at=1 WHERE job_id=?').run(id); autoTick(f.store, f.clock.t);
    assert.notEqual(f.row(id).state, 'scheduled', say);
    assert.equal((await f.next()).none, true, say);
  }
  retryAuto(f.store, id, f.clock.t); autoTick(f.store, f.clock.t); // what answering its last question does (forms.ts)
  assert.notEqual(f.row(id).state, 'scheduled', `${say}: after answering a question`);
  assert.equal((await f.next()).none, true, say);
}

// Each point in the checklist: what happened before everything stopped, and what the record must then say.
const POINTS: {say: string; armed: boolean; pressOk?: boolean; after?: (f: AutoFixture, x: Awaited<ReturnType<typeof armed>>) => Promise<unknown>; dispatch?: string; end: [string, string]}[] = [
  {say: 'before the intent is saved', armed: false, end: ['interrupted', 'no']},
  {say: 'after the intent is saved, before the check before the press', armed: true, dispatch: 'unknown', end: ['submit_unknown', 'maybe']},
  {say: 'after the check, before or after the press, or before its reply', armed: true, pressOk: true, dispatch: 'unknown', end: ['submit_unknown', 'maybe']},
  // The code step waits past the two-minute confirmation time, under the same intent.
  {say: 'during the emailed code', armed: true, pressOk: true, after: async f => { f.clock.t += 4 * MIN; autoTick(f.store, f.clock.t); }, dispatch: 'unknown', end: ['submit_unknown', 'maybe']},
  {say: 'after the receipt, before the report', armed: true, pressOk: true, after: (f, x) => f.receipt(x.id, x.a), dispatch: 'confirmed', end: ['confirmed', 'maybe']},
  {say: 'after the press was reported, before the receipt', armed: true, pressOk: true, after: (f, x) => f.report(x.run, 'outcome_unknown', {dispatchId: x.dispatchId, submit: 'yes'}), dispatch: 'unknown', end: ['submit_unknown', 'yes']},
];
for (const p of POINTS) for (const stops of ['page or browser', 'server']) test(`stopped ${p.say} (${stops})`, async () => {
  const f = await autoFixture();
  try {
    if (!p.armed) {
      const id = await f.add('acme', gh('acme')); await f.act(id, 'schedule'); const run = await f.next();
      if (stops === 'server') { await f.restartServer(); closeOpenRuns(f.store, f.clock.t); assert.equal((await f.ready(run)).ok, false, 'never armed after a restart'); }
      f.clock.t += 26 * MIN; autoTick(f.store, f.clock.t);
      assert.deepEqual([f.run(run.runId).code, f.run(run.runId).submit], p.end);
      assert.equal(f.row(id).state, 'scheduled', 'never armed: tried again as before');
      assert.equal((f.db.prepare('SELECT count(*) n FROM auto_dispatches').get() as any).n, 0);
      return;
    }
    const x = await armed(f);
    if (p.pressOk) assert.deepEqual(await f.press(x.run, x.dispatchId), {status: 200, ok: true});
    await p.after?.(f, x);
    if (stops === 'server') {
      await f.restartServer(); closeOpenRuns(f.store, f.clock.t);
      const again = await f.press(x.run, x.dispatchId);
      assert.equal(again.ok, false, 'a clearance never outlives the server'); assert.ok(again.why && again.code);
    }
    await neverAgain(f, x.id, p.say);
    assert.deepEqual([f.run(x.run.runId).code, f.run(x.run.runId).submit], p.end);
    assert.equal(f.dispatch(x.dispatchId).state, p.dispatch);
    assert.equal((f.db.prepare('SELECT count(*) n FROM auto_dispatches').get() as any).n, 1, 'one intent');
    assert.equal((f.db.prepare('SELECT count(*) n FROM auto_runs').get() as any).n, 1, 'one run');
    // A late email proves it was sent, not who pressed.
    if (p.dispatch === 'unknown') {
      recordSubmission(f.store, x.id, {evidence: 'email', mailAt: f.clock.t, mailId: 'late'}, () => f.clock.t);
      assert.deepEqual([f.dispatch(x.dispatchId).state, f.row(x.id).state, f.run(x.run.runId).code, f.run(x.run.runId).submit], ['confirmed', 'submitted', 'confirmed', p.end[1]]);
    }
    // The page says it never pressed, too late: not accepted.
    assert.notDeepEqual([(await f.report(x.run, 'aborted', {dispatchId: x.dispatchId, submit: 'no'})).status, f.run(x.run.runId).submit], [200, 'no']);
  } finally { await f.close(); }
});

test('stopped before the press and said so, or you say it was not sent: only your own choice queues it again', async () => {
  for (const how of ['aborted', 'not sent'] as const) {
    const f = await autoFixture();
    try {
      const x = await armed(f);
      if (how === 'aborted') assert.equal((await f.report(x.run, 'aborted', {dispatchId: x.dispatchId, submit: 'no', code: 'page_invalid', reason: 'a field is invalid'})).status, 200);
      else { f.clock.t += 3 * MIN; autoTick(f.store, f.clock.t); assert.equal((await f.post(`/jobs/${x.id}/auto/not-submitted`, {dispatchId: x.dispatchId}, {})).status, 200); }
      await neverAgain(f, x.id, how);
      assert.equal((await f.act(x.id, 'retry')).state, 'scheduled', 'you choose to run it again');
      assert.equal((await f.next()).jobId, x.id);
    } finally { await f.close(); }
  }
});

test('cleaning up a run stuck as running never requeues one that was armed, however its dispatch ended', async () => {
  for (const state of ['aborted', 'confirmed', 'reported']) {
    const f = await autoFixture();
    try {
      const x = await armed(f);
      f.db.prepare('UPDATE auto_dispatches SET state=? WHERE id=?').run(state, x.dispatchId); // the row is still running
      f.db.prepare("DELETE FROM auto_runs").run(); // as an older version's run: only its dispatch shows it was armed
      f.db.prepare("DELETE FROM job_events WHERE kind='auto_armed'").run();
      f.db.prepare('UPDATE artifacts SET approved_at=NULL').run();
      f.clock.t += 26 * MIN; autoTick(f.store, f.clock.t);
      f.db.prepare('UPDATE artifacts SET approved_at=1').run(); autoTick(f.store, f.clock.t);
      assert.equal(f.row(x.id).state, 'left_for_you', state); assert.match(f.row(x.id).reason, /Submit/);
    } finally { await f.close(); }
  }
});

test('a submission armed before this update needs your choice too; a choice you made after it still counts', async () => {
  const f = await autoFixture();
  try {
    const id = await f.add('acme', gh('acme')); await f.act(id, 'schedule');
    f.db.prepare("UPDATE auto_apply SET state='left_for_you' WHERE job_id=?").run(id);
    // Armed by the older version, with no event and no record; you said it wasn't sent.
    f.db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('old',?,?,'aborted',?)").run(id, gh('acme'), Date.now() + 5);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(retryAuto(f.store, id, f.clock.t), false, 'answering a question is not your choice');
    assert.equal((await f.act(id, 'schedule')).state, 'scheduled'); autoTick(f.store, f.clock.t);
    assert.equal(f.row(id).state, 'scheduled');
  } finally { await f.close(); }
});

test('two browsers: one run, one intent, one press', async () => {
  const f = await autoFixture();
  try {
    const id = await f.add('acme', gh('acme')); await f.act(id, 'schedule');
    const [a, b] = await Promise.all([f.next(), f.next()]), run = a.jobId ? a : b;
    assert.deepEqual([!!a.jobId, !!b.jobId].sort(), [false, true]);
    const other = {...run, runId: 'someone-else'};
    assert.equal((await f.ready(other)).ok, false, 'another run id is never armed');
    const x = await f.ready(run); assert.equal(x.ok, true, JSON.stringify(x));
    assert.equal((await f.ready(run)).ok, false, 'armed once');
    assert.equal((await f.press(other, x.dispatchId)).ok, false);
    const both = await Promise.all([f.press(run, x.dispatchId), f.press(run, x.dispatchId)]);
    assert.ok(both.filter(r => r.ok).length <= 1, 'cleared to press at most once');
    assert.equal((await f.press(run, x.dispatchId)).ok, false);
    assert.equal((await f.post(`/auto/${id}/press`, {dispatchId: x.dispatchId, runId: run.runId}, {})).status, 403, 'only the extension');
  } finally { await f.close(); }
});

test('you can pause any platform; before the press it stops it, and what was sent stays as it was', async () => {
  const f = await autoFixture();
  const trust = (site: string, action: string, headers: object = {}) => f.post(`/auto/trust/${encodeURIComponent(site)}`, {action}, headers);
  try {
    assert.ok((await f.get('/auto/trust')).submits.includes('Greenhouse'), 'a built-in platform can be paused too');
    assert.equal((await trust('Greenhouse', 'pause', {origin: 'chrome-extension://abc'})).status, 403);
    const x = await armed(f);
    assert.equal((await trust('Greenhouse', 'pause')).status, 200);
    const t = await f.get('/auto/trust');
    assert.deepEqual([t.paused[0].site, t.submits.includes('Greenhouse')], ['Greenhouse', false]);
    const p = await f.press(x.run, x.dispatchId);
    assert.deepEqual([p.ok, p.code], [false, 'site_paused']); assert.match(p.why, /paused/);
    await trust('Greenhouse', 'resume');
    assert.equal((await f.press(x.run, x.dispatchId)).ok, false, 'a refusal is final: it needs a new check');
    assert.equal((await f.report(x.run, 'aborted', {dispatchId: x.dispatchId, submit: 'no', code: p.code, reason: p.why})).status, 200);
    assert.deepEqual([f.run(x.run.runId).code, f.run(x.run.runId).submit], ['site_paused', 'no']);
    // Paused before the check; and after one was sent.
    const y = await f.add('beta', gh('beta')); await f.act(y, 'schedule'); const run = await f.next();
    await trust('Greenhouse', 'pause');
    const r = await f.ready(run); assert.deepEqual([r.ok, r.code], [false, 'site_paused']);
    await trust('Greenhouse', 'resume'); await f.report(run, 'left_for_you');
    const z = await armed(f, 'gamma'); await f.press(z.run, z.dispatchId); await f.receipt(z.id, z.a);
    const before = [f.dispatch(z.dispatchId), f.run(z.run.runId), f.row(z.id)];
    await trust('Greenhouse', 'pause'); autoTick(f.store, f.clock.t);
    assert.deepEqual([f.dispatch(z.dispatchId), f.run(z.run.runId), f.row(z.id)], before);
    // A platform you paused yourself reads as paused, not as one to trust again; others too.
    assert.equal(testedSite(gh('gamma')), false);
    await trust('Ashby', 'pause'); assert.equal((await f.get('/auto/trust')).paused.length, 2);
  } finally { await f.post('/auto/trust/Greenhouse', {action: 'resume'}, {}); await f.post('/auto/trust/Ashby', {action: 'resume'}, {}); await f.close(); }
});

test('Off stops a Submit that was cleared but not pressed yet, and so does the 15-second limit', async () => {
  const f = await autoFixture();
  try {
    let x = await armed(f);
    await f.put({mode: 'off'});
    let p = await f.press(x.run, x.dispatchId); assert.deepEqual([p.ok, p.code], [false, 'interrupted']);
    await f.report(x.run, 'aborted', {dispatchId: x.dispatchId, submit: 'no', code: p.code, reason: p.why});
    await f.put({mode: 'on'});
    x = await armed(f, 'beta'); f.clock.t += 15000;
    p = await f.press(x.run, x.dispatchId); assert.deepEqual([p.ok, p.code], [false, 'interrupted']); assert.match(p.why, /15-second/);
  } finally { await f.close(); }
});
