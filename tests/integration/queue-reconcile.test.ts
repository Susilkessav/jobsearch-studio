import {approveFixtureResume} from './approved-artifact.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes, autoTick, enroll} from '../../apps/server/src/auto.ts';

test('changed verdicts reconcile waits without reviving removals, disturbing runs or clearing other holds', async () => {
  const db = database(':memory:'), store = new Store(db), t = Date.now();
  const add = async (company: string) => {
    store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python and SQL.',
      url: `https://job-boards.greenhouse.io/${company}/jobs/1`}); // its own posting: a saved employer link never runs
    await new Worker(store).run(store.claim('t')!);
    const id = store.jobs().find(j => j.company === company)!.id;
    enroll(store, id, 'APPLY', t); approveFixtureResume(store, id);
    return id;
  };
  const rule = (id: string, verdict: string) => { store.event(id, 'triage', {verdict}); enroll(store, id, verdict, t); };
  const row = (id: string) => db.prepare('SELECT * FROM auto_apply WHERE job_id=?').get(id) as any;
  try {
    const id = await add('changing'); autoTick(store, t);
    assert.equal(row(id).state, 'scheduled');
    rule(id, 'APPLY-WITH-REFERRAL');
    assert.equal(row(id).verdict, 'APPLY-WITH-REFERRAL');
    autoTick(store, t); assert.equal(row(id).state, 'scheduled', 'Dec 7: a referral verdict no longer waits for outreach');
    rule(id, 'APPLY'); autoTick(store, t);
    assert.equal(row(id).state, 'scheduled', 'the obsolete outreach wait is cleared');
    rule(id, 'SKIP'); autoTick(store, t);
    assert.equal(row(id).state, 'left_for_you'); assert.match(row(id).reason, /SKIP/);
    rule(id, 'APPLY'); autoTick(store, t);
    assert.equal(row(id).state, 'scheduled', 'a triage hold can clear when the verdict changes');
    for (const state of ['removed', 'running', 'submitted', 'left_for_you']) {
      const other = await add(state);
      db.prepare('UPDATE auto_apply SET state=?, reason=?, lease_until=? WHERE job_id=?').run(state, 'preserve this decision', t + 60000, other);
      rule(other, 'APPLY-WITH-REFERRAL');
      assert.equal(row(other).state, state);
      assert.equal(row(other).reason, 'preserve this decision');
    }
    const unknown = await add('unknown');
    db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('unknown',?,?,'unknown',?)")
      .run(unknown, 'https://job-boards.greenhouse.io/unknown/jobs/1', t);
    const before = row(unknown); rule(unknown, 'SKIP');
    assert.deepEqual(row(unknown), before, 'an unresolved attempt stays intact');
  } finally { db.close(); }
});

test('a verdict changed during a fill is checked again before Submit; a later explicit schedule overrides it', async () => {
  const db = database(':memory:'), store = new Store(db), t = Date.now(), sha = 'a'.repeat(64);
  const url = 'https://job-boards.greenhouse.io/running/jobs/1'; // its own posting, as above
  store.enqueue('import', 'manual', 'running', {title: 'Data Engineer', company: 'Running', location: 'US', text: 'Python and SQL.', url});
  await new Worker(store).run(store.claim('t')!);
  const id = store.jobs()[0].id;
  db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES ('a',?,?,'t','f','manual','{}','x',1,1)").run(id, sha);
  enroll(store, id, 'APPLY', t); store.event(id, 'resume_linked', {});
  db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('auto_mode','\"on\"'),('auto_standing','true')").run();
  const app = Fastify(); autoRoutes(app, store, () => t, () => 'key');
  const headers = {origin: 'chrome-extension://test', 'content-type': 'application/json'};
  const next = async () => (await app.inject({method: 'POST', url: '/api/v1/auto/next', headers, payload: {}})).json();
  const ready = async ({grant, runId}: {grant: string; runId: string}) => {
    const version = (db.prepare('SELECT id FROM job_versions WHERE job_id=?').get(id) as {id: string}).id;
    store.event(id, 'autofill', {attempt: 'fill', url, jobVersionId: version, uploadedSha: sha, summary: {scan: [{id: 'name', label: 'First name'}]}});
    return (await app.inject({method: 'POST', url: `/api/v1/auto/${id}/ready`, headers, payload: {
      grant, runId, contract: 2, formUrl: url, fresh: true, url, attempt: 'fill', formKey: '1'.repeat(64), requiredOpen: 0, needsYou: 0, failed: 0,
      captcha: false, fields: [{id: 'name', label: 'First name', value: 'Ada'}], uploadsVerified: true,
    }})).json();
  };
  try {
    const first = await next(); assert.ok(first.grant);
    for (const verdict of ['SKIP']) { // APPLY-WITH-REFERRAL no longer holds a run
      store.event(id, 'triage', {verdict}); enroll(store, id, verdict, t);
      const r = await ready(first);
      assert.equal(r.ok, false); assert.match(r.why.join(' '), /SKIP/);
      assert.equal(db.prepare('SELECT count(*) FROM auto_dispatches').pluck().get(), 0);
    }
    await app.inject({method: 'POST', url: `/api/v1/auto/${id}/report`, headers, payload: {outcome: 'left_for_you'}});
    const scheduled = await app.inject({method: 'POST', url: `/api/v1/jobs/${id}/auto`, payload: {action: 'schedule'}});
    assert.equal(scheduled.statusCode, 200, scheduled.body);
    const second = await next();
    assert.equal((await ready(second)).ok, true, 'an explicit Run now after the new verdict is honored');
  } finally { await app.close(); db.close(); }
});
