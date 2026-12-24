// Apply again (1.8, docs/UNIVERSAL-APPLYING.md): it makes a draft for you and never queues a run by itself. Before, the
// job went back to the queue: a message sent later (Harper) or the approved resume scheduled it, and it could
// have been sent a second time. Only a new choice of yours for that job queues it; a first application is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {AGAIN, autoTick, enroll, retryAuto} from '../../apps/server/src/auto.ts';
import {alreadyApplied} from '../../apps/server/src/stage.ts';
import {recordSubmission} from '../../apps/server/src/tracking.ts';
import {autoFixture, gh, type AutoFixture} from './auto-fixture.ts';

const H = 3600000;
const message = (f: AutoFixture, id: string) => f.db.prepare("INSERT INTO messages (id,job_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,'linkedin','out','sent','hi',?,?)").run(`m-${id}`, id, Date.now() + 1000, Date.now() + 1000);
async function appliedAgain(f: AutoFixture, company: string, verdict = 'APPLY-WITH-REFERRAL') {
  const id = await f.add(company, gh(company));
  enroll(f.store, id, verdict, f.clock.t);
  recordSubmission(f.store, id, {evidence: 'confirmation_page'});
  assert.equal((await f.post(`/jobs/${id}/reapply`, {}, {})).status, 200);
  return id;
}

test('submitted, Apply again, then a message sent: never scheduled by itself, whatever else happens', async () => {
  const f = await autoFixture();
  try {
    const harper = await appliedAgain(f, 'harper'), apply = await appliedAgain(f, 'plain', 'APPLY');
    assert.equal(alreadyApplied(f.store, harper), null, 'it is a new draft, as before');
    message(f, harper); f.store.event(apply, 'resume_linked', {});
    for (let i = 0; i < 3; i++) { autoTick(f.store, f.clock.t); f.clock.t += 2 * H; }
    for (const id of [harper, apply]) { assert.equal(f.row(id).state, 'left_for_you'); assert.equal(f.row(id).reason, AGAIN); }
    // Every other way back into the queue: a new fit check, the employer's posting found (resolve.ts), the US and India
    // rule, reaching out, Apply anyway, an answered question (forms.ts), lane C's pick (lanes.ts), a run left running.
    const tries: [string, () => unknown][] = [
      ['a new fit check', () => { for (const v of ['SKIP', 'APPLY']) { f.store.event(harper, 'triage', {verdict: v}); enroll(f.store, harper, v, f.clock.t); } }],
      ['the employer posting found', () => f.db.prepare("UPDATE auto_apply SET state='waiting_resume',reason=NULL WHERE job_id=?").run(harper)],
      ['I reached out', () => f.act(harper, 'reached_out')],
      ['add', () => f.act(harper, 'add')],
      ['Apply anyway', () => f.post(`/jobs/${harper}/company-limit`, {action: 'override'}, {})],
      ['an answered question', () => assert.equal(retryAuto(f.store, harper, f.clock.t), false)],
      ['lane C', () => { f.store.event(harper, 'lane_c', {}); enroll(f.store, harper, 'APPLY', f.clock.t); }],
      ['a run left over', () => f.db.prepare("UPDATE auto_apply SET state='running',lease_until=1 WHERE job_id=?").run(harper)],
      // Scheduled by the old version before this update (as Harper was): taken out before anything is handed out.
      ['scheduled before the update', () => f.db.prepare("UPDATE auto_apply SET state='scheduled',due_at=1 WHERE job_id=?").run(harper)],
    ];
    for (const [say, go] of tries) {
      await go(); assert.equal((await f.next()).none, true, say); autoTick(f.store, f.clock.t);
      assert.notEqual(f.row(harper).state, 'scheduled', say);
    }
    assert.equal((f.db.prepare('SELECT count(*) n FROM auto_runs').get() as any).n, 0);
  } finally { await f.close(); }
});

test('your own new choice queues it: Run again or Schedule, after Apply again, for that job', async () => {
  const f = await autoFixture();
  try {
    for (const action of ['retry', 'schedule']) {
      const id = await f.add(action, gh(action));
      await f.act(id, 'schedule'); // a choice from before it was sent doesn't count
      recordSubmission(f.store, id, {evidence: 'user_report'});
      await f.post(`/jobs/${id}/reapply`, {}, {}); autoTick(f.store, f.clock.t);
      assert.equal(f.row(id).state, 'left_for_you');
      assert.equal((await f.act(id, action)).state, 'scheduled', action);
      const run = await f.next(); assert.equal(run.jobId, id);
      // It stops for a question: answering it goes on with the run you chose.
      await f.report(run, 'left_for_you', {code: 'question_open', reason: 'one question'});
      assert.equal(retryAuto(f.store, id, f.clock.t), true); assert.equal(f.row(id).state, 'scheduled');
      await f.act(id, 'remove'); f.clock.t += 6 * 60000;
    }
  } finally { await f.close(); }
});

test('another listing of that posting, or a job merged with it, is a repeat too; a first application still queues', async () => {
  const f = await autoFixture();
  try {
    const sent = await appliedAgain(f, 'acme');
    const ad = await f.add('Acme ad', 'https://www.linkedin.com/jobs/view/acme-1'); f.store.event(ad, 'employer_link', {url: gh('acme')});
    const merged = await f.add('Acme copy', 'https://careers.acme.example/jobs/9'); f.db.prepare('UPDATE jobs SET merged_into_id=? WHERE id=?').run(merged, sent);
    const first = await f.add('Beta', gh('beta'));
    for (const id of [ad, merged, first]) enroll(f.store, id, 'APPLY', f.clock.t);
    const referral = await f.add('Gamma', gh('gamma')); enroll(f.store, referral, 'APPLY-WITH-REFERRAL', f.clock.t); message(f, referral);
    autoTick(f.store, f.clock.t); autoTick(f.store, f.clock.t);
    assert.deepEqual([ad, merged, first, referral].map(id => f.row(id).state), ['left_for_you', 'left_for_you', 'scheduled', 'scheduled']);
    assert.equal((await f.act(ad, 'retry')).status, 409, 'an ad never runs, even chosen');
    assert.equal((await f.act(merged, 'retry')).state, 'scheduled', 'your choice for that job');
    autoTick(f.store, f.clock.t); assert.equal(f.row(ad).state, 'left_for_you', 'and only that job');
  } finally { await f.close(); }
});
