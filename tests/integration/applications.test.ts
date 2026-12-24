import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';

test('migration 003 enforces artifact identity and message direction', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-test-'));
  const db = database(join(dir, 'discovery.sqlite'));
  try {
    db.prepare("INSERT INTO jobs (id,kind,first_seen_at,created_at) VALUES ('j1','opening',0,0)").run();
    const art = db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at) VALUES (?,'j1','p','t','f','resume2','{}','artifacts/p/',0)");
    art.run('a1');
    assert.throws(() => art.run('a2'), /UNIQUE/);                       // same PDF twice for one job
    const msg = db.prepare("INSERT INTO messages (id,channel,direction,state,body,created_at) VALUES (?, 'email', ?, ?, 'hi', 0)");
    msg.run('m1', 'out', 'copied');
    assert.throws(() => msg.run('m2', 'in', 'sent'), /CHECK/);          // inbound mail can't be "sent"
    assert.throws(() => db.prepare("INSERT INTO receipts (id,job_id,evidence,captured_at) VALUES ('r1','j1','guess',0)").run(), /CHECK/);
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});
