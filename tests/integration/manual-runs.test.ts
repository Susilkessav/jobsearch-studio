// A pasted link and a list import (Zapply) at once both record their run: they share the "manual" source, which the one-running-run rule
// refused before (91 failed imports). A board still gets one running run at a time.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';

test('Two imports run at once on the manual source; a board keeps one running run', () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'link-1', {url: 'https://a.example/jobs/1'});
  store.enqueue('import', 'zapply', 'link-2', {url: 'https://b.example/jobs/2'});
  const a = store.claim('w1')!, b = store.claim('w2')!;
  const manual = (db.prepare("SELECT id FROM sources WHERE source_key='manual'").get() as {id: string}).id;
  store.startRun(a, manual);
  assert.doesNotThrow(() => store.startRun(b, manual), 'the second import records its run too');
  const ins = db.prepare(`INSERT INTO source_runs (id,source_id,task_id,lease_generation,config_revision,scope_key,coverage_kind,state,started_at)
    VALUES (?,?,?,0,0,'s','inventory','running',0)`);
  db.exec(`CREATE TEMP TABLE b AS SELECT * FROM sources WHERE id='${manual}'; UPDATE b SET id='b1', source_key='board-1', coverage_kind='inventory';
    INSERT INTO sources SELECT * FROM b;`);
  ins.run('r1', 'b1', a.id);
  assert.throws(() => ins.run('r2', 'b1', b.id), /UNIQUE/, 'a board still runs once at a time');
});
