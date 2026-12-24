// A resume draft queued for a job you then skip or archive is not written (116 drafts were still queued for
// skipped jobs, and the model kept writing them after the reset). The task finishes with nothing drafted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

test('a queued draft for a skipped job is not written', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'sk', {title: 'Data Engineer', company: 'Example', location: 'Boston, MA', text: 'Python and SQL.'});
    await new Worker(store).run(store.claim('sk')!);
    const job = store.jobs()[0];
    store.enqueue('tailor', job.id, 'k1');
    assert.ok(store.userState(job.id, 'dismissed', (store.job(job.id) as any).userRevision));
    const t = store.claim('writer')!; assert.equal(t.kind, 'tailor');
    await new Worker(store).run(t); // would start the resume generator if it didn't skip
    const r = db.prepare('SELECT state, payload_json p FROM tasks WHERE id=?').get(t.id) as {state: string; p: string};
    assert.equal(r.state, 'succeeded');
    assert.equal(JSON.parse(r.p).count, 0, 'nothing drafted');
    assert.equal(db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind IN ('resume_drafted','resume_failed')").get(job.id), undefined);
  } finally { db.close(); }
});
