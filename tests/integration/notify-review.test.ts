// Backlog item 10. Notifications: the first check only remembers what is already waiting; after that, only new items,
// summed up in one notification, never repeated; Off sends nothing. The weekly review: applications with no answer in
// 14+ days, and resumes approved 7+ days ago and not applied with.
import {weekStart} from '../../apps/server/src/counts.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {notifyRoutes, notifyTick, summary} from '../../apps/server/src/notify.ts';
import {weeklyReview} from '../../apps/server/src/insights.ts';

const DAY = 86400000;
const add = async (store: Store, company: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python and SQL. '.repeat(20)}); await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };

test('notifications: new items only, one summary, never repeated, and Off sends nothing', async () => {
  const db = database(':memory:'), store = new Store(db), sent: string[] = [], note = (_t: string, x: string) => { sent.push(x); };
  const app = Fastify(); notifyRoutes(app, store);
  try {
    const a = await add(store, 'Zoox'), b = await add(store, 'Adyen');
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','left_for_you',1,1)").run(a);
    assert.equal(notifyTick(store, note), null, 'the first check remembers what is already waiting, quietly');
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','would_submit',1,1)").run(b);
    db.prepare("INSERT INTO messages (id,job_id,channel,direction,state,body,created_at) VALUES ('m1',?,'email','in','received','Thanks, let us talk',?)").run(a, Date.now());
    assert.equal(notifyTick(store, note), '1 reply (Zoox) · 1 application to finish (Adyen)');
    assert.equal(notifyTick(store, note), null, 'not repeated');
    assert.equal(sent.length, 1);
    await app.inject({method: 'PUT', url: '/api/v1/notifications', payload: {on: false}});
    db.prepare("INSERT INTO messages (id,job_id,channel,direction,state,body,created_at) VALUES ('m2',?,'email','in','received','Hello',?)").run(b, Date.now());
    assert.equal(notifyTick(store, note), null, 'Off sends nothing');
    assert.equal(summary([{key: 'x', kind: 'followup', company: 'Kira'}]), '1 follow-up due (Kira)');
  } finally { await app.close(); db.close(); }
});

test('weekly review: stalled applications and approved resumes not applied with', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  try {
    const old = await add(store, 'Oldco'), heard = await add(store, 'Heardco'), ready = await add(store, 'Readyco'), fresh = await add(store, 'Freshco');
    // Freshco went out this week (since Monday, as everywhere: counts.ts), at most 3 days ago.
    for (const [j, at] of [[old, now - 20 * DAY], [heard, now - 20 * DAY], [fresh, Math.max(weekStart(now), now - 3 * DAY)]] as const) { store.event(j, 'submitted', {}); db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='submitted'").run(at, j); }
    db.prepare("INSERT INTO messages (id,job_id,channel,direction,state,body,created_at) VALUES ('r1',?,'email','in','received','We would like to chat',?)").run(heard, Math.max(weekStart(now), now - DAY));
    db.prepare("INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('ar',?,'t','p','f','manual','{}','x/',?,1)").run(ready, now - 9 * DAY);
    store.event(ready, 'resume_linked', {});
    const r = weeklyReview(store, now);
    assert.deepEqual(r.stalled.map(x => [x.company, x.days]), [['Oldco', 20]], 'Heardco answered; Freshco is only 3 days in');
    assert.deepEqual(r.unapplied.map(x => x.company), ['Readyco']);
    assert.deepEqual([r.week.submitted, r.week.replies], [1, 1]);
  } finally { db.close(); }
});
