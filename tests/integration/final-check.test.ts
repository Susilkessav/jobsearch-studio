// The final check (1.11, docs/UNIVERSAL-APPLYING.md): everything is checked just before arming (/ready) and again just
// before the press (/press). Anything that changed in between stops it and needs a new check; an older extension, which
// doesn't make the second check, is never armed. Both kinds of approval work, and neither covers something changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {enroll} from '../../apps/server/src/auto.ts';
import {norm} from '../../apps/server/src/answers.ts';
import {autoFixture, gh, SHA, type AutoFixture} from './auto-fixture.ts';

async function start(f: AutoFixture, company = 'acme') { const id = await f.add(company, gh(company)); await f.act(id, 'schedule'); const run = await f.next(); assert.equal(run.jobId, id); return run; }
const armedCount = (f: AutoFixture) => (f.db.prepare('SELECT count(*) n FROM auto_dispatches').get() as any).n;

test('an older extension is never armed, in any mode of approval; its run is still reviewed', async () => {
  for (const b of [{contract: undefined}, {runId: undefined}, {contract: undefined, runId: undefined}, {contract: 1}]) {
    const f = await autoFixture();
    try {
      const run = await start(f); assert.ok(run.grant);
      const r = await f.ready(run, b);
      assert.deepEqual([r.ok, r.dispatchId, r.reviewAvailable, armedCount(f)], [false, undefined, true, 0], JSON.stringify(b));
      assert.match(r.why.join(' '), /reload the extension/i);
      assert.equal((await f.report({jobId: run.jobId}, 'left_for_you', {reason: r.why.join('; ')})).status, 200);
      assert.equal(f.run(run.runId).submit, 'no');
    } finally { await f.close(); }
  }
});

// Each thing that can change between the two checks. The page checks its own side (fields, files, errors, walls).
const Q = 'Will you require sponsorship?';
const saveQ = (f: AutoFixture) => f.db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES ('p1',?,?,'Yes','user',1,0)").run(norm(Q), Q);
const allow = (f: AutoFixture, on: boolean) => on ? f.db.prepare("INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) SELECT 'k'||?,?,'Yes',1").run(Q, Q) : f.db.prepare('DELETE FROM auto_answers').run();
const CHANGES: [string, string, (f: AutoFixture, id: string) => unknown][] = [
  ['Auto-apply off', 'interrupted', f => f.put({mode: 'off'})],
  ['Trial', 'trial', f => f.put({mode: 'trial'})],
  ['the platform paused', 'site_paused', f => f.post('/auto/trust/Greenhouse', {action: 'pause'}, {})],
  ['the standing approval off', 'approval_missing', f => f.put({standing: false})],
  ['the daily cap lowered', 'limit_reached', f => f.put({cap: 0})],
  ['the posting\'s text', 'page_invalid', (f, id) => f.db.prepare("INSERT INTO job_versions SELECT 'v2',job_id,version_number+1,'new',title,canonical_url,normalized_json,1 FROM job_versions WHERE job_id=?").run(id)],
  ['the approved resume', 'file_mismatch', (f, id) => f.db.prepare('UPDATE artifacts SET pdf_sha256=? WHERE job_id=?').run('b'.repeat(64), id)],
  ['a sensitive answer no longer approved', 'approval_missing', f => f.db.prepare('DELETE FROM job_answers').run()],
  ['the job dismissed', 'other', (f, id) => f.store.userState(id, 'dismissed', f.store.job(id)!.userRevision)],
  ['recorded as submitted', 'already_applied', (f, id) => f.store.event(id, 'submitted', {evidence: 'user_report'})],
  ['you marked it interviewing', 'already_applied', (f, id) => f.store.event(id, 'status', {status: 'interviewing'})],
  ['the fit check now says skip', 'other', (f, id) => { f.store.event(id, 'triage', {verdict: 'SKIP'}); enroll(f.store, id, 'SKIP'); }],
  ['another application unconfirmed', 'limit_reached', async f => f.db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('other',?,?,'unknown',1)").run(await f.add('Other', gh('other')), gh('other'))],
  ['the company limit reached', 'limit_reached', async f => { await f.put({companyCap: 1});
    f.store.event(await f.add('acme', gh('acme', 2), 'Software Engineer'), 'submitted', {evidence: 'user_report'}); }],
  // A saved employer link is never proof, so it changes nothing (proven-runs.test.ts, which also loses a path's proof).
  ["the job's own posting", 'identity_conflict', (f, id) => f.db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.url',?) WHERE job_id=?").run(gh('acme', 99), id)],
  ['the job taken out of the queue', 'interrupted', (f, id) => f.db.prepare("UPDATE auto_apply SET state='removed' WHERE job_id=?").run(id)],
];
for (const [say, code, change] of CHANGES) test(`changed between the two checks: ${say}`, async () => {
  for (const when of ['before arming', 'before the press'] as const) {
    const f = await autoFixture();
    try {
      const run = await start(f), id = run.jobId;
      saveQ(f); f.db.prepare("INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,'q',?,'Yes',1)").run(id, Q);
      const form = {fields: [{id: 'first_name', label: 'First name', value: 'Ada'}, {id: 'q', label: Q, value: 'Yes'}]};
      if (when === 'before arming') { await change(f, id); const r = await f.ready(run, form, say === "the posting's text" ? {jobVersionId: 'v1'} : {});
        assert.equal(r.ok, false, `${say} ${when}`); assert.equal(r.dispatchId, undefined); continue; }
      const r = await f.ready(run, form); assert.equal(r.ok, true, JSON.stringify(r));
      await change(f, id);
      const p = await f.press(run, r.dispatchId);
      assert.deepEqual([p.status, p.ok, p.code], [200, false, code], `${say}: ${p.why}`); assert.equal(typeof p.why, 'string'); assert.ok(p.why);
      assert.equal((await f.press(run, r.dispatchId)).ok, false, 'refused for good');
      assert.equal((await f.report(run, 'aborted', {dispatchId: r.dispatchId, submit: 'no', code: p.code, reason: p.why})).status, 200);
      assert.deepEqual([f.run(run.runId).code, f.run(run.runId).submit, f.dispatch(r.dispatchId).state], [code, 'no', 'aborted']);
    } finally { await f.post('/auto/trust/Greenhouse', {action: 'resume'}, {}); await f.close(); }
  }
});

test('nothing changed: the second check passes, once', async () => {
  const f = await autoFixture();
  try {
    await f.put({cap: 1, companyCap: 1}); // its own clearance and its own place under the limits don't count against it
    const run = await start(f), r = await f.ready(run, {fields: [{id: 'team', label: 'Team', value: 'Data', options: ['Data', 'Sales']}]}); assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(!('options' in JSON.parse(f.dispatch(r.dispatchId).packet_json).answers[0]), "the page's options aren't kept");
    assert.equal(r.expiresAt, f.clock.t + 15000); f.clock.t += 14000;
    assert.deepEqual(await f.press(run, r.dispatchId), {status: 200, ok: true});
    assert.equal((await f.press(run, r.dispatchId)).ok, false);
  } finally { await f.close(); }
});

test('a packet approval covers that exact form, files and posting only; a standing one needs every check', async () => {
  const f = await autoFixture({mode: 'on', standing: false});
  try {
    const run1 = await start(f), id = run1.jobId, path = `/jobs/${id}/auto/packet`;
    const packet = async (action: string) => f.post(path, {id: (await f.get(path)).review.id, action}, {});
    assert.equal(run1.grant, null); assert.equal((await f.ready(run1)).reviewAvailable, true); await f.report(run1, 'would_submit');
    for (const change of [{fields: [{id: 'first_name', label: 'First name', value: 'Grace'}]}, {formKey: '2'.repeat(64)}]) {
      await packet('approve'); assert.equal((await packet('queue')).status, 200);
      const run = await f.next(); assert.ok(run.grant);
      const r = await f.ready(run, change); assert.deepEqual([r.ok, r.code, armedCount(f)], [false, 'approval_missing', 0]);
      await f.report(run, 'would_submit');
      await f.act(id, 'schedule'); const back = await f.next(); await f.ready(back); await f.report(back, 'would_submit'); // as first reviewed
    }
    await packet('approve'); await packet('queue');
    const run = await f.next(), r = await f.ready(run); assert.equal(r.ok, true, JSON.stringify(r));
    const sent = JSON.parse(f.dispatch(r.dispatchId).packet_json);
    assert.equal(sent.resumeSha256, SHA); assert.equal(sent.standing, undefined); assert.ok(sent.approvedAt);
    assert.deepEqual(await f.press(run, r.dispatchId), {status: 200, ok: true}, 'a packet approval needs no standing one');
  } finally { await f.close(); }
});

for (const result of ['unchanged', 'changed', 'cancelled', 'revoked during refill', 'Trial before refill'] as const)
test(`one-click approval remains bound to the reviewed packet: ${result}`, async () => {
  const f = await autoFixture({mode: 'trial', standing: true});
  try {
    const first = await start(f), jobId = first.jobId, path = `/jobs/${jobId}/auto/packet`;
    assert.equal((await f.ready(first)).reviewAvailable, true);
    await f.report(first, 'would_submit');
    const {id} = (await f.get(path)).review;
    const action = (name: string) => f.post(path, {id, action: name}, {});
    assert.equal((await action('approve_queue')).status, 409, 'Trial cannot queue a send');
    assert.equal((await f.get(path)).review.approvedAt, null, 'a rejected queue leaves no approval behind');
    await f.put({mode: 'on'});
    assert.equal((await action('approve_queue')).status, 200);
    assert.equal((await f.get(path)).review.queuedAt, f.clock.t);
    if (result === 'cancelled' || result === 'Trial before refill') {
      if (result === 'cancelled') assert.equal((await action('revoke')).status, 200);
      else { await f.put({mode: 'trial'}); await f.put({mode: 'on'}); }
      assert.equal(f.row(jobId).state, 'would_submit');
      assert.equal((await f.next()).none, true, 'standing approval cannot pick up a cancelled queue');
      assert.equal(armedCount(f), 0);
      return;
    }
    const run = await f.next(); assert.ok(run.grant);
    if (result === 'revoked during refill') assert.equal((await action('revoke')).status, 200);
    const body = result === 'changed' ? {formKey: '2'.repeat(64)} : {};
    const ready = await f.ready(run, body);
    if (result === 'unchanged') {
      assert.equal(ready.ok, true);
      const packet = JSON.parse(f.dispatch(ready.dispatchId).packet_json);
      assert.equal(packet.reviewId, id);
      assert.equal(packet.standing, undefined, 'this run uses the packet, even with standing approval enabled');
      assert.equal((await f.press(run, ready.dispatchId)).ok, true);
    } else {
      assert.equal(ready.code, 'approval_missing');
      assert.equal((await f.ready(run, body)).ok, false, 'a second readiness call cannot fall back to standing approval');
      assert.equal(armedCount(f), 0);
      assert.equal((await f.get(path)).review.approvedAt, null);
    }
  } finally { await f.close(); }
});
