// Phase A: a section you return to shows its last data at once (call.ts remembers each GET), and Settings →
// System shows how long the server's thread is held up and the slowest recent requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {createApp} from '../../apps/server/src/api.ts';

test('the dashboard remembers the last answer to each page it read', async () => {
  const real = globalThis.fetch; let n = 0;
  globalThis.fetch = (async () => Response.json({n: ++n})) as any;
  try {
    const {call, remembered} = await import('../../apps/web/src/call.ts');
    assert.equal(remembered('/needs'), undefined);
    await call('/needs');
    assert.deepEqual(remembered('/needs'), {n: 1}, 'kept for the next visit');
    await call('/needs');
    assert.deepEqual(remembered('/needs'), {n: 2}, 'replaced by the newer answer');
    await call('/needs/x', 'POST', {});
    assert.equal(remembered('/needs/x'), undefined, 'actions are never remembered');
  } finally { globalThis.fetch = real; }
});

test('System status reports the main thread delay and the slowest recent requests', async () => {
  const db = database(':memory:'), app = await createApp(new Store(db));
  try {
    const t = (await app.inject('/api/v1/system-status')).json().timing;
    assert.equal(typeof t.loopP99Ms, 'number');
    assert.ok(Array.isArray(t.slow));
  } finally { await app.close(); db.close(); }
});
