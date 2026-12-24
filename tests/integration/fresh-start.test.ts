// Fresh start archives what you have not applied to and clears what waited on it; applications stay; a dry run
// changes nothing; afterwards a job is prepared only when you ask (triage alone drafts nothing and queues nothing).
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store, relevantJob} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {enroll, autoPrepare} from '../../apps/server/src/auto.ts';
import {freshStart} from '../../ops/fresh-start.ts';

test('Fresh start: unapplied jobs are archived and their queue cleared; applications stay; dry run changes nothing', async () => {
  const db = database(':memory:'), store = new Store(db), worker = new Worker(store);
  for (const company of ['Applied Co', 'Queued Co', 'Plain Co', 'Gone Co']) {
    store.enqueue('import', 'manual', company, {title: 'Software Engineer', company, location: 'US', text: `Python and SQL pipelines at ${company}.`});
    await worker.run(store.claim('t')!);
  }
  const job = (company: string) => store.jobs().find(j => j.company === company)!;
  store.event(job('Applied Co').id, 'submitted', {evidence: 'user_report'});
  enroll(store, job('Applied Co').id, 'APPLY'); enroll(store, job('Queued Co').id, 'APPLY');
  store.enqueue('tailor', job('Queued Co').id, 'draft');
  store.userState(job('Gone Co').id, 'dismissed', job('Gone Co').userRevision);
  const queue = () => Object.fromEntries((db.prepare('SELECT job_id, state FROM auto_apply').all() as any[]).map(r => [store.job(r.job_id)!.company, r.state]));
  try {
    const dry = freshStart(store, false);
    assert.deepEqual([dry.archive, dry.queueCleared, dry.tasksCancelled, dry.kept, dry.alreadyArchived], [2, 1, 1, {submitted: 1}, 1]);
    assert.deepEqual([job('Queued Co').userState === 'dismissed', queue()['Queued Co'], autoPrepare(store)], [false, 'waiting_resume', true], 'a dry run changes nothing');

    const done = freshStart(store, true);
    assert.deepEqual([done.archive, done.failed], [2, 0]);
    assert.deepEqual(['Applied Co', 'Queued Co', 'Plain Co'].map(c => job(c).userState === 'dismissed'), [false, true, true]);
    assert.deepEqual(queue(), {'Applied Co': 'waiting_resume', 'Queued Co': 'removed'});
    assert.equal((db.prepare("SELECT state FROM tasks WHERE kind='tailor'").get() as any).state, 'cancelled');
    assert.equal(store.jobs().filter(relevantJob).some(j => j.company !== 'Applied Co'), false, 'nothing archived is left in the Inbox');
    assert.equal(autoPrepare(store), false, 'from now on jobs are prepared when you ask');
    assert.equal(freshStart(store, false).archive, 0, 'a second run finds nothing left');
  } finally { db.close(); }
});

test('Fresh start, started only: applications in progress are cleared; jobs you never started stay in the Inbox', async () => {
  const db = database(':memory:'), store = new Store(db), worker = new Worker(store);
  for (const company of ['Queued Co', 'Drafted Co', 'Untouched Co']) {
    store.enqueue('import', 'manual', company, {title: 'Software Engineer', company, location: 'US', text: `Python and SQL pipelines at ${company}.`});
    await worker.run(store.claim('t')!);
  }
  const job = (company: string) => store.jobs().find(j => j.company === company)!;
  enroll(store, job('Queued Co').id, 'APPLY');
  store.event(job('Drafted Co').id, 'resume_drafted', {ok: true});
  try {
    const done = freshStart(store, true, true);
    assert.deepEqual([done.archive, done.queueCleared, done.kept], [2, 1, {'not started': 1}]);
    assert.deepEqual(['Queued Co', 'Drafted Co', 'Untouched Co'].map(c => job(c).userState === 'dismissed'), [true, true, false]);
  } finally { db.close(); }
});
