// Auto-apply's check runs when something was written since its last run, when a scheduled application newly
// comes due, and at least once a minute; not every second for nothing (it was most of Studio's CPU).
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

test('Auto-apply check: on writes, on newly due runs, and once a minute', () => {
  const db = database(':memory:'), store = new Store(db), w = new Worker(store);
  try {
    const t = 1_000_000_000_000;
    assert.equal(w.autoCheck(t), true, 'the first tick runs');
    assert.equal(w.autoCheck(t + 1000), false, 'nothing written, nothing due: skipped');
    db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('x', '1')").run();
    assert.equal(w.autoCheck(t + 2000), true, 'a write since the last run');
    assert.equal(w.autoCheck(t + 3000), false);
    assert.equal(w.autoCheck(t + 62000), true, 'at least once a minute');
  } finally { db.close(); }
});
