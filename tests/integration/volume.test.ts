import {approveFixtureResume} from './approved-artifact.ts';
// Steady applying phase 8 (docs/archive/STEADY-APPLYING.md): volume plumbing. Runs for one employer's board never
// overlap and start at most every 5 minutes; other employers (even on Greenhouse) may run at the same time; the same job
// run again is not held back; and the daily cap still stops automatic submission.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes, runKey} from '../../apps/server/src/auto.ts';

test('runKey: one employer\'s board, not the whole platform', () => {
  assert.equal(runKey('https://job-boards.greenhouse.io/Acme/jobs/1'), 'job-boards.greenhouse.io/acme');
  assert.notEqual(runKey('https://job-boards.greenhouse.io/acme/jobs/1'), runKey('https://job-boards.greenhouse.io/initech/jobs/2'));
  assert.equal(runKey('https://careers.example.com/jobs/9'), 'careers.example.com');
});

test('one run per employer board, spaced 5 minutes; two employers at once; the cap holds', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  let t = Date.now(); autoRoutes(app, store, () => t, () => 'key');
  const add = async (company: string, url: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python', url});
    await new Worker(store).run(store.claim('t')!); const id = store.jobs().find(j => j.company === company)!.id;
    approveFixtureResume(store, id);
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,due_at,created_at,updated_at) VALUES (?,'APPLY','scheduled',?,?,?)").run(id, t - 1000, t, t); return id; };
  const ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  const next = async () => (await app.inject({method: 'POST', url: '/api/v1/auto/next', headers: ext, payload: {}})).json();
  try {
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'trial', runner: 'chrome'}});
    const a1 = await add('Acme one', 'https://job-boards.greenhouse.io/acme/jobs/1'), a2 = await add('Acme two', 'https://job-boards.greenhouse.io/acme/jobs/2');
    const other = await add('Initech', 'https://job-boards.greenhouse.io/initech/jobs/3');
    const first = (await next()).jobId; assert.ok([a1, a2].includes(first));
    assert.equal((await next()).jobId, other, 'Acme is busy: the next is another employer, though both are Greenhouse');
    assert.equal((await next()).none, true, 'Acme\'s second waits while its first runs');
    await app.inject({method: 'POST', url: `/api/v1/auto/${first}/report`, headers: ext, payload: {outcome: 'left_for_you'}});
    assert.equal((await next()).none, true, 'and for 5 minutes after the first started');
    t += 6 * 60000;
    assert.equal((await next()).jobId, first === a1 ? a2 : a1, 'then it goes');

    // The cap holds the job in the schedule, so it can still run when there is room.
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'on', standing: true, cap: 0}});
    const c = await add('Capped', 'https://job-boards.greenhouse.io/capped/jobs/4');
    assert.equal((await next()).none, true, 'over the cap: keep it scheduled');
    assert.equal(db.prepare('SELECT state FROM auto_apply WHERE job_id=?').pluck().get(c), 'scheduled');
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {cap: 60}})).statusCode, 200, 'the cap may be 60');
    const x = await next(); assert.equal(x.jobId, c); assert.ok(x.grant, 'once there is capacity, the job can run');
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {cap: 61}})).statusCode, 400);
  } finally { await app.close(); db.close(); }
});
