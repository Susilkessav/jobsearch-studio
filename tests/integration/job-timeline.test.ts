// One timeline per job (dashboard plan phase 9): what happened, newest first, in plain words; internal steps
// (form reads, each Auto-apply step) are left out; an unknown job is a 404.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

test('job timeline: found, fit check, resume, submitted, reply; internal steps left out', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'ext-1', {title: 'Data Engineer', company: 'Acme', location: 'Boston, MA, US', text: 'Python and SQL.', url: 'https://acme.example/jobs/1'});
  await new Worker(store).run(store.claim('t')!);
  const id = store.jobs()[0].id, app = await createApp(store);
  try {
    store.event(id, 'triage', {verdict: 'APPLY-WITH-REFERRAL'});
    store.event(id, 'form_schema', {fields: []});
    store.event(id, 'resume_drafted', {});
    store.event(id, 'resume_linked', {});
    store.event(id, 'auto_step', {step: 'open'});
    store.event(id, 'submitted', {evidence: 'email'});
    store.event(id, 'reply_received', {from: 'Pat at Acme'});
    const r = await app.inject(`/api/v1/jobs/${id}/timeline`);
    assert.equal(r.statusCode, 200);
    const says = r.json().events.map((e: any) => e.say);
    assert.deepEqual(says.slice(0, 5), ['Reply from Pat at Acme', 'Submitted (confirmation email)', 'Resume approved', 'Resume drafted', 'Fit check: apply with a referral']);
    assert.equal(says.at(-1), 'Found');
    assert.ok(!r.json().events.some((e: any) => ['form_schema', 'auto_step'].includes(e.kind)), 'internal steps are left out');
    assert.equal((await app.inject('/api/v1/jobs/nope/timeline')).statusCode, 404);
  } finally { await app.close(); }
});
