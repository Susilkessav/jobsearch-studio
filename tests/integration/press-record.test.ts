// What is kept about Submit after /press says it may go ahead (safety review). That permission is saved before the
// reply, so from then on only the page's exact "I stopped before the press" is a No. A later Yes or Maybe from that run
// always counts: it reopens what was closed and stops everything else for the posting. All through the real routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {autoTick, retryAuto} from '../../apps/server/src/auto.ts';
import {closeOpenRuns} from '../../apps/server/src/auto-dispatch.ts';
import {recordSubmission} from '../../apps/server/src/tracking.ts';
import {autoFixture, gh, type AutoFixture} from './auto-fixture.ts';

const MIN = 60000, stopped = {submit: 'no', stopped: 'before_press'};
async function arm(f: AutoFixture, id?: string) {
  id ??= await f.add('Acme', gh('acme')); await f.act(id, 'schedule');
  const run = await f.next(), a = await f.ready(run); assert.equal(a.ok, true, JSON.stringify(a));
  return {id, run, d: a.dispatchId as string, a};
}
async function press(f: AutoFixture, x: {run: any; d: string}) { assert.deepEqual(await f.press(x.run, x.d), {status: 200, ok: true}); }
const kept = (f: AutoFixture, x: {run: any; d: string}) => [f.run(x.run.runId).submit, f.dispatch(x.d).state];

test('once /press allowed it, No needs this dispatch and the page saying it stopped before the press', async () => {
  for (const restart of [false, true]) for (const [say, body, want] of [
    ['no dispatch', (d: string) => ({...stopped}), 'maybe'], ['no signal', (d: string) => ({dispatchId: d, submit: 'no'}), 'maybe'],
    ['both', (d: string) => ({dispatchId: d, ...stopped}), 'no'],
  ] as const) {
    const f = await autoFixture();
    try {
      const x = await arm(f); await press(f, x);
      assert.ok(f.run(x.run.runId).press_allowed_at, 'saved before the reply');
      if (restart) { await f.restartServer(); closeOpenRuns(f.store, f.clock.t); }
      const r = await f.report(x.run, 'aborted', body(x.d));
      assert.deepEqual([r.status, r.submit, ...kept(f, x)], [200, want, want, want === 'no' ? 'aborted' : 'unknown'], `${say}, restart ${restart}`);
      if (want === 'maybe') assert.equal((await f.act(x.id, 'retry')).status, 409);
    } finally { await f.close(); }
  }
  const f = await autoFixture();
  try {
    const x = await arm(f); await press(f, x);
    assert.equal((await f.report(x.run, 'aborted', {dispatchId: 'another', ...stopped})).status, 409);
    assert.deepEqual(kept(f, x), [null, 'pending']);
  } finally { await f.close(); }
  // Refused by /press: it was never allowed, so the page's No is enough (its reply may name no dispatch).
  const g = await autoFixture();
  try {
    const x = await arm(g); await g.put({mode: 'off'}); assert.equal((await g.press(x.run, x.d)).ok, false);
    assert.equal(g.run(x.run.runId).press_allowed_at, null);
    assert.equal((await g.report(x.run, 'aborted', {submit: 'no'})).submit, 'no');
  } finally { await g.close(); }
});

test('a later Yes or Maybe reopens it and stops a requeued or running run', async () => {
  for (const said of ['yes', 'maybe'] as const) for (const then of ['nothing', 'queued', 'running'] as const) for (const named of [true, false]) {
    const f = await autoFixture();
    try {
      const x = await arm(f); await f.report(x.run, 'aborted', {dispatchId: x.d, submit: 'no'});
      assert.deepEqual(kept(f, x), ['no', 'aborted']);
      if (then !== 'nothing') assert.equal((await f.act(x.id, 'retry')).state, 'scheduled');
      const second = then === 'running' ? await f.next() : null; f.clock.t += 1000;
      const r = await f.report(x.run, 'outcome_unknown', {...(named ? {dispatchId: x.d} : {}), submit: said}), say = `${said} ${then} ${named}`;
      assert.deepEqual([r.status, r.submit, ...kept(f, x), f.row(x.id).state], [200, said, said, 'unknown', 'left_for_you'], say);
      if (second) { assert.equal((await f.ready(second)).ok, false, say); assert.ok(f.run(second.runId).ended_at, say); }
      f.clock.t += 30 * MIN; assert.equal((await f.next()).none, true, say);
      assert.equal(retryAuto(f.store, x.id, f.clock.t), false); assert.equal((await f.act(x.id, 'schedule')).status, 409);
      assert.equal((await f.report(x.run, 'aborted', {dispatchId: x.d, ...stopped})).status, 409, 'and no No after it');
      assert.equal(kept(f, x)[0], said);
    } finally { await f.close(); }
  }
});

test('a Yes or Maybe counts whatever else that report says, and from a run never armed', async () => {
  for (const outcome of ['aborted', 'left_for_you', 'would_submit', 'submitted', 'outcome_unknown']) for (const said of ['yes', 'maybe']) {
    const f = await autoFixture();
    try {
      const x = await arm(f); await press(f, x);
      assert.equal((await f.report(x.run, outcome, {dispatchId: x.d, submit: said})).submit, said, outcome);
      assert.deepEqual(kept(f, x), [said, 'unknown'], outcome);
      // An unresolved press holds automatic delivery. A fill-only run can still report a possibly lost press.
      await f.put({mode: 'trial'});
      const id = await f.add('Beta', gh('beta')); await f.act(id, 'schedule'); const run = await f.next();
      await f.report(run, 'left_for_you', {submit: 'no', code: 'wall', reason: 'x'});
      assert.equal((await f.report(run, outcome, {submit: said})).submit, said, `never armed, late: ${outcome}`);
      assert.equal(f.run(run.runId).submit, said); assert.equal(f.dispatch(f.run(run.runId).dispatch_id).state, 'unknown');
      assert.equal((await f.act(id, 'retry')).status, 409);
      assert.equal((await f.post(`/jobs/${id}/auto/not-submitted`, {dispatchId: f.run(run.runId).dispatch_id}, {})).status, 200, 'you can settle it');
    } finally { await f.close(); }
  }
});

test('a second run already armed: both records are kept, it is flagged, and nothing more is pressed', async () => {
  for (const pressed of [false, true]) {
    const f = await autoFixture();
    try {
      const x = await arm(f); await f.report(x.run, 'aborted', {dispatchId: x.d, submit: 'no'});
      f.clock.t += 6 * MIN; const y = await arm(f, x.id); if (pressed) await press(f, y);
      const r = await f.report(x.run, 'outcome_unknown', {dispatchId: x.d, submit: 'yes'});
      assert.deepEqual([r.status, r.submit, r.conflict, kept(f, x)[0]], [200, 'yes', true, 'yes']);
      assert.ok(f.db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='double_submit_risk'").get(x.id));
      assert.match(f.row(x.id).reason, /may have been sent twice/);
      assert.match((await f.get(`/jobs/${x.id}/auto/run`)).warning, /may have been sent twice/);
      if (!pressed) { const p = await f.press(y.run, y.d); assert.deepEqual([p.ok, p.code], [false, 'already_applied']); }
      // The second is settled: the first now waits for you, through a restart too.
      await f.restartServer();
      if (pressed) { assert.equal((await f.receipt(x.id, y.a)).status, 200); assert.equal(f.dispatch(y.d).state, 'confirmed'); }
      else assert.equal((await f.report(y.run, 'aborted', {dispatchId: y.d, ...stopped})).submit, 'no');
      assert.deepEqual(kept(f, x), ['yes', 'unknown']);
      assert.equal((await f.act(x.id, 'retry')).status, 409); assert.equal((await f.next()).none, true);
      if (pressed) { // and the first was sent too: recorded as a second application, not refused
        assert.equal((await f.post(`/jobs/${x.id}/submitted`, {evidence: 'user_report'}, {})).status, 200);
        assert.equal(f.dispatch(x.d).state, 'reported'); assert.ok(f.db.prepare("SELECT 1 FROM job_events WHERE kind='applied_twice'").get());
        assert.equal((f.db.prepare("SELECT count(*) n FROM job_events WHERE kind='submitted'").get() as any).n, 1);
      }
    } finally { await f.close(); }
  }
});

test('"It wasn\'t sent", then a confirmation, an email or a new Yes: the records agree', async () => {
  for (const how of ['page', 'email', 'yes'] as const) {
    const f = await autoFixture();
    try {
      const x = await arm(f); await press(f, x); await f.report(x.run, 'outcome_unknown', {dispatchId: x.d, submit: 'maybe'});
      assert.equal((await f.post(`/jobs/${x.id}/auto/not-submitted`, {dispatchId: x.d}, {})).status, 200);
      assert.equal(kept(f, x)[1], 'aborted');
      assert.equal((await f.report(x.run, 'outcome_unknown', {dispatchId: x.d, submit: 'maybe'})).status, 200, 'a repeat you already judged');
      assert.equal(kept(f, x)[1], 'aborted');
      if (how === 'yes') { await f.report(x.run, 'outcome_unknown', {dispatchId: x.d, submit: 'yes'}); assert.deepEqual(kept(f, x), ['yes', 'unknown']); continue; }
      if (how === 'page') assert.equal((await f.receipt(x.id, x.a)).status, 200);
      else recordSubmission(f.store, x.id, {evidence: 'email', mailAt: f.clock.t + MIN, mailId: 'm'}, () => f.clock.t + MIN);
      autoTick(f.store, f.clock.t);
      assert.deepEqual([...kept(f, x), f.run(x.run.runId).code, f.row(x.id).state], ['maybe', 'confirmed', 'confirmed', 'submitted'], how);
    } finally { await f.close(); }
  }
});

test('any settings change between the two checks needs a new check, even when changed back', async () => {
  const site = (f: AutoFixture, action: string) => f.post('/auto/trust/Greenhouse', {action}, {});
  for (const [say, go] of [['off and on', async (f: AutoFixture) => { await f.put({mode: 'off'}); await f.put({mode: 'on'}); }],
    ['paused and resumed', async (f: AutoFixture) => { await site(f, 'pause'); await site(f, 'resume'); }],
    ['standing off and on', async (f: AutoFixture) => { await f.put({standing: false}); await f.put({standing: true}); }],
    ['the clock went back', async (f: AutoFixture) => { f.clock.t -= 60 * MIN; }]] as const) {
    const f = await autoFixture();
    try {
      const x = await arm(f); await go(f);
      const p = await f.press(x.run, x.d); assert.deepEqual([p.ok, p.code, f.run(x.run.runId).press_allowed_at], [false, 'interrupted', null], say);
    } finally { await site(f, 'resume'); await f.close(); }
  }
});

test('the queue itself refuses a job that needs your choice, whichever step asks', async () => {
  const f = await autoFixture();
  try {
    const id = await f.add('Acme', gh('acme')); await f.act(id, 'add'); f.store.event(id, 'reapply', {});
    // A run that crashed before arming, whose job needs your choice by then: cleanup's own requeue goes through the guard.
    f.db.prepare("UPDATE auto_apply SET state='running',lease_until=? WHERE job_id=?").run(f.clock.t - 1, id);
    autoTick(f.store, f.clock.t); assert.equal(f.row(id).state, 'left_for_you');
  } finally { await f.close(); }
});
