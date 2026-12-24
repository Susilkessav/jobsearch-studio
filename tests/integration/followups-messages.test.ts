// Message follow-ups close by themselves too (dashboard plan phase 7): when the person replied, the job closed
// or you skipped it, and any reminder more than 30 days past due. An interview keeps a note to a person open.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {settleFollowups} from '../../apps/server/src/followups.ts';

test('message follow-ups: reply, skipped job, rejection and 30 days close them; an interview and a fresh one stay', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now(), DAY = 86400000;
  for (const c of ['Acme', 'Beta', 'Gamma', 'Delta']) {
    store.enqueue('import', 'manual', c, {title: 'Data Engineer I', company: c, location: 'Boston, MA, US', text: 'Data Engineer I\nPython and SQL.\n0-2 years.'});
    await new Worker(store).run(store.claim('t')!);
  }
  const ids = Object.fromEntries(store.jobs().map(j => [j.company, j.id]));
  db.prepare("INSERT INTO contacts (id,name,relationship,source,created_at) VALUES ('pat','Pat','public','user',?)").run(now - 30 * DAY);
  const add = db.prepare("INSERT INTO followups (id,job_id,contact_id,kind,note,due_at,created_at) VALUES (?,?,?,'message','No reply yet',?,?)");
  add.run('replied', ids.Acme, 'pat', now - DAY, now - 10 * DAY);
  add.run('skipped', ids.Beta, null, now - DAY, now - 10 * DAY);
  add.run('interview', ids.Gamma, null, now - DAY, now - 10 * DAY);
  add.run('old', ids.Delta, null, now - 31 * DAY, now - 40 * DAY);
  add.run('fresh', ids.Delta, null, now - DAY, now - 3 * DAY);
  db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at) VALUES ('m1',NULL,'pat','linkedin','in','received','Thanks!',?)").run(now - 2 * DAY);
  const beta = store.job(ids.Beta)!; assert.ok(store.userState(ids.Beta, 'dismissed', beta.userRevision));
  store.event(ids.Gamma, 'status', {status: 'interviewing'});

  assert.equal(settleFollowups(store, now), 3);
  const why = (id: string) => (db.prepare('SELECT state, closed_reason FROM followups WHERE id=?').get(id) as any);
  assert.deepEqual(why('replied'), {state: 'cancelled', closed_reason: 'reply_received'}, 'Pat answered, about any job');
  assert.deepEqual(why('skipped'), {state: 'cancelled', closed_reason: 'job_skipped'});
  assert.deepEqual(why('old'), {state: 'cancelled', closed_reason: 'no_answer_30d'});
  assert.equal(why('interview').state, 'pending', 'a person may be how you got the interview');
  assert.equal(why('fresh').state, 'pending');

  store.event(ids.Gamma, 'status', {status: 'rejected'});
  assert.equal(settleFollowups(store, now), 1);
  assert.deepEqual(why('interview'), {state: 'cancelled', closed_reason: 'rejected'});
});
