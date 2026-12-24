// Working now: what Studio is doing is listed with its job while it runs, a step inside it is shown as that
// work's step (not a second line), waiting for the model is said, and it is gone when it finishes. The endpoint adds
// Auto-apply filling a form, what waits its turn, the next Auto-apply run and today's failures.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {activity, background, labelled, queued, resetModelQueue} from '../../apps/server/src/model-queue.ts';
import {taskRoutes} from '../../apps/server/src/tasks.ts';

test('Working now: each piece of work with its job, its current step, and whether it waits for the model', async () => {
  resetModelQueue();
  let release!: () => void, seen: any[] = [];
  const hold = new Promise<void>(r => { release = r; });
  // Something else holds the model, so the resume's polish waits its turn.
  const other = queued(() => hold);
  const work = background('Writing the resume', () => labelled('Polishing the resume', async () => { await queued(async () => {}); }), 'job-1');
  await new Promise(r => setTimeout(r, 10));
  seen = activity();
  assert.deepEqual(seen.map(d => [d.label, d.jobId, d.step, d.queued]), [['Writing the resume', 'job-1', 'Polishing the resume', true]], 'one line, its step, waiting for the model');
  release(); await other; await work;
  assert.deepEqual(activity(), [], 'gone when it finishes');
});

test('The activity endpoint: running work with job names, Auto-apply filling, the queue, the next run and failures', async () => {
  resetModelQueue();
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  store.enqueue('import', 'manual', 'a', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python.'});
  await new Worker(store).run(store.claim('t')!);
  const job = store.jobs()[0].id, now = Date.now();
  db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','running',?,?)").run(job, now, now - 120000);
  store.enqueue('triage', job, 'k1');
  taskRoutes(app, store);
  let release!: () => void; const hold = new Promise<void>(r => { release = r; });
  const work = labelled('Writing the cover letter', () => hold, job);
  try {
    const a = (await app.inject({url: '/api/v1/activity'})).json();
    assert.deepEqual(a.working.map((w: any) => [w.what, w.job]), [['Auto-apply is filling the form', 'Acme · Data Engineer'], ['Writing the cover letter', 'Acme · Data Engineer']]);
    assert.ok(a.working[0].seconds >= 120);
    assert.deepEqual(a.waiting, [{what: 'Checking the fit', n: 1}]);
    assert.equal(a.nextAuto, null); assert.equal(a.failed, 0);
  } finally { release(); await work; await app.close(); db.close(); }
});
