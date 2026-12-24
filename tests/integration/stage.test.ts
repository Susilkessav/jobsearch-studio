// Application stage, posting availability and the packet frozen at submission (production plan F03).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {tracking} from '../../apps/server/src/tracking.ts';

test('Stage follows the evidence, your status wins, posting removal is separate, and the submitted packet stays as sent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-stage-')), db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'stage', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); tracking(app, store, undefined, dir);
  const t = async () => (await app.inject({url: `/api/v1/jobs/${jobId}/tracking`})).json();
  const stage = async () => { const s = (await t()).stage; return [s.stage, s.posting]; };
  try {
    assert.deepEqual(await stage(), ['discovered', 'listed']);
    db.prepare("INSERT INTO job_user_state (job_id,state,updated_at) VALUES (?,'saved',1) ON CONFLICT(job_id) DO UPDATE SET state='saved'").run(jobId);
    assert.deepEqual(await stage(), ['saved', 'listed']);
    store.event(jobId, 'autofill', {attempt: 'a1', url: 'https://x', summary: {filled: 3, coverAttached: false}});
    assert.deepEqual(await stage(), ['preparing', 'listed'], 'a Fill is preparing, never submitted');
    store.event(jobId, 'resume_linked', {folder: 'x', pdfSha256: 'p'});
    assert.deepEqual(await stage(), ['ready', 'listed']);
    db.prepare("INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,'q1','Why Acme?','Because pipelines',1)").run(jobId);
    const r = await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/submitted`, payload: {evidence: 'user_report', attempt: 'a1'}});
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(await stage(), ['submitted', 'listed']);
    db.prepare("UPDATE job_answers SET value='Changed later' WHERE job_id=?").run(jobId);        // you edit after applying
    const sent = (await t()).events.find((e: any) => e.kind === 'submitted').packet;
    assert.deepEqual(sent.answers, [{id: 'q1', label: 'Why Acme?', value: 'Because pipelines'}], 'the packet keeps what was sent');
    assert.equal(sent.jobVersion.number, 1); assert.equal(sent.attempt, 'a1'); assert.equal(sent.coverPdfSha256, null, 'no cover letter was attached');
    store.event(jobId, 'not_listed', {});
    assert.deepEqual(await stage(), ['submitted', 'removed'], 'a removed posting does not change the stage');
    await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/status`, payload: {status: 'interviewing'}});
    assert.deepEqual(await stage(), ['interviewing', 'removed'], 'your status wins');
    store.event(jobId, 'status_cleared', {});
    assert.deepEqual(await stage(), ['submitted', 'removed']);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Reapply: the earlier submission is kept as history with its packet; a new attempt can be submitted and undone alone', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 're', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const dir = mkdtempSync(join(tmpdir(), 'studio-re-')), app = Fastify(); tracking(app, store, undefined, dir);
  const {mailReceipts} = await import('../../apps/server/src/mail.ts'); mailReceipts(app, store);
  const post = (url: string, payload: object = {}) => app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}${url}`, payload});
  const stage = async () => (await app.inject({url: `/api/v1/jobs/${jobId}/tracking`})).json().stage.stage;
  try {
    assert.equal((await post('/reapply')).statusCode, 409, 'nothing to reapply after');
    assert.equal((await post('/submitted', {evidence: 'user_report'})).statusCode, 200);
    assert.equal((await post('/submitted', {evidence: 'user_report'})).statusCode, 409, 'one submission per attempt');
    assert.equal((await post('/reapply')).statusCode, 200);
    assert.equal(await stage(), 'preparing');
    assert.equal((await post('/submitted', {evidence: 'user_report'})).statusCode, 200, 'the new attempt can be submitted');
    assert.equal(await stage(), 'submitted');
    const kinds = () => (db.prepare("SELECT kind FROM job_events WHERE job_id=? AND kind IN ('submitted','submitted_earlier') ORDER BY created_at").all(jobId) as any[]).map(r => r.kind);
    assert.deepEqual(kinds(), ['submitted_earlier', 'submitted']);
    assert.equal((await post('/submitted/undo')).statusCode, 200);
    assert.deepEqual(kinds(), ['submitted_earlier'], 'undo removes only the new attempt; the earlier one stays');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
