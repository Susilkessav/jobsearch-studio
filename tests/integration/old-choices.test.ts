// What you chose or a rule picked for a job's old posting doesn't count for its new one (1.13), and answering a question
// or approving a resume never restarts a job that needs your own choice (1.8). Made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {autoTick, companyLoad, enroll, laneSend} from '../../apps/server/src/auto.ts';
import {rerunAnswered} from '../../apps/server/src/forms.ts';
import {flipRoutes} from '../../apps/server/src/flip.ts';
import {postingChanged} from '../../apps/server/src/target.ts';
import {recordSubmission} from '../../apps/server/src/tracking.ts';
import Fastify from 'fastify';
import {autoFixture, gh, type AutoFixture} from './auto-fixture.ts';

const changed = (f: AutoFixture, id: string) => { assert.equal(postingChanged(f.store, id, gh('old', 1), gh('old', 2)).ok, true); f.db.prepare('UPDATE artifacts SET approved_at=1 WHERE job_id=?').run(id); };

test('an old Run now, twin OK, Apply anyway and lane C pick end with the posting', async () => {
  for (const old of [false, true]) {
    const f = await autoFixture();
    const maybe = (id: string) => { if (old) changed(f, id); };
    const row = (id: string, state = 'waiting_resume', verdict = 'APPLY') => f.db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,?,?,1,1) ON CONFLICT(job_id) DO UPDATE SET state=excluded.state,verdict=excluded.verdict,due_at=NULL").run(id, verdict, state);
    try {
      const ran = await f.add('Ran', gh('ran')); f.store.event(ran, 'auto_scheduled', {at: 1}); maybe(ran); row(ran, 'waiting_resume', 'APPLY-WITH-REFERRAL');
      const lane = await f.add('Lane', gh('lane')); f.store.event(lane, 'lane_c', {}); maybe(lane); row(lane);
      f.store.event(await f.add('Twin', gh('twin')), 'submitted', {evidence: 'user_report'});
      const twin = await f.add('Twin', gh('twin', 2)); f.store.event(twin, 'twin_ok', {}); maybe(twin); row(twin);
      const limit = await f.add('Limit', gh('limit')); f.store.event(limit, 'company_limit_override', {}); maybe(limit);
      autoTick(f.store, f.clock.t);
      assert.equal(f.row(ran).state, 'scheduled', 'Run now (Dec 7: a referral verdict no longer waits either way)');
      assert.equal(f.row(lane).due_at, old ? f.clock.t : laneSend(f.clock.t), 'lane C');
      assert.equal(f.row(twin).state, old ? 'left_for_you' : 'scheduled', 'the same role you said was another opening');
      assert.equal(companyLoad(f.store, limit).override, !old, 'Apply anyway');
    } finally { await f.close(); }
  }
});

test('lane C: a pick for this posting that no longer fits waits for your OK', async () => {
  for (const old of [false, true]) {
    const f = await autoFixture();
    try {
      const id = await f.add('Acme', gh('acme')); f.store.event(id, 'lane_c', {}); if (old) changed(f, id);
      f.db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.title','Senior Staff Data Engineer') WHERE job_id=?").run(id);
      await f.act(id, 'schedule'); const r = await f.ready(await f.next());
      assert.equal(r.ok, old, JSON.stringify(r.why)); // once the pick is old, only your own Run now started this
    } finally { await f.close(); }
  }
});

test('a choice made before the posting changed no longer answers Apply again', async () => {
  const f = await autoFixture();
  try {
    const id = await f.add('Acme', gh('acme'));
    enroll(f.store, id, 'APPLY', f.clock.t); recordSubmission(f.store, id, {evidence: 'user_report'}); await f.post(`/jobs/${id}/reapply`, {}, {});
    assert.equal((await f.act(id, 'retry')).state, 'scheduled');
    changed(f, id); autoTick(f.store, f.clock.t); assert.equal(f.row(id).state, 'left_for_you');
    assert.equal((await f.act(id, 'schedule')).state, 'scheduled');
  } finally { await f.close(); }
});

test('"What will be sent" shows the answer the check accepted, never one for the old posting', async () => {
  const f = await autoFixture({mode: 'trial'});
  try {
    const id = await f.add('Acme', gh('acme')), shown = async () => (await f.get(`/jobs/${id}/auto/packet?reveal=1`)).review.packet.answers[0].value;
    const save = (field: string, label: string, value: string, at = Date.now() + 1000) => f.db.prepare('INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,?,?,?,?)').run(id, field, label, value, at);
    save('q', 'Gender', 'Female', 1); changed(f, id); save('other', 'Gender (Optional)', 'Male');
    await f.act(id, 'schedule');
    const r = await f.ready(await f.next(), {fields: [{id: 'q', label: 'Gender', value: 'Male'}]});
    assert.equal(r.reviewAvailable, true, JSON.stringify(r));
    assert.equal(await shown(), 'Male', 'the same question in other words, saved for this posting');
    save('third', 'Gender', 'Decline to answer'); assert.match(await shown(), /^Check this answer on the page/, 'two could have passed: it never guesses');
    f.db.prepare("DELETE FROM job_answers WHERE field_id<>'q'").run();
    assert.match(await shown(), /^Not found/, 'the old answer is not shown as what was checked');
  } finally { await f.close(); }
});

test('only jobs really started again are returned, and the flip card approves without starting a repeat', async () => {
  const f = await autoFixture();
  const app = Fastify(); flipRoutes(app, f.store);
  const scheduled: string[] = []; // the two routes the card uses, as it calls them
  app.post('/api/v1/jobs/:id/auto', async req => { scheduled.push((req.params as any).id); return {}; });
  app.post('/api/v1/jobs/:id/resume/check', async () => ({token: 'proof'}));
  app.post('/api/v1/jobs/:id/resume/link', async () => ({}));
  app.get('/api/v1/jobs/:id/cover', async () => ({text: 'Letter', textSha: 'a'.repeat(64), approved: false}));
  app.get('/api/v1/jobs/:id/auto/packet', async () => ({review: null}));
  try {
    const first = await f.add('First', gh('first')), again = await f.add('Again', gh('again')), ad = await f.add('Ad', 'https://www.linkedin.com/jobs/view/1');
    for (const id of [first, again, ad]) enroll(f.store, id, 'APPLY', f.clock.t);
    recordSubmission(f.store, again, {evidence: 'user_report'}); await f.post(`/jobs/${again}/reapply`, {}, {});
    f.db.prepare("UPDATE auto_apply SET state='left_for_you'").run();
    assert.deepEqual(await rerunAnswered(f.store, [first, again, ad], {get: async () => ({})}), [first]);

    // The cards are for new drafts awaiting review. The preceding rerun used the previous approvals.
    f.db.prepare('UPDATE artifacts SET approved_at=NULL WHERE job_id IN (?,?)').run(first, again);
    const approve = async (id: string) => (await app.inject({method: 'POST', url: `/api/v1/flip/${id}/approve`, payload: {texSha256: 'b'.repeat(64)}})).json();
    assert.deepEqual(await approve(again), {ok: true, approved: ['resume'], ran: false, again: true});
    assert.deepEqual(await approve(first), {ok: true, approved: ['resume'], ran: true, again: false});
    assert.deepEqual(scheduled, [first]);
    f.store.event(ad, 'employer_candidate', {url: gh('first')});
    const jobs = f.store.jobs.bind(f.store); let poolReads = 0;
    f.store.jobs = (id?: string) => { if (!id) poolReads++; return jobs(id); };
    const cards = (await app.inject({url: '/api/v1/flip'})).json().cards;
    assert.deepEqual([first, again].map(id => cards.find((c: any) => c.jobId === id).again), [false, true], 'the card says so before you press');
    assert.equal(poolReads, 1, 'the whole posting pool is read once for the review list, not once per card');
    f.store.event(first, 'auto_armed', {dispatchId: 'fixture'});
    const next = (await app.inject({url: '/api/v1/flip'})).json().cards;
    assert.equal(next.find((c: any) => c.jobId === first).again, true, 'the next request checks new events');
    assert.equal(poolReads, 2, 'each request gets a fresh snapshot');
  } finally { await app.close(); await f.close(); }
});
