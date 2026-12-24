import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {proofOf} from '../../apps/server/src/pipeline.ts';
import {statusOf} from '../../apps/server/src/prepare.ts';
import {kbJson} from '../../apps/server/src/studio.ts';
import {samples} from '../../apps/server/src/samples.ts';

test('PDF previews allow Studio frames while other responses deny framing', async () => {
  const db = database(':memory:'), app = await createApp(new Store(db));
  try {
    for (const path of ['/jobs/missing/draft.pdf', '/jobs/missing/cover.pdf?sha=abc',
      `/artifacts/${'a'.repeat(64)}/resume.pdf`, `/jobs/missing/linked/${'a'.repeat(64)}/resume.pdf`]) {
      const r = await app.inject({url: `/api/v1${path}`});
      assert.equal(r.headers['x-frame-options'], 'SAMEORIGIN', path);
      assert.match(String(r.headers['content-security-policy']), /frame-ancestors 'self'/, path);
    }
    const r = await app.inject({url: '/health'});
    assert.equal(r.headers['x-frame-options'], 'DENY');
  } finally { await app.close(); db.close(); }
});

test('review samples exclude unconfirmed sends and keep the resume actually sent', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'sample', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'});
    await new Worker(store).run(store.claim('fixture')!);
    const id = store.jobs()[0].id, at = Date.now(), sha = 'a'.repeat(64);
    db.prepare(`INSERT INTO auto_dispatches(id,job_id,url,packet_json,state,armed_at)
      VALUES('sample-dispatch',?,'https://job-boards.greenhouse.io/acme/jobs/1',?,'pending',?)`)
      .run(id, JSON.stringify({resumeSha256: sha, answers: []}), at);
    assert.deepEqual(samples(store), [], 'a pending confirmation is not a sent application to rate');
    db.prepare("UPDATE auto_dispatches SET state='unknown'").run();
    assert.deepEqual(samples(store), [], 'an unknown outcome still needs verification');
    db.prepare("UPDATE auto_dispatches SET state='confirmed'").run();
    assert.equal(samples(store)[0].resumePdf, `/api/v1/artifacts/${sha}/resume.pdf`);
    store.event(id, 'sample_checked', {ok: true, dispatchId: 'sample-dispatch'});
    assert.deepEqual(samples(store), []);
    db.prepare("UPDATE auto_dispatches SET id='later-dispatch'").run();
    assert.equal(samples(store)[0].dispatchId, 'later-dispatch', 'reviewing one attempt does not hide the next');
  } finally { db.close(); }
});

test('People drafts accept approved bullets with combined fact tags', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store);
  try {
    const fact = kbJson('facts.json').facts.find((f: any) => f.id === 'chefnotes.agent');
    const post = (url: string, payload: object, method: 'POST' | 'PUT' = 'POST') =>
      app.inject({method, url: `/api/v1${url}`, payload});
    const target = await post('/targets', {company: 'Fixture AI', signal: {kind: 'launch',
      text: fact.how, url: 'https://fixture.example/launch', observedAt: Date.now()}}, 'PUT');
    assert.equal(target.statusCode, 200, target.body);
    const person = await post('/people', {company: 'Fixture AI', name: 'Alex Fixture', relationship: 'public', email: 'alex@fixture.example'});
    const r = await post(`/contacts/${person.json().id}/draft`, {intent: 'hiring_inquiry', channel: 'email'});
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().evidence.claimId, fact.id);
    const message = db.prepare('SELECT body,state FROM messages WHERE id=?').get(r.json().id) as any;
    assert.match(message.body, /In a personal project, I gave a Python cooking agent/);
    assert.doesNotMatch(message.body, /\[object Object\]/);
    assert.equal(message.state, 'draft');
  } finally { await app.close(); db.close(); }
});

test('preparation summaries follow a later fit check instead of the original batch verdict', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store);
  try {
    store.enqueue('import', 'manual', 'fit', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'});
    await new Worker(store).run(store.claim('fixture')!);
    const id = store.jobs()[0].id;
    store.event(id, 'triage', {verdict: 'SKIP'});
    const [r] = await statusOf(app, store, [{job_id: id, d: JSON.stringify({batch: 'original', verdict: 'APPLY'})}]);
    assert.deepEqual([r.verdict, r.status, r.why], ['SKIP', 'skipped', ['The fit check says SKIP']]);
  } finally { await app.close(); db.close(); }
});

test('application proof uses the current attempt and excludes undone submissions', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'proof', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'});
    await new Worker(store).run(store.claim('fixture')!);
    const id = store.jobs()[0].id;
    db.prepare(`INSERT INTO mail_receipts(message_id,received_at,from_addr,subject,kind,verdict,job_id,state,created_at,reason)
      VALUES('old-mail',1,'acme@example.test','Application received','confirmation','completed',?,'recorded',1,'fixture')`).run(id);
    store.event(id, 'submitted', {evidence: 'email'});
    assert.equal(proofOf(store, id)?.level, 'email');
    db.prepare("UPDATE job_events SET kind='submitted_earlier' WHERE job_id=? AND kind='submitted'").run(id);
    store.event(id, 'reapply', {});
    assert.equal(proofOf(store, id), null);
    store.event(id, 'submitted', {evidence: 'confirmation_page'});
    assert.equal(proofOf(store, id)?.level, 'page');
    store.event(id, 'submission_undone', {});
    assert.equal(proofOf(store, id), null);
  } finally { db.close(); }
});
