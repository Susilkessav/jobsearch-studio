// Needs you after a restart: each job's open questions are kept in the database with their stamp, so a fresh
// start reads them instead of rebuilding ~1,200 jobs (~20 s); a changed job is rebuilt.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {openRows} from '../../apps/server/src/forms.ts';

test('Needs you: open questions survive a restart while the job is unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'needs-cache-')), file = join(dir, 'db.sqlite');
  try {
    let db = database(file), store = new Store(db);
    db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES ('j','opening',1,1)").run();
    store.event('j', 'autofill', {open: ['Why this company?']});
    assert.deepEqual((await openRows(store, 'j')).map(r => r.label), ['Why this company?']);
    db.prepare("UPDATE needs_cache SET rows_json=? WHERE job_id='j'").run(JSON.stringify([{label: 'kept across the restart'}]));
    db.close();
    db = database(file); store = new Store(db); // a restart: the memory is empty
    assert.deepEqual((await openRows(store, 'j')).map(r => r.label), ['kept across the restart'], 'read back, not rebuilt');
    store.event('j', 'autofill', {open: ['Salary expectations?']});
    assert.deepEqual((await openRows(store, 'j')).map(r => r.label), ['Salary expectations?'], 'a changed job is rebuilt');
    db.close();
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('Needs you: after an answer, unchanged jobs show their last rows at once and are rebuilt in the background', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'needs-stale-')), file = join(dir, 'db.sqlite');
  try {
    let db = database(file), store = new Store(db);
    db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES ('j','opening',1,1)").run();
    store.event('j', 'autofill', {open: ['Why this company?']});
    await openRows(store, 'j');
    db.prepare("UPDATE needs_cache SET rows_json=? WHERE job_id='j'").run(JSON.stringify([{label: 'shown while rebuilt'}]));
    db.close(); db = database(file); store = new Store(db);
    // Only your answers change.
    db.prepare("INSERT INTO profile_answers (id, question_key, question_text, answer_text, source, confirmed, updated_at) VALUES ('a','k','Q','A','user',1,1)").run();
    const heard: string[] = [];
    assert.deepEqual((await openRows(store, 'j', undefined, {onStale: id => heard.push(id)})).map(r => r.label), ['shown while rebuilt'], 'at once, not rebuilt first');
    assert.deepEqual(heard, ['j'], 'named for the background rebuild');
    assert.deepEqual((await openRows(store, 'j')).map(r => r.label), ['Why this company?'], 'the rebuild works it out from the job');
    db.close();
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('Needs you: rows saved under older answer rules are rebuilt after a restart, not shown as current', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'needs-rules-')), file = join(dir, 'db.sqlite');
  try {
    let db = database(file), store = new Store(db);
    db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES ('j','opening',1,1)").run();
    store.event('j', 'autofill', {open: ['Why this company?']});
    await openRows(store, 'j');
    // As saved before a rules change: the same job and answers, another rules version.
    const old = JSON.parse((db.prepare("SELECT stamp FROM needs_cache WHERE job_id='j'").get() as {stamp: string}).stamp);
    assert.match(String(old[2]), /^[0-9a-f]{64}$/, 'the stamp carries the rules version (answers.ts, wordings.ts)');
    db.prepare("UPDATE needs_cache SET stamp=?, rows_json=? WHERE job_id='j'").run(JSON.stringify([old[0], old[1], 'older rules']), JSON.stringify([{label: 'old rules'}]));
    db.close(); db = database(file); store = new Store(db);
    assert.deepEqual((await openRows(store, 'j')).map(r => r.label), ['Why this company?']);
    db.close();
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
