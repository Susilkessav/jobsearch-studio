// Standing approval (owner's decision "submit when every check passes"; AGENTS.md): off, a run on a Tested site
// waits for your approval of what will be sent. On, it is cleared to submit and the check passes with no approval,
// still only when every check does (a required question open stops it), and only on a Tested site (Ashby still
// waits for your approval).
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes} from '../../apps/server/src/auto.ts';

test('Standing approval: submits on a Tested site when every check passes, nowhere else and no other way', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (company: string, url: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python', url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  const ghUrl = 'https://job-boards.greenhouse.io/acme/jobs/1', ashUrl = 'https://jobs.ashbyhq.com/beta/0a1b2c3d-0000-4000-8000-000000000001/application';
  const gh = await add('Acme', ghUrl), ash = await add('Beta', ashUrl);
  const t = Date.now(), sha = 'a'.repeat(64);
  const app = Fastify(); autoRoutes(app, store, () => t, () => 'key');
  const ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  for (const [id, n] of [[gh, 'a'], [ash, 'b']]) db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES (?,?,?,'t','f','manual','{}','x',1,1)").run(n, id, sha);
  const settings = (b: object) => app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: b});
  const schedule = (id: string) => app.inject({method: 'POST', url: `/api/v1/jobs/${id}/auto`, payload: {action: 'schedule'}});
  const next = async () => (await app.inject({method: 'POST', url: '/api/v1/auto/next', headers: ext, payload: {}})).json();
  let n = 0;
  const ready = (id: string, url: string, grant: string | undefined, b: object = {}) => {
    const attempt = `fill-${++n}`, version = (db.prepare('SELECT id FROM job_versions WHERE job_id=?').get(id) as {id: string}).id;
    store.event(id, 'autofill', {attempt, url, jobVersionId: version, uploadedSha: sha, summary: {scan: [{id: 'first_name', label: 'First name'}]}});
    return app.inject({method: 'POST', url: `/api/v1/auto/${id}/ready`, headers: ext, payload: {runId: db.prepare('SELECT id FROM auto_runs WHERE job_id=? ORDER BY rowid DESC').pluck().get(id), contract: 2, formUrl: url, fresh: true, url, attempt, grant, formKey: '1'.repeat(64), requiredOpen: 0, needsYou: 0, failed: 0,
      captcha: false, uploadsVerified: true, fields: [{id: 'first_name', label: 'First name', value: 'Ada'}], ...b}}).then(r => r.json());
  };
  try {
    await settings({mode: 'on'});
    // Off (the default): no clearance without an approved, queued packet; the check asks for your review.
    await schedule(gh); let x = await next();
    assert.equal(x.jobId, gh); assert.equal(x.grant, null);
    let r = await ready(gh, ghUrl, undefined);
    assert.equal(r.ok, false); assert.equal(r.reviewAvailable, true);
    await app.inject({method: 'POST', url: `/api/v1/auto/${gh}/report`, headers: ext, payload: {outcome: 'would_submit'}});
    // On: cleared, and a check that passes everything goes ahead with no approval of the packet.
    assert.equal((await settings({standing: true})).statusCode, 200);
    assert.equal((await app.inject({url: '/api/v1/auto'})).json().standing, true);
    await schedule(gh); x = await next();
    assert.ok(x.grant, 'cleared to press Submit');
    r = await ready(gh, ghUrl, x.grant, {requiredOpen: 1});
    assert.equal(r.ok, false, 'a required question open still stops it'); assert.ok(!r.dispatchId);
    await app.inject({method: 'POST', url: `/api/v1/auto/${gh}/report`, headers: ext, payload: {outcome: 'left_for_you'}});
    // Picked by rule (lane C), and the posting no longer fits: it waits for your OK. Your own pick that changed doesn't.
    const title = (v: string) => db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.title',?) WHERE job_id=?").run(v, gh);
    title('Senior Staff Data Engineer'); store.event(gh, 'lane_c', {});
    await schedule(gh); x = await next();
    r = await ready(gh, ghUrl, x.grant);
    assert.equal(r.ok, false); assert.ok(!r.dispatchId); assert.match(r.why.join(' '), /picked by rule and no longer fits/); assert.equal(r.reviewAvailable, true);
    await app.inject({method: 'POST', url: `/api/v1/auto/${gh}/report`, headers: ext, payload: {outcome: 'would_submit'}});
    db.prepare("DELETE FROM job_events WHERE kind='lane_c'").run();
    await schedule(gh); x = await next();
    r = await ready(gh, ghUrl, x.grant);
    assert.equal(r.ok, true, JSON.stringify(r.why)); assert.ok(r.dispatchId);
    assert.equal(JSON.parse((db.prepare('SELECT packet_json p FROM auto_dispatches WHERE id=?').get(r.dispatchId) as {p: string}).p).standing, true, 'the record says how it was approved');
    // Not a Tested site (Ashby): no clearance, and it waits for your approval as before.
    await schedule(ash); x = await next();
    assert.equal(x.jobId, ash); assert.equal(x.grant, null);
    r = await ready(ash, ashUrl, undefined);
    assert.equal(r.ok, false); assert.match(r.why.join(' '), /isn't Tested for automatic submission/);
  } finally { await app.close(); db.close(); }
});
