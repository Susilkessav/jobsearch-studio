// When a job's posting changes, what was approved for the old one no longer counts (UNIVERSAL-APPLYING.md 1.13, Nov
// 30): the packet, the queue and its time, unused grants, the Deck's or lane C's pick and the resume. Nothing is
// deleted, changing back revives nothing, and a job that was sent or may have been is never touched. Made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import Fastify from 'fastify';
import {ROOT} from '../../apps/server/src/studio.ts';
import {approveFixtureResume} from './approved-artifact.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {enroll} from '../../apps/server/src/auto.ts';
import {approveByRule, laneList, pickCounts} from '../../apps/server/src/lanes.ts';
import {stageOf} from '../../apps/server/src/stage.ts';
import {approvalsSince, postingChanged} from '../../apps/server/src/target.ts';

const at = (n: number) => `https://job-boards.greenhouse.io/acme/jobs/${n}`;
async function setup(state = 'scheduled') {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  store.enqueue('import', 'manual', 'a', {title: 'Data Engineer', company: 'Acme', location: 'Austin, TX', text: 'Python and SQL.', url: 'https://careers.acme.com/jobs/data-engineer'});
  await new Worker(store).run(store.claim('t')!); const id = store.jobs()[0].id;
  enroll(store, id, 'APPLY', now); approveFixtureResume(store, id);
  store.event(id, 'deck_pick', {}); store.event(id, 'lane_c', {});
  db.prepare('UPDATE auto_apply SET state=?, due_at=?, lease_until=? WHERE job_id=?').run(state, now + 1000, state === 'running' ? now + 60000 : null, id);
  db.prepare("INSERT INTO auto_packet_reviews (job_id,id,url,fingerprint,packet_json,observed_at,approved_at,queued_at) VALUES (?,'p',?,'f','{}',1,2,3)").run(id, at(1));
  db.prepare("INSERT INTO auto_grants (token,job_id,expires_at) VALUES ('open',?,?)").run(id, now + 60000);
  db.prepare("INSERT INTO auto_grants (token,job_id,expires_at,used_at) VALUES ('used',?,?,5)").run(id, now + 60000);
  db.prepare("INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,'q','Why?','Because',?)").run(id, now - 1000);
  const all = () => Object.fromEntries(['artifacts', 'auto_packet_reviews', 'auto_grants', 'job_answers', 'auto_apply', 'receipts'].map(t => [t, db.prepare(`SELECT * FROM ${t}`).all()])) as Record<string, any[]>;
  return {db, store, id, all, now};
}

test('Approvals for the old posting stop counting, and nothing is deleted', async () => {
  const {db, store, id, all} = await setup();
  try {
    assert.ok(pickCounts(store, id, 'deck_pick') && pickCounts(store, id, 'lane_c')); assert.equal(laneList(store).length, 1);
    const before = all(), events = (db.prepare('SELECT count(*) n FROM job_events').get() as any).n;
    assert.equal(postingChanged(store, id, at(1), `${at(1)}?utm_source=x`).ok, false, 'a tracking tag is not another posting');
    assert.deepEqual(all(), before);
    assert.deepEqual(postingChanged(store, id, at(1), at(2)), {ok: true});
    const after = all();
    for (const t of Object.keys(before)) assert.equal(after[t].length, before[t].length, `${t}: no row removed`);
    assert.equal(after.artifacts[0].approved_at, null); assert.equal(after.artifacts[0].path, before.artifacts[0].path, 'the approved file stays');
    assert.deepEqual([after.auto_packet_reviews[0].approved_at, after.auto_packet_reviews[0].queued_at, after.auto_packet_reviews[0].packet_json], [null, null, '{}']);
    assert.deepEqual([after.auto_apply[0].state, after.auto_apply[0].due_at], ['waiting_resume', null]); assert.match(after.auto_apply[0].reason, /posting changed/);
    const grant = (token: string) => after.auto_grants.find(g => g.token === token);
    assert.ok(grant('open').expires_at <= Date.now()); assert.equal(grant('open').used_at, null, 'not recorded as used: nothing was pressed');
    assert.deepEqual(grant('used'), before.auto_grants.find(g => g.token === 'used'), 'a used one is history');
    assert.deepEqual(after.job_answers, before.job_answers, 'the saved answer stays');
    assert.ok(after.job_answers[0].updated_at <= approvalsSince(store, id).at, "but it was OK'd before the change");
    assert.ok((db.prepare('SELECT count(*) n FROM job_events').get() as any).n > events);
    const unlinked = JSON.parse((db.prepare("SELECT details_json d FROM job_events WHERE kind='resume_unlinked'").get() as any).d);
    assert.deepEqual(unlinked.approved, [{pdfSha256: 'pdf', approvedAt: 1}], 'when it was approved is kept');
    assert.ok(!pickCounts(store, id, 'deck_pick') && !pickCounts(store, id, 'lane_c')); assert.deepEqual(laneList(store), []);
    assert.equal(stageOf(store, id).stage, 'discovered', 'not ready any more');
    assert.ok(db.prepare("SELECT 1 FROM tasks WHERE kind='triage' AND entity_id=?").get(id), 'the new posting gets its own fit check');
    // Changed back: still nothing counts until it is picked and approved again.
    assert.equal(postingChanged(store, id, at(2), at(1)).ok, true);
    assert.ok(!pickCounts(store, id, 'deck_pick')); assert.equal(all().artifacts[0].approved_at, null);
    store.event(id, 'deck_pick', {}); assert.ok(pickCounts(store, id, 'deck_pick'), 'a new pick is for the new posting');
  } finally { db.close(); }
});

test('A run in progress loses its grant; a sent or unresolved application is never touched', async () => {
  let t = await setup('running');
  assert.equal(postingChanged(t.store, t.id, at(1), at(2)).ok, true);
  assert.deepEqual([t.all().auto_apply[0].state, t.all().auto_apply[0].lease_until! > Date.now()], ['running', true], 'it still reports how it ended');
  assert.ok(t.all().auto_grants.find(g => g.token === 'open').expires_at <= Date.now()); t.db.close();
  for (const make of [
    (x: typeof t) => x.store.event(x.id, 'submitted', {evidence: 'email'}),
    (x: typeof t) => x.db.prepare("UPDATE auto_apply SET state='submitted' WHERE job_id=?").run(x.id),
    (x: typeof t) => x.db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('d',?,?,'unknown',1)").run(x.id, at(1)),
  ]) {
    t = await setup(); make(t); const before = t.all();
    const r = postingChanged(t.store, t.id, at(1), at(2));
    assert.ok(!r.ok && /sent|submission/.test(r.why)); assert.deepEqual(t.all(), before); t.db.close();
  }
});

test('An import that moves a job to another posting ends its approvals; the same one in other words does not', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  const add = async (url: string, n: string) => { store.enqueue('import', 'manual', n, {title: 'Data Engineer', company: 'Acme', location: 'Austin, TX', text: `Python ${n}.`, url});
    await new Worker(store).run(store.claim('t')!); };
  const wd = (place: string) => `https://acme.wd5.myworkdayjobs.com/Ext/job/${place}/Data-Engineer_R123456`;
  const linked = () => !!db.prepare('SELECT 1 FROM artifacts WHERE approved_at IS NOT NULL').get();
  try {
    await add(wd('Austin-TX'), 'one'); const id = store.jobs()[0].id; approveFixtureResume(store, id);
    await add(wd('Austin%2C-TX'), 'two'); assert.equal(store.jobs().length, 1); assert.ok(linked(), 'the same place written another way');
    // The importer keeps one job per requisition, and this one is the same requisition's posting in another city.
    await add(wd('Dallas-TX'), 'three');
    assert.deepEqual(store.jobs().map(j => j.id), [id]); assert.ok(!linked());
    const d = JSON.parse((db.prepare("SELECT details_json d FROM job_events WHERE kind='posting_changed'").get() as any).d);
    assert.deepEqual([d.from, d.to], [wd('Austin%2C-TX'), wd('Dallas-TX')]);
  } finally { await app.close(); db.close(); }
});

test('A draft written for the old posting is never approved by rule, even after a new pick', async () => {
  const {db, store, id} = await setup(), app = Fastify(), dir = `data/test-posting-changed-${process.pid}`;
  let asked = 0; app.post('/api/v1/jobs/:id/resume/check', async () => ({token: 'proof'}));
  app.post('/api/v1/jobs/:id/resume/link', async () => { asked++; return {ok: true}; }); app.post('/api/v1/jobs/:id/cover/bank', async () => ({}));
  const draft = () => store.event(id, 'resume_drafted', {dir, mode: 'truthful', ok: true, fails: []});
  try {
    mkdirSync(join(ROOT, dir), {recursive: true}); writeFileSync(join(ROOT, dir, 'main.tex'), 'No bullets.\n');
    writeFileSync(join(ROOT, dir, 'main.pdf'), '%PDF fixture');
    draft(); assert.equal(postingChanged(store, id, at(1), at(2)).ok, true);
    assert.equal(await approveByRule(app, store, 'deck_pick'), 0, 'the old pick');
    store.event(id, 'deck_pick', {}); assert.equal(await approveByRule(app, store, 'deck_pick'), 0, 'the old draft'); assert.equal(asked, 0);
    await new Promise(r => setTimeout(r, 5)); draft();
    assert.equal(await approveByRule(app, store, 'deck_pick'), 1, 'a new pick and a new draft');
  } finally { rmSync(join(ROOT, dir), {recursive: true, force: true}); await app.close(); db.close(); }
});
