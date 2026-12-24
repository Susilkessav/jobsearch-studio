// A restart never cuts off an application (two did). It holds new runs, waits for the running ones and for a
// Submit still being confirmed, then goes ahead. The hold ends by itself, an unknown outcome or a run whose claim has
// ended isn't waited for, the Auto-apply mode isn't touched, and after 30 minutes it gives up instead of stopping one.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes} from '../../apps/server/src/auto.ts';
import {waitForRuns} from '../../ops/service.ts';

const MIN = 60000;

async function setup() {
  const db = database(':memory:'), store = new Store(db), clock = {t: Date.now()}, said: string[] = [];
  const add = async (company: string) => {
    store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python', url: `https://job-boards.greenhouse.io/${company.toLowerCase()}/jobs/1`});
    await new Worker(store).run(store.claim('t')!); const id = store.jobs().find(j => j.company === company)!.id;
    db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES (?,?,?,'t','f','manual','{}','x',1,1)").run(company, id, 'a'.repeat(64));
    return id;
  };
  const a = await add('Acme'), b = await add('Beta'), app = Fastify(); autoRoutes(app, store, () => clock.t, () => 'key');
  const next = async () => (await app.inject({method: 'POST', url: '/api/v1/auto/next', headers: {origin: 'chrome-extension://abc', 'content-type': 'application/json'}, payload: {}})).json();
  await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'trial'}});
  for (const id of [a, b]) await app.inject({method: 'POST', url: `/api/v1/jobs/${id}/auto`, payload: {action: 'schedule'}});
  // Each wait moves the clock on; step says what happens meanwhile.
  const wait = (step: (i: number) => unknown = () => {}, ms = 2000) => { let i = 0;
    return waitForRuns(db, {now: () => clock.t, say: m => said.push(m), sleep: async () => { clock.t += ms; await step(++i); }}); };
  const free = (id: string) => db.prepare("UPDATE auto_apply SET state='left_for_you', lease_until=NULL WHERE job_id=?").run(id);
  return {db, clock, said, a, b, next, wait, free, close: async () => { await app.close(); db.close(); }};
}

test('a restart holds new runs and waits for the running one', async () => {
  const s = await setup();
  try {
    const first = (await s.next()).jobId; assert.ok(first, 'one application starts');
    s.clock.t += 6 * MIN; // past any gap between runs: only the hold can stop the second
    const held: unknown[] = [];
    let checks = 0;
    assert.equal(await s.wait(async i => { checks = i; held.push((await s.next()).none); if (i === 10) s.free(first); }), true);
    assert.equal(checks, 10, 'it waited until the run finished, longer than one hold');
    assert.ok(held.every(Boolean), 'nothing new started meanwhile');
    assert.equal(s.said.length, 1, 'said once'); assert.match(s.said[0], /1 running application /);
    assert.equal((await s.next()).none, true, 'the hold still covers the restart itself');
    assert.equal((await s.next()).mode, 'trial', 'the mode is untouched');
    s.clock.t += 15000;
    assert.equal((await s.next()).jobId, first === s.a ? s.b : s.a, 'then the next one starts by itself');
  } finally { await s.close(); }
});

test('a run handed out just as the hold is set is seen', async () => {
  const s = await setup();
  try {
    let checks = 0;
    await s.wait(i => { checks = i; if (i === 1) s.db.prepare("UPDATE auto_apply SET state='running', lease_until=? WHERE job_id=?").run(s.clock.t + 25 * MIN, s.a); if (i === 3) s.free(s.a); });
    assert.equal(checks, 3);
  } finally { await s.close(); }
});

test('a Submit being confirmed is waited for; an unknown outcome or an ended claim is not', async () => {
  const s = await setup();
  try {
    s.db.prepare("INSERT INTO auto_dispatches (id,job_id,fill_attempt,url,packet_json,state,armed_at) VALUES ('d',?,'f','https://x.example','{}','pending',?)").run(s.a, s.clock.t);
    let checks = 0;
    assert.equal(await s.wait(i => { checks = i; if (i === 4) s.db.prepare("UPDATE auto_dispatches SET state='unknown',reason='r'").run(); }), true);
    assert.equal(checks, 4);
    s.db.prepare("UPDATE auto_apply SET state='running', lease_until=? WHERE job_id=?").run(s.clock.t - 1, s.b);
    assert.equal(await s.wait(i => { checks = i; }), true); assert.equal(checks, 1);
  } finally { await s.close(); }
});

test('after 30 minutes it gives up rather than stop a run', async () => {
  const s = await setup();
  try {
    assert.equal(await s.wait(() => { s.db.prepare("UPDATE auto_apply SET state='running', lease_until=? WHERE job_id=?").run(s.clock.t + MIN, s.a); }, MIN), false);
  } finally { await s.close(); }
});
