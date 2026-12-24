// System status: Recent activity lists what just happened (fills, auto-apply runs, sends), newest first, so checking a
// live test is one look instead of database queries.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

test('System status: Recent activity shows fills, auto-apply outcomes and sends, newest first', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'tw', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: 'Python and SQL pipelines.'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  db.prepare("INSERT INTO contacts (id,company_key,name,relationship,source,created_at) VALUES ('c1','twitch','Yao Xie','public','user',1)").run();
  db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES ('m1',?,'c1','linkedin','out','sent','Hi Yao',3,3)").run(jobId);
  const at = (kind: string, d: object, t: number) => db.prepare('INSERT INTO job_events (id,job_id,event_key,kind,details_json,created_at) VALUES (?,?,?,?,?,?)').run(`e${t}`, jobId, `k${t}`, kind, JSON.stringify(d), t);
  at('autofill', {summary: {filled: 34, requiredOpen: 0}}, 1); at('auto_apply', {outcome: 'left_for_you', reason: '20 required field(s) are still open'}, 2); at('message_sent', {messageId: 'm1', channel: 'linkedin', kind: 'engineer', box: 'note'}, 3);
  const app = await createApp(store);
  try {
    const r = (await app.inject({url: '/api/v1/system-status', headers: {host: '127.0.0.1:4328'}})).json().recent;
    assert.deepEqual(r.slice(0, 3).map((x: any) => x.what), ['Sent a connection note (engineer) to Yao Xie', 'Auto-apply: left for you (20 required field(s) are still open)', 'Fill: 34 filled, 0 required open']);
    assert.equal(r[0].job, 'Twitch · Software Engineer');
  } finally { await app.close(); db.close(); }
});
