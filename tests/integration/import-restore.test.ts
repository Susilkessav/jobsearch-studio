// Pasting a link again: a job you dismissed or that Fresh start archived comes back, saved, instead of being
// reported as "already in your inbox" and staying hidden. A link found in a captured post never undoes a dismissal.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

test('Re-importing a dismissed job brings it back, saved; a captured post does not', async () => {
  const db = database(':memory:'), store = new Store(db), worker = new Worker(store);
  const posting = {title: 'Associate Software Engineer', company: 'impact.com', location: 'Santa Barbara, CA', text: 'Python and TypeScript.'};
  const run = async (key: string) => { const id = store.enqueue('import', 'manual', key, posting); await worker.run(store.claim('t')!);
    return JSON.parse((db.prepare('SELECT payload_json p FROM tasks WHERE id=?').get(id) as any).p); };
  const state = (id: string) => db.prepare('SELECT state, revision FROM job_user_state WHERE job_id=?').get(id) as {state: string; revision: number};
  try {
    const jobId = (await run('first')).jobIds[0];
    // Later imports must not count as created in the same millisecond as the first.
    db.prepare('UPDATE jobs SET first_seen_at=first_seen_at-60000 WHERE id=?').run(jobId);
    assert.ok(store.userState(jobId, 'dismissed', state(jobId).revision));
    const fromPost = await run('post:linkedin:1');
    assert.deepEqual([fromPost.existing, fromPost.restored, state(jobId).state], [[jobId], [], 'dismissed'], 'a captured post leaves it dismissed');
    const again = await run('pasted-again');
    assert.deepEqual([again.existing, again.restored, state(jobId).state], [[jobId], [jobId], 'saved']);
    assert.deepEqual((await run('pasted-third')).restored, [], 'already back: nothing to restore');
  } finally { db.close(); }
});
