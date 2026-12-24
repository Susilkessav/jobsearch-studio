// The event stream the dashboard and side panel listen to instead of being reloaded: a job event reaches an open
// listener with its wording and the job's name, a change made through the API is announced too, and the server still
// closes while a listener is connected.
import test from 'node:test';
import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

test('Event stream: job events and API changes reach a listener; the server closes with one connected', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'tw', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: 'Python and SQL pipelines.'});
  await new Worker(store).run(store.claim('t')!); const job = store.jobs()[0];
  const app = await createApp(store); await app.listen({host: '127.0.0.1', port: 0});
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  let closed = false;
  try {
    const r = await fetch(`${base}/api/v1/events`);
    assert.equal(r.headers.get('content-type'), 'text/event-stream');
    const reader = r.body!.getReader(), text = new TextDecoder(); let seen = '';
    const until = async (re: RegExp) => { while (!re.test(seen)) { const {done, value} = await reader.read(); if (done) throw new Error(`stream ended: ${seen}`); seen += text.decode(value); } };
    await until(/retry/);

    store.event(job.id, 'resume_drafted', {ok: true});
    await until(/"kind":"resume_drafted".*\n/);
    const line = JSON.parse(/data: (.*"resume_drafted".*)/.exec(seen)![1]);
    assert.deepEqual([line.jobId, line.say, line.job], [job.id, 'Resume drafted', 'Twitch · Software Engineer']);

    const put = await fetch(`${base}/api/v1/jobs/${job.id}/user-state`, {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({state: 'saved', revision: job.userRevision})});
    assert.equal(put.status, 200);
    await until(/"kind":"api"/);
    assert.equal(JSON.parse(/data: (.*"kind":"api".*)/.exec(seen)![1]).jobId, job.id, 'a change to one job names it');

    await app.close(); closed = true; // must not wait on the open stream
    assert.equal((await reader.read()).done, true);
  } finally { if (!closed) await app.close(); }
});
