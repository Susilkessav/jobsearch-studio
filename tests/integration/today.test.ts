// F01 Today: each job once (auto-apply items first), unfinished applications, snooze and dismiss, closed jobs gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {tracking} from '../../apps/server/src/tracking.ts';

const DAY = 86400000;
test('Today: one item per job, unfinished applications, snooze and dismiss, closed jobs drop out', async () => {
  const db = database(':memory:'), store = new Store(db); let t = Date.parse('2026-11-10T09:00:00Z');
  const add = async (c: string) => { store.enqueue('import', 'manual', c, {title: 'Data Engineer', company: c, location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === c)!.id; };
  const a = await add('Alpha'), b = await add('Beta'), c = await add('Gamma');
  const app = Fastify(); tracking(app, store, () => t);
  const today = async () => (await app.inject({url: '/api/v1/today'})).json();
  const ids = (rows: any[]) => rows.map((r: any) => r.job_id).sort();
  try {
    // Alpha: approved resume and auto-apply waiting for outreach -> shown once, under auto-apply only.
    db.prepare("INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('ar1',?,'t','p','f','manual','{}','artifacts/p/',1,1)").run(a);
    store.event(a, 'resume_linked', {});
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY-WITH-REFERRAL','waiting_outreach',1,1)").run(a);
    // Beta: a Fill 3 days ago, not submitted -> unfinished. Gamma: a Fill an hour ago -> not yet.
    for (const [j, ago] of [[b, 3 * DAY], [c, 3600000]] as const) { store.event(j, 'autofill', {}); db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='autofill'").run(t - ago, j); }
    let d = await today();
    assert.deepEqual(ids(d.auto), [a]); assert.deepEqual(d.readyToSubmit, [], 'the same job is not repeated under Ready');
    assert.deepEqual(ids(d.unfinished), [b]);
    // Snooze Beta 3 days; dismiss Alpha's auto item (then Alpha's next need, Ready, shows).
    await app.inject({method: 'POST', url: '/api/v1/today/hide', payload: {key: `unfinished:${b}`, days: 3}});
    await app.inject({method: 'POST', url: '/api/v1/today/hide', payload: {key: `auto:${a}`}});
    d = await today();
    assert.deepEqual([d.unfinished.length, d.auto.length, ids(d.readyToSubmit)], [0, 0, [a]]);
    t += 4 * DAY; d = await today();
    assert.deepEqual(ids(d.unfinished), [b, c].sort(), 'the snooze ends; Gamma is now unfinished too');
    // Rejected: gone from Today.
    store.event(b, 'status', {status: 'rejected'}); d = await today();
    assert.deepEqual(ids(d.unfinished), [c]);
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/today/hide', payload: {key: 'bad key'}})).statusCode, 400);
  } finally { await app.close(); db.close(); }
});

test("Today's plan: newest first, then best fit, at most 5; a company at its limit is left out; referral jobs to reach out to", async () => {
  const db = database(':memory:'), store = new Store(db); const t = Date.parse('2026-11-10T09:00:00Z');
  const add = async (company: string, title: string) => { store.enqueue('import', 'manual', `${company}${title}`, {title, company, location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company && j.title === title)!.id; };
  const triage = (id: string, verdict: string, f: number) => store.event(id, 'triage', {verdict, priority: `MEDIUM (${f}/100)`});
  const app = Fastify(); tracking(app, store, () => t);
  try {
    const ids: Record<string, string> = {};
    for (const [co, f] of [['A', 40], ['B', 90], ['C', 70], ['D', 60], ['E', 50], ['F', 30]] as const) { ids[co] = await add(co, 'Data Engineer'); triage(ids[co], 'APPLY', f); }
    // one employer already has 2 applications scheduled: a third one employer job isn't in the plan.
    for (const n of ['T1', 'T2']) { const id = await add('Twitch', `Data Engineer ${n}`); db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','scheduled',1,1)").run(id); }
    const t3 = await add('Twitch', 'Data Engineer T3'); triage(t3, 'APPLY', 99);
    // A referral job waiting for outreach.
    const r = await add('Refco', 'Data Engineer'); triage(r, 'APPLY-WITH-REFERRAL', 80);
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY-WITH-REFERRAL','waiting_outreach',1,1)").run(r);
    db.prepare('UPDATE jobs SET first_seen_at=1').run(); // all found at once: the fit decides
    const p = (await app.inject({url: '/api/v1/today'})).json().plan;
    assert.deepEqual(p.apply.map((x: any) => x.company), ['B', 'C', 'D', 'E', 'A'], 'found at once: best fit first, five a day');
    assert.equal(p.apply[0].next, 'Prepare the resume.');
    assert.ok(!p.apply.some((x: any) => x.jobId === t3) && p.heldByLimit === 1, 'the third Twitch job is left out (fit 99 or not)');
    assert.deepEqual(p.reach.map((x: any) => [x.company, x.next]), [['Refco', 'Message 2–3 people at Refco']]);
    assert.equal(p.moreToApply, 1);
    assert.deepEqual(p.done, {submitted: 0, sent: 0});
    // A startup you target (fit 60) moves ahead of a plain fit-70 job; a skipped target gets no bonus.
    db.prepare("INSERT INTO targets (company_key,company,status,created_at,updated_at) VALUES ('d','D','researching',1,1),('e','E','skip',1,1)").run();
    const p2 = (await app.inject({url: '/api/v1/today'})).json().plan;
    assert.deepEqual(p2.apply.map((x: any) => x.company), ['B', 'D', 'C', 'E', 'A']);
    // Done today: one submission today and one yesterday; one message sent today.
    store.event(ids.B, 'submitted', {}); store.event(ids.C, 'submitted', {});
    db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='submitted'").run(t - 1800000, ids.B);
    db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='submitted'").run(t - 2 * DAY, ids.C);
    db.prepare("INSERT INTO messages (id,job_id,channel,direction,state,body,created_at,sent_at) VALUES ('m1',?,'email','out','sent','hi',?,?)").run(ids.D, t - 60000, t - 60000);
    assert.deepEqual((await app.inject({url: '/api/v1/today'})).json().plan.done, {submitted: 1, sent: 1});
  } finally { await app.close(); db.close(); }
});
