// Whole-Studio plan phase 5. Status follow-ups close by themselves on a reply or a closing, and the rest are
// one weekly line on Today, not a card each; failed imports are one list by source and reason, retried only after the
// site's own wait and 5 s apart; "possibly sent twice" is settled by your word.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {settleFollowups} from '../../apps/server/src/followups.ts';

test('status checks settle themselves; failed imports are one list; sent twice is settled', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9';
  const db = database(':memory:'), store = new Store(db), now = Date.now(), DAY = 86400000;
  for (const c of ['Acme', 'Beta', 'Gamma']) {
    store.enqueue('import', 'manual', c, {title: 'Data Engineer I', company: c, location: 'Boston, MA, US', text: 'Data Engineer I\nPython and SQL.\n0-2 years.'});
    await new Worker(store).run(store.claim('t')!);
  }
  const [a, b, c] = store.jobs().map(j => j.id), app = await createApp(store);
  const get = async (url: string) => (await app.inject(url)).json();
  const post = async (url: string, payload: Record<string, unknown>) => { const r = await app.inject({method: 'POST', url, payload}); assert.equal(r.statusCode, 200, r.body); return r.json(); };
  try {
    const check = db.prepare("INSERT INTO followups (id,job_id,kind,note,due_at,created_at) VALUES (?,?,'application','Check application status',?,?)");
    check.run('fa', a, now - DAY, now - 20 * DAY); check.run('fb', b, now - DAY, now - 20 * DAY); check.run('fc', c, now - DAY, now - 20 * DAY);
    db.prepare("INSERT INTO followups (id,job_id,kind,note,due_at,created_at) VALUES ('fm',?,'message','No reply to your note to Pat',?,?)").run(c, now - DAY, now - 5 * DAY);
    store.event(a, 'reply_received', {from: 'Acme recruiting'});
    store.event(b, 'status', {status: 'rejected'});
    assert.equal(settleFollowups(store, now), 2);
    const state = (id: string) => db.prepare('SELECT state, closed_reason FROM followups WHERE id=?').get(id) as any;
    assert.deepEqual(state('fa'), {state: 'cancelled', closed_reason: 'reply_received'});
    assert.deepEqual(state('fb'), {state: 'cancelled', closed_reason: 'rejected'});
    assert.equal(state('fc').state, 'pending', 'no answer yet: still to look at');
    // Today: message follow-ups are cards; the status check is one weekly line.
    const today = await get('/api/v1/today');
    assert.deepEqual(today.followups.map((f: any) => f.id), ['fm']);
    assert.equal(today.quietChecks, 1);
    const counts = await get('/api/v1/counts');
    assert.equal(counts.followupsDue, 1); assert.equal(counts.quietChecks, 1);
    assert.equal((await post('/api/v1/followups/looked-over', {})).closed, 1);
    assert.equal(state('fc').state, 'done'); assert.equal(state('fm').state, 'pending', 'a message follow-up is not a status check');

    // Failed imports, grouped; a site's wait is respected; retries are spaced.
    const task = db.prepare("INSERT INTO tasks (id,kind,entity_id,input_key,work_key,payload_json,state,due_at,attempts,last_error_json,created_at) VALUES (?, 'import', ?, ?, ?, ?, 'failed', ?, 3, ?, 1)");
    const fail = (id: string, from: string, msg: string, due: number) => task.run(id, from, `https://x.example/${id}`, `import:${id}`, JSON.stringify({url: `https://x.example/${id}`}), due, JSON.stringify({message: msg}));
    fail('t1', 'speedyapply', 'Source returned HTTP 429.', now - DAY); fail('t2', 'speedyapply', 'Source returned HTTP 429; retry after 3600.', now + 3600e3);
    fail('t3', 'manual', 'This page has no job text a server can read (it may need sign-in or JavaScript).', now - DAY);
    const groups = (await get('/api/v1/imports/failed')).groups;
    const slow = groups.find((g: any) => g.from === 'SpeedyApply new-grad list');
    assert.deepEqual([slow.why, slow.n, slow.ready], ['The site asked Studio to slow down (429)', 2, 1]);
    assert.equal(groups.find((g: any) => g.from === 'Links you imported').why, 'The page shows no job text without sign-in: paste the description in Import');
    assert.equal((await post('/api/v1/imports/failed', {key: slow.key, action: 'retry'})).changed, 1, 'only the one past its wait');
    const t = (id: string) => db.prepare('SELECT state, due_at FROM tasks WHERE id=?').get(id) as any;
    assert.equal(t('t1').state, 'queued'); assert.equal(t('t2').state, 'failed');
    assert.equal((await post('/api/v1/imports/failed', {key: slow.key, action: 'clear'})).changed, 1);
    assert.equal(t('t2').state, 'cancelled');

    // Possibly sent twice: your word settles it, and it leaves Today.
    db.prepare("INSERT INTO mail_receipts (message_id,received_at,from_addr,subject,kind,verdict,job_id,reason,state,created_at) VALUES ('m2',?,'no-reply@acme.example','We received your application','confirmation','completed',?,'a second confirmation','duplicate',?)").run(now, c, now);
    await post('/api/v1/mail-receipts/m2/settle', {answer: 'once'});
    assert.equal((db.prepare("SELECT state FROM mail_receipts WHERE message_id='m2'").get() as any).state, 'duplicate_once');
    assert.equal((db.prepare("SELECT json_extract(details_json,'$.answer') a FROM job_events WHERE job_id=? AND kind='applied_twice_settled'").get(c) as any).a, 'once');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/mail-receipts/m2/settle', payload: {answer: 'twice'}})).statusCode, 409, 'settled once');
  } finally { await app.close(); }
});
