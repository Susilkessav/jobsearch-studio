// Steady applying phase 9 (docs/archive/STEADY-APPLYING.md): the odds meter and the lane breakdown. A seeded week:
// what was sent this week, the interviews that's worth at the market's 3% until 200 are sent (then your own rate), the
// real interviews, and Insights' "By lane" counting each application under the lane that sent it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {funnel, odds} from '../../apps/server/src/insights.ts';

test('odds: this week at 3%, real interviews, your own rate after 200; lanes in Insights', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now(), DAY = 86400000;
  const add = async (n: number) => { store.enqueue('import', 'manual', `j${n}`, {title: 'Data Engineer', company: `Co ${n}`, location: 'US', text: 'Python.'});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === `Co ${n}`)!.id; };
  const sendAt = (id: string, at: number) => { store.event(id, 'submitted', {evidence: 'user_report'}); db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='submitted'").run(at, id); };
  try {
    const ids: string[] = []; for (let n = 0; n < 12; n++) ids.push(await add(n));
    // 10 this week (now, minutes apart), 2 a month ago; one interview.
    ids.slice(0, 10).forEach((id, i) => sendAt(id, now - i * 60000));
    ids.slice(10).forEach(id => sendAt(id, now - 30 * DAY));
    store.event(ids[11], 'status', {status: 'interviewing'});
    db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='status'").run(now, ids[11]);
    let o = odds(store, now);
    assert.deepEqual([o.thisWeek, o.total, o.interviews, o.own, o.rate, o.expectedThisWeek, o.untilOwn], [10, 12, 1, false, 0.03, 0.3, 188]);

    // Lanes: one sent by rule (lane C), one you saved (lane A), the rest you approved (lane B).
    store.event(ids[0], 'lane_c', {}); store.userState(ids[1], 'saved', (store.job(ids[1]) as any).userRevision);
    const lanes = funnel(store, now).byLane;
    assert.deepEqual([lanes['C · picked and sent by your rule'].n, lanes['A · hand-picked (saved)'].n, lanes['B · you approved it'].n], [1, 1, 10]);
    assert.equal(lanes['B · you approved it'].interview, 1);

    // After 200 sent, your own rate replaces the market's: 1 interview in 200 is 0.5%.
    for (let n = 12; n < 200; n++) sendAt(await add(n), now - 40 * DAY);
    o = odds(store, now);
    assert.deepEqual([o.total, o.own, o.rate, o.untilOwn], [200, true, 0.005, 0]);
  } finally { db.close(); }
});
