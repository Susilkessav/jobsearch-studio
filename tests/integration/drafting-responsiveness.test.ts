import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {background, modelStatus, queued, withResumeWriter} from '../../apps/server/src/model-queue.ts';
import {deps, useModels} from '../../apps/server/src/models.ts';
import {live, type Change} from '../../apps/server/src/live.ts';

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return {promise, resolve};
}

async function until(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) await delay(10);
  assert.ok(ok(), 'the expected work started');
}

test('ten queued drafts leave three writers active while imports, triage and dashboard saves complete', async t => {
  const db = database(':memory:'), store = new Store(db);
  const app = await createApp(store), hold = gate();
  class HeldWriter extends Worker {
    async run(task: Record<string, any>) {
      if (task.kind !== 'tailor') return super.run(task);
      await hold.promise;
      this.store.complete(task, {});
    }
  }
  const worker = new HeldWriter(store);
  const open = () => db.prepare("SELECT count(*) FROM tasks WHERE kind='tailor' AND state='running'").pluck().get();
  try {
    for (let i = 0; i < 10; i++) store.enqueue('tailor', 'draft-' + i, 'draft');
    await worker.tick();
    assert.equal(open(), 3, 'three drafts at once (Phase B, Dec 8), not all ten');
    assert.equal(store.claim('another-worker', Date.now(), 'resume', 3), undefined, 'at most three leased drafts across workers');
    const imported = store.enqueue('import', 'manual', 'foreground', {
      title: 'Data Engineer', company: 'Fixture', location: 'Boston, MA', text: 'Python, SQL and Airflow. 0-2 years required.',
    });
    await worker.tick();
    assert.equal((db.prepare('SELECT state FROM tasks WHERE id=?').get(imported) as {state: string}).state, 'succeeded');
    const {id, userRevision} = store.jobs()[0];
    const triaged = store.enqueue('triage', id, 'user');
    await worker.tick();
    const result = db.prepare('SELECT state, last_error_json FROM tasks WHERE id=?').get(triaged) as Record<string, string>;
    assert.equal(result.state, 'succeeded', result.last_error_json);
    assert.ok(db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='triage'").get(id));
    assert.equal(open(), 3);
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      const start = performance.now();
      const read = await app.inject('/api/v1/jobs/' + id);
      assert.equal(read.statusCode, 200);
      times.push(performance.now() - start);
    }
    const start = performance.now();
    const save = await app.inject({method: 'PUT', url: '/api/v1/jobs/' + id + '/user-state',
      payload: {revision: userRevision, state: 'saved'}});
    assert.equal(save.statusCode, 200);
    times.sort((a,b) => a-b);
    t.diagnostic(`30 fixture job reads p95 ${times[28].toFixed(1)} ms; fixture save ${(performance.now()-start).toFixed(1)} ms`);
  } finally {
    const stopped = worker.stop();
    hold.resolve();
    await stopped;
    await app.close(); db.close();
  }
});

test('the resume proxy retains background priority and emits no dashboard write event', async () => {
  const db = database(':memory:'), app = await createApp(new Store(db));
  const events: Change[] = [], order: string[] = [];
  const active = gate();
  const provider = createServer((_req, res) => {
    order.push('writer');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({message: {content: 'checked'}}));
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const original = deps.ollama;
  deps.ollama = () => 'http://127.0.0.1:' + (provider.address() as AddressInfo).port;
  const record = (event: Change) => events.push(event);
  live.on('change', record);
  const blocker = background('active background', () => queued(() => active.promise));
  const writer = background('draft', () => withResumeWriter(async token => await app.inject({
    method: 'POST', url: '/api/v1/model-proxy/api/chat',
    headers: {'x-studio-resume-writer': token}, payload: {messages: [{role: 'user', content: 'Rewrite the fixture.'}]},
  })), 'draft-job');
  let clicked: Promise<unknown> | undefined;
  try {
    await until(() => modelStatus().waiting.length === 1);
    assert.deepEqual(modelStatus().waiting, [{label: 'Polishing the resume', background: true}]);
    clicked = queued(async () => { order.push('click'); });
    active.resolve();
    assert.equal((await writer).statusCode, 200);
    assert.deepEqual(order, ['click', 'writer']);
    assert.ok(events.some(e => e.kind === 'model'));
    assert.ok(events.every(e => e.kind !== 'api'), 'internal inference never invalidates dashboard data');
  } finally {
    active.resolve();
    await Promise.allSettled([writer, blocker, clicked]);
    live.off('change', record);
    deps.ollama = original; useModels(null);
    await app.close(); provider.close(); db.close();
  }
});
