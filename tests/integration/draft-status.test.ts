// Draft status: the studio shows a draft being queued and written, a failed attempt, and the new draft's time, so it
// can show progress and load the new draft without a page reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {ROOT, studio} from '../../apps/server/src/studio.ts';

test('draft status goes queued → writing → failed, and reports when a new draft lands', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-status-')), db = database(':memory:'), store = new Store(db), app = Fastify();
  try {
    store.enqueue('import', 'manual', 'ds', {title: 'Data Engineer', company: 'Example', location: 'Boston, MA', text: 'Python and SQL.'});
    await new Worker(store).run(store.claim('ds')!);
    const job = store.jobs()[0]; studio(app, store, undefined as any, dir);
    const status = async () => (await app.inject({url: `/api/v1/jobs/${job.id}/draft-status`})).json();
    assert.equal((await status()).state, 'idle');
    store.enqueue('tailor', job.id, 'k1');
    assert.equal((await status()).state, 'queued');
    const t = store.claim('writer')!; assert.equal(t.kind, 'tailor');
    assert.equal((await status()).state, 'writing');
    store.fail(t, 'The resume generator did not finish.');
    const failed = await status(); assert.equal(failed.state, 'failed'); assert.match(failed.error, /did not finish/);
    writeFileSync(join(dir, 'main.tex'), 'tex'); writeFileSync(join(dir, 'main.pdf'), '%PDF fixture');
    store.event(job.id, 'resume_drafted', {dir: relative(ROOT, dir), ok: true, texSha256: 'abc'});
    const done = await status(); assert.ok(done.draftedAt >= failed.since); assert.equal(done.ok, true);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
