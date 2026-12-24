// How sure is Studio: each rate is counted from your own decisions, with how many stand behind it. Jobs cleared
// out in bulk, or picked and sent by your rule, are not decisions about the rating.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {howSure} from '../../apps/server/src/sure.ts';

test('each kind of guess is counted from what you decided, not from clear-outs or Studio\'s own picks', () => {
  const db = database(':memory:'), store = new Store(db), t = Date.parse('2026-12-01T12:00:00Z'), MIN = 60000; let n = 0;
  const event = (job: string, kind: string, at: number, d: object = {}) => { const id = `e${++n}`; db.prepare('INSERT INTO job_events (id,event_key,job_id,kind,details_json,created_at) VALUES (?,?,?,?,?,?)').run(id, id, job, kind, JSON.stringify(d), at); };
  const job = (verdict: string) => { const id = `j${++n}`; db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES (?,'opening',1,1)").run(id); event(id, 'triage', t, {verdict}); return id; };
  const skip = (id: string, at: number) => db.prepare("INSERT INTO job_user_state(job_id,state,updated_at) VALUES (?,'dismissed',?)").run(id, at);
  const row = (key: string) => { const r = howSure(store).find(x => x.key === key)!; return [r.right, r.checked]; };
  try {
    assert.ok(howSure(store).every(r => r.checked === 0), 'nothing decided: no rate');
    skip(job('SKIP'), t + 5 * MIN); skip(job('APPLY'), t + 6 * MIN);
    event(job('APPLY-WITH-REFERRAL'), 'submitted', t + 7 * MIN); const against = job('SKIP'); event(against, 'submitted', t + 8 * MIN);
    for (let i = 0; i < 21; i++) skip(job('SKIP'), t + 60 * MIN + i); // one minute's clear-out
    const lane = job('APPLY'); event(lane, 'lane_c', t + MIN); event(lane, 'submitted', t + 2 * MIN);
    assert.deepEqual([row('skip'), row('apply')], [[1, 2], [1, 2]]);
    event(against, 'triage', t + 9 * MIN, {verdict: 'APPLY'}); assert.deepEqual(row('skip'), [1, 2], 'the rating you had when you sent it');
    // The newest draft against what you saved; one with no saved answer isn't counted.
    event(against, 'answer_drafts', t, {drafts: [{id: 'why', value: 'Old.'}, {id: 'how', value: 'By hand.'}, {id: 'open', value: 'x'}]}); event(against, 'answer_drafts', t + 1, {drafts: [{id: 'why', value: 'I like  the work.'}]});
    for (const [f, v] of [['why', 'I like the work.'], ['how', 'With tools.']]) db.prepare('INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,?,?,?,1)').run(against, f, f, v);
    assert.deepEqual(row('drafts'), [1, 2]);
    event(lane, 'sample_checked', t, {ok: true}); event(against, 'sample_checked', t, {ok: false}); assert.deepEqual(row('samples'), [1, 2]);
    db.prepare("INSERT INTO field_reviews VALUES (?,'a',12,'[]',1), (?,'b',9,'[\"Phone\"]',1)").run(lane, against); assert.deepEqual(row('forms'), [1, 2]);
  } finally { db.close(); }
});
