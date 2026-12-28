// A Workday link its site refused is asked for once more, after the wait, then not again by itself,
// nor by Retry on a whole list of failed imports. Waiting while the site cools down isn't a refusal.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {taskRoutes} from '../../apps/server/src/tasks.ts';

const HOUR = 3600000;
test('a refused Workday link gets one retry; other refusals still wait and retry', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(), asked: string[] = []; taskRoutes(app, store);
  const worker = new Worker(store, (async (url: string) => { asked.push(url); throw new Error('Source returned HTTP 429.'); }) as any, {pace: true});
  const wd = (n: number) => `https://refusedco.wd5.myworkdayjobs.com/Careers/job/Austin/Data-Engineer_R${n}`;
  const add = (url: string) => store.enqueue('import', 'simplify', url, {url, company: 'Refused Co'});
  const task = (id: string) => db.prepare("SELECT state, due_at, json_extract(last_error_json,'$.message') error FROM tasks WHERE id=?").get(id) as {state: string; due_at: number; error: string};
  const post = async (url: string, payload: object) => (await app.inject({method: 'POST', url, payload}));
  try {
    const first = add(wd(1)), second = add(wd(2)), other = add('https://refusedco.example/jobs/1');
    for (let t; (t = store.claim('w'));) await worker.run(t);
    assert.equal(asked.filter(u => u.includes('myworkdayjobs')).length, 1, 'the second link was held, not asked');
    const again = (id: string, message: string, held = false) => { db.prepare('UPDATE tasks SET due_at=0 WHERE id=?').run(id); const t = store.claim('w')!; assert.equal(t.id, id); store.fail(t, message, held); };
    assert.equal(task(first).state, 'queued', 'one more try'); assert.ok(task(first).due_at > Date.now() + 0.9 * HOUR, 'after the wait');
    again(first, 'Source returned HTTP 429; retry after 60.', true);
    assert.equal(task(first).state, 'queued', 'only waited: its retry is still to come');
    again(first, 'Source returned HTTP 429.');
    assert.equal(task(first).state, 'failed', 'refused twice'); assert.match(task(first).error, /^Workday refused this link \(HTTP 429\).*paste the description/);
    assert.equal(task(second).state, 'queued', 'never asked: it still gets its tries');
    assert.ok(task(second).due_at > Date.now() + 0.9 * HOUR, 'once the site has cooled down');
    assert.equal(task(other).state, 'queued', 'another site is tried again later, as before');

    // One from before this rule, with the plain message, past its wait; and one from another site.
    db.prepare("UPDATE tasks SET state='failed', due_at=1 WHERE id IN (?,?)").run(second, other); db.prepare('UPDATE tasks SET due_at=1 WHERE id=?').run(first);
    const groups = (await app.inject('/api/v1/imports/failed')).json().groups, workday = groups.find((g: any) => /^Workday refused/.test(g.why)), rest = groups.find((g: any) => g !== workday);
    assert.deepEqual([groups.length, workday.n, workday.ready, workday.waitUntil, rest.n, rest.ready], [2, 2, 0, null, 1, 1]);
    assert.equal((await post('/api/v1/imports/failed', {key: workday.key, action: 'retry'})).json().changed, 0);
    assert.equal((await post('/api/v1/imports/failed', {key: rest.key, action: 'retry'})).json().changed, 1);
    assert.equal((await post(`/api/v1/tasks/${first}/retry`, {})).statusCode, 200, 'one link, by hand, is yours to retry');
    assert.equal((await post('/api/v1/imports/failed', {key: workday.key, action: 'clear'})).json().changed, 1);
  } finally { await app.close(); await worker.stop(); db.close(); }
});
