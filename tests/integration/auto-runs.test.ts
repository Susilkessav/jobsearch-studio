// Run records (1.12, docs/UNIVERSAL-APPLYING.md): a run is on record before its page opens and gets exactly one ending,
// however it ends, saying whether Submit was pressed: no, maybe or yes. Only the page can say No after arming or Yes; a
// missing reply, a confirmation and an email never do. No values from the form are kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import {autoTick, retryAuto} from '../../apps/server/src/auto.ts';
import {recordSubmission} from '../../apps/server/src/tracking.ts';
import {startRunner} from '../../apps/server/src/runner.ts';
import {undoSubmission} from '../../apps/server/src/mail.ts';
import {autoFixture, gh, type AutoFixture} from './auto-fixture.ts';

const MIN = 60000;
let n = 0;
async function start(f: AutoFixture) { const c = `co${++n}`, id = await f.add(c, gh(c)); await f.act(id, 'schedule'); const run = await f.next({version: '9.9.9'}); assert.equal(run.jobId, id); return run; }
async function arm(f: AutoFixture) { const run = await start(f), armed = await f.ready(run); assert.equal(armed.ok, true, JSON.stringify(armed)); return {run, armed}; }
const end = (f: AutoFixture, run: any) => { const r = f.run(run.runId); return [r.ended_at !== null, r.code, r.submit]; };

test('the global submission hold and daily cap leave automatic candidates queued while other fills can start', async () => {
  const f = await autoFixture({mode: 'on', standing: true, cap: 1});
  try {
    const {run, armed} = await arm(f);
    const queued = await f.add('Next employer', gh('next-employer'));
    assert.equal((await f.act(queued, 'schedule')).status, 200);
    assert.equal((await f.next()).none, true, 'pending confirmation holds the next automatic run');
    assert.equal(f.row(queued).state, 'scheduled');
    assert.equal((await f.receipt(run.jobId, armed)).status, 200);
    assert.equal((await f.next()).none, true, 'the confirmed dispatch still counts toward the daily cap');
    assert.equal(f.row(queued).state, 'scheduled');
    const manual = await f.add('Manual employer', 'https://jobs.lever.co/manual-employer/3f451587-5ce2-4e98-9d75-70b412f55157');
    assert.equal((await f.act(manual, 'schedule')).status, 200);
    const prep = await f.next();
    assert.deepEqual([prep.jobId, prep.grant], [manual, null]);
    await f.put({mode: 'trial'});
    const trial = await f.next();
    assert.deepEqual([trial.jobId, trial.grant], [queued, null]);
  } finally { await f.close(); }
});

test('a run is on record before its page opens', async () => {
  const f = await autoFixture();
  try {
    const run = await start(f), r = f.run(run.runId);
    assert.equal(run.contract, 2);
    assert.deepEqual([r.job_id, r.browser, r.ext_version, r.started_at, r.ended_at, r.submit, r.dispatch_id], [run.jobId, 'chrome', '9.9.9', f.clock.t, null, null, null]);
    assert.ok(r.posting_key.includes(run.url.split('/')[3]), r.posting_key);
  } finally { await f.close(); }
});

test('endings the page reports before anything is armed: Submit is No', async () => {
  const f = await autoFixture({mode: 'trial'});
  try {
    // Trial: the check's own reason is the code, whether or not the extension sends one.
    let run = await start(f); const r = await f.ready(run);
    assert.equal(r.ok, false); assert.equal(r.code, 'trial'); assert.equal(r.reviewAvailable, true);
    await f.report(run, 'would_submit', {reason: 'Form checked.'});
    assert.deepEqual(end(f, run), [true, 'trial', 'no']); assert.equal(f.row(run.jobId).state, 'would_submit');
    const shown = (await f.get(`/jobs/${run.jobId}/auto/run`)).last; // the job page shows it
    assert.deepEqual([shown.id, shown.code, shown.submit], [run.runId, 'trial', 'no']);
    // The code the page sends is kept; background.js stopping before the page opens is an ending too, with no check run.
    run = await start(f); await f.report(run, 'left_for_you', {code: 'form_not_found', reason: 'No supported application form'});
    assert.deepEqual(end(f, run), [true, 'form_not_found', 'no']);
    // An old extension sends no runId and no code: it still ends its run.
    run = await start(f); assert.equal((await f.report({jobId: run.jobId}, 'left_for_you', {reason: "Chrome hasn't allowed the extension on this site"})).status, 200);
    assert.deepEqual(end(f, run), [true, 'other', 'no']); assert.match(f.run(run.runId).reason, /hasn't allowed/);
    // "other" always has a reason, and a page can't claim what only Studio's records show.
    run = await start(f); await f.report(run, 'left_for_you', {code: 'confirmed'});
    assert.equal(end(f, run)[1], 'other'); assert.ok(f.run(run.runId).reason);
  } finally { await f.close(); }
});

test('after arming, No needs the page to say it stopped before the press; anything else is Maybe, or Yes when it pressed', async () => {
  const f = await autoFixture();
  try {
    let {run, armed} = await arm(f);
    assert.equal(f.run(run.runId).dispatch_id, armed.dispatchId);
    // Stopped before the press, said without its submit value (an old extension): not accepted as No.
    assert.equal((await f.report(run, 'aborted', {dispatchId: armed.dispatchId})).status, 409);
    assert.equal(f.dispatch(armed.dispatchId).state, 'pending');
    assert.equal((await f.report(run, 'aborted', {dispatchId: armed.dispatchId, submit: 'no', code: 'page_invalid', reason: 'Not submitted: a field is invalid.'})).status, 200);
    assert.deepEqual(end(f, run), [true, 'page_invalid', 'no']);
    // Since a "maybe" is never dropped, whatever outcome it comes with (it was refused, then a "no" could follow).
    ({run, armed} = await arm(f));
    assert.equal((await f.report(run, 'aborted', {dispatchId: armed.dispatchId, submit: 'maybe'})).submit, 'maybe');
    assert.deepEqual([f.dispatch(armed.dispatchId).state, ...end(f, run)], ['unknown', true, 'submit_unknown', 'maybe']);
    await f.post(`/jobs/${run.jobId}/auto/not-submitted`, {dispatchId: armed.dispatchId}, {});

    for (const [submit, stored] of [[undefined, 'maybe'], ['no', 'maybe'], ['maybe', 'maybe'], ['yes', 'yes']]) {
      ({run, armed} = await arm(f));
      assert.equal((await f.report(run, 'outcome_unknown', {dispatchId: armed.dispatchId, ...(submit ? {submit} : {}), reason: 'No confirmation arrived.'})).status, 200);
      assert.deepEqual(end(f, run), [true, 'submit_unknown', stored], `said ${submit}`);
      assert.equal((await f.report(run, 'aborted', {dispatchId: armed.dispatchId, submit: 'no'})).status, 409, 'too late to say it was never pressed');
      // You say it wasn't sent: that frees the other applications, but it isn't the page saying so.
      assert.equal((await f.post(`/jobs/${run.jobId}/auto/not-submitted`, {dispatchId: armed.dispatchId}, {})).status, 200);
      assert.deepEqual(end(f, run), [true, 'submit_unknown', stored]);
      assert.equal(f.row(run.jobId).state, 'left_for_you');
    }
  } finally { await f.close(); }
});

test('the check\'s reply was lost: the page says it never pressed, whether or not Studio had armed it', async () => {
  const f = await autoFixture();
  try {
    const {run, armed} = await arm(f);
    assert.equal((await f.report(run, 'left_for_you', {submit: 'no'})).status, 409, 'an armed run is never ended as a plain stop');
    assert.equal((await f.report(run, 'aborted', {submit: 'no', code: 'interrupted', reason: 'No reply from the check.'})).status, 200);
    assert.deepEqual([f.dispatch(armed.dispatchId).state, ...end(f, run)], ['aborted', true, 'interrupted', 'no']);
    const never = await start(f);
    assert.equal((await f.report(never, 'aborted', {submit: 'no', code: 'interrupted', reason: 'No reply from the check.'})).status, 200);
    assert.deepEqual([f.row(never.jobId).state, ...end(f, never)], ['left_for_you', true, 'interrupted', 'no']);
  } finally { await f.close(); }
});

test('a confirmation, an email and your own report end the run but never turn Maybe into Yes; the page\'s word does', async () => {
  const f = await autoFixture();
  try {
    // Confirmed, then the page reports that it pressed.
    let {run, armed} = await arm(f);
    assert.equal((await f.receipt(run.jobId, armed)).status, 200);
    assert.deepEqual(end(f, run), [true, 'confirmed', 'maybe'], 'the confirmation alone: Maybe');
    const ended = f.run(run.runId).ended_at; f.clock.t += 1000;
    assert.equal((await f.report(run, 'submitted', {dispatchId: armed.dispatchId, submit: 'yes'})).status, 200);
    assert.deepEqual(end(f, run), [true, 'confirmed', 'yes']);
    assert.equal(f.run(run.runId).ended_at, ended, 'one ending');
    // The page gave up, then the email came.
    f.clock.t += 6 * MIN; ({run, armed} = await arm(f));
    await f.report(run, 'outcome_unknown', {dispatchId: armed.dispatchId});
    recordSubmission(f.store, run.jobId, {evidence: 'email', mailAt: f.clock.t + MIN, mailId: 'm1'}, () => f.clock.t + MIN);
    assert.deepEqual([f.dispatch(armed.dispatchId).state, ...end(f, run)], ['confirmed', true, 'confirmed', 'maybe']);
    assert.equal((await f.report(run, 'outcome_unknown', {dispatchId: armed.dispatchId})).status, 200, 'a repeat changes nothing');
    assert.deepEqual([f.dispatch(armed.dispatchId).state, f.row(run.jobId).state, ...end(f, run)], ['confirmed', 'submitted', true, 'confirmed', 'maybe']);
    // That receipt is undone: the record goes back to unknown with it.
    undoSubmission(f.store, run.jobId); autoTick(f.store, f.clock.t);
    assert.deepEqual(end(f, run), [true, 'submit_unknown', 'maybe']);
    await f.post(`/jobs/${run.jobId}/auto/not-submitted`, {dispatchId: armed.dispatchId}, {});
    // You report it yourself: not a confirmation.
    ({run, armed} = await arm(f)); f.clock.t += 3 * MIN; autoTick(f.store, f.clock.t);
    assert.equal((await f.post(`/jobs/${run.jobId}/submitted`, {evidence: 'user_report'}, {})).status, 200);
    assert.deepEqual([f.dispatch(armed.dispatchId).state, ...end(f, run)], ['reported', true, 'submit_unknown', 'maybe']);
    assert.match(f.run(run.runId).reason, /You recorded/);
  } finally { await f.close(); }
});

test('a duplicate or late report never adds an ending, and an old run never touches a newer one', async () => {
  const f = await autoFixture({mode: 'trial'});
  try {
    const old = await start(f);
    await f.report(old, 'left_for_you', {code: 'wall', reason: 'the page shows a CAPTCHA'});
    const first = f.run(old.runId);
    assert.equal((await f.report(old, 'would_submit', {code: 'trial'})).status, 200, 'a duplicate is answered');
    assert.deepEqual(f.run(old.runId), first); assert.equal(f.row(old.jobId).state, 'left_for_you');
    await f.act(old.jobId, 'retry'); const newer = await f.next(); assert.equal(newer.jobId, old.jobId); assert.notEqual(newer.runId, old.runId);
    assert.equal((await f.report(old, 'left_for_you', {reason: 'late'})).status, 200);
    assert.deepEqual([f.row(old.jobId).state, f.run(newer.runId).ended_at], ['running', null], 'the new run goes on');
    assert.equal((await f.report({...newer, runId: 'not-a-run'}, 'left_for_you')).status, 404);
    assert.equal((f.db.prepare("SELECT count(*) n FROM job_events WHERE kind='auto_apply'").get() as any).n, 1);
    // Taken out of the queue while it runs: it still gets its ending, and stays out.
    await f.act(newer.jobId, 'remove');
    assert.equal((await f.report(newer, 'would_submit', {code: 'trial'})).status, 200);
    assert.deepEqual([f.row(newer.jobId).state, ...end(f, newer)], ['removed', true, 'trial', 'no']);
  } finally { await f.close(); }
});

test('a page that says it may have pressed without being armed is kept at its word, and only your choice runs it again', async () => {
  const f = await autoFixture({mode: 'trial'});
  try {
    const run = await start(f), odd = {submit: 'maybe', code: 'other', reason: 'The page moved on by itself.'};
    await f.report(run, 'left_for_you', odd);
    // Since it is an unresolved submission like any other, so even your Run again waits until you settle it.
    assert.deepEqual(end(f, run), [true, 'submit_unknown', 'maybe']);
    assert.equal((await f.act(run.jobId, 'retry')).status, 409);
    assert.equal((await f.post(`/jobs/${run.jobId}/auto/not-submitted`, {dispatchId: f.run(run.runId).dispatch_id}, {})).status, 200);
    assert.equal(retryAuto(f.store, run.jobId, f.clock.t), false);
    await f.act(run.jobId, 'retry'); await f.report(run, 'left_for_you', odd); // the same report again, after you chose
    const again = await f.next(); await f.report(again, 'left_for_you', {code: 'question_open', reason: 'x'});
    assert.equal(retryAuto(f.store, run.jobId, f.clock.t), true, 'your choice still stands');
  } finally { await f.close(); }
});

test('a crash and a restart end what was open, and start or press nothing', async () => {
  const {closeOpenRuns} = await import('../../apps/server/src/auto-dispatch.ts');
  const f = await autoFixture();
  try {
    // Chrome closed before arming: its time runs out, and the queue tries it again as before.
    let run = await start(f); f.clock.t += 26 * MIN; autoTick(f.store, f.clock.t);
    assert.deepEqual([...end(f, run), f.row(run.jobId).state], [true, 'interrupted', 'no', 'scheduled']);
    await f.act(run.jobId, 'remove');
    // Closed after arming: Maybe, and out of the queue.
    let a = await arm(f); f.clock.t += 26 * MIN; autoTick(f.store, f.clock.t);
    assert.deepEqual(end(f, a.run), [true, 'submit_unknown', 'maybe']);
    await f.post(`/jobs/${a.run.jobId}/auto/not-submitted`, {dispatchId: a.armed.dispatchId}, {});
    // A restart.
    run = await start(f); a = await arm(f);
    const queue = () => f.db.prepare('SELECT job_id, state, due_at FROM auto_apply ORDER BY job_id').all(), before = queue();
    assert.equal(closeOpenRuns(f.store, f.clock.t), 2);
    assert.deepEqual([end(f, run), end(f, a.run)], [[true, 'interrupted', 'no'], [true, 'submit_unknown', 'maybe']]);
    assert.deepEqual(queue(), before, 'nothing is queued or started'); assert.equal(closeOpenRuns(f.store, f.clock.t), 0);
    // The page outlived it: what it says about the press still counts, once.
    await f.report(a.run, 'aborted', {dispatchId: a.armed.dispatchId, submit: 'no', code: 'interrupted', reason: 'Studio was not reachable before the press.'});
    assert.deepEqual([f.dispatch(a.armed.dispatchId).state, ...end(f, a.run)], ['aborted', true, 'interrupted', 'no']);
    assert.equal((await f.ready(run)).ok, false, 'a run the restart ended is never armed');
    // Its page may still report what it did: the queue hears it, the record keeps its one ending.
    assert.equal((await f.report(run, 'left_for_you', {code: 'question_open', reason: 'one question'})).status, 200);
    assert.deepEqual([f.row(run.jobId).state, ...end(f, run)], ['left_for_you', true, 'interrupted', 'no']);
    // The real server does this as it starts.
    const last = await start(f); await (startRunner(f.store, 1))();
    assert.deepEqual([end(f, last), f.row(last.jobId).state], [[true, 'interrupted', 'no'], 'running']);
  } finally { await f.close(); }
});

test('no values from the form are kept', async () => {
  const f = await autoFixture();
  try {
    let run = await start(f);
    await f.report(run, 'left_for_you', {reason: 'on the page, not what Studio filled: "Gender" shows "Secret \\"one\\"", "Pay" shows "987654"'});
    run = await start(f); await f.report(run, 'left_for_you', {reason: '"Pay" shows "Secret cut off'});
    run = await start(f);
    await f.ready(run, {fields: [{id: 'q', label: 'Will you require sponsorship?', value: 'Secret two'}, {id: 'c', label: 'Code', value: '445566'}]});
    await f.report(run, 'left_for_you', {reason: 'Secret two and 445566'});
    const kept = JSON.stringify(f.db.prepare('SELECT * FROM auto_runs').all());
    for (const v of ['Secret', '987654', '445566']) assert.ok(!kept.includes(v), `${v} in ${kept}`);
    assert.match(kept, /Gender/); assert.equal(end(f, run)[1], 'approval_missing');
  } finally { await f.close(); }
});

test('upgrading a database with running, pending and unknown rows keeps them, and the old columns still work', async () => {
  const {readFileSync} = await import('node:fs');
  const f = await autoFixture();
  try {
    const ids = [];
    for (const c of ['upa', 'upb', 'upc']) ids.push(await f.add(c, gh(c)));
    f.db.exec('DROP TABLE auto_runs; DROP TABLE posting_claims');
    for (const [i, state] of [[0, 'running'], [1, 'running'], [2, 'left_for_you']] as const) f.db.prepare("INSERT INTO auto_apply (job_id,verdict,state,lease_until,created_at,updated_at) VALUES (?,'APPLY',?,?,1,1)").run(ids[i], state, f.clock.t + 10 * MIN);
    for (const [i, state] of [[1, 'pending'], [2, 'unknown']] as const) f.db.prepare("INSERT INTO auto_dispatches (id,job_id,fill_attempt,url,packet_json,state,armed_at) VALUES (?,?,?,?,'{}',?,?)").run(`d${i}`, ids[i], `x${i}`, gh(['', 'upb', 'upc'][i]), state, f.clock.t);
    const rows = () => [f.db.prepare('SELECT * FROM auto_apply ORDER BY job_id').all(), f.db.prepare('SELECT * FROM auto_dispatches ORDER BY id').all()], before = rows();
    f.db.exec(readFileSync('db/migrations/033-runs-and-claims.sql', 'utf8'));
    assert.deepEqual(rows(), before);
    // Runs the old version started have no record; an old extension still ends them, and never as "not pressed".
    assert.equal((await f.report({jobId: ids[0]}, 'left_for_you', {reason: 'old'})).status, 200);
    assert.equal((await f.report({jobId: ids[1]}, 'aborted', {dispatchId: 'd1'})).status, 409);
    assert.equal((await f.report({jobId: ids[1]}, 'outcome_unknown', {dispatchId: 'd1'})).status, 200);
    assert.deepEqual([f.row(ids[0]).state, f.dispatch('d1').state, f.dispatch('d2').state], ['left_for_you', 'unknown', 'unknown']);
    assert.equal((f.db.prepare('SELECT count(*) n FROM auto_runs').get() as any).n, 0);
  } finally { await f.close(); }
});
