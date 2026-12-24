// Phase D: a backup every day without anyone running it, and Today names what needs you: a full disk, no recent
// backup, a failed backup, tasks stuck in the queue.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {dailyBackup, healthNotice, latestBackupAt} from '../../apps/server/src/health.ts';

test('latestBackupAt reads the newest backup folder, ignoring anything else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'backups-'));
  try {
    for (const n of ['studio-2026-12-07T01-00-00-000Z', 'studio-2026-12-08T03-13-28-812Z', '.partial-x', 'notes']) mkdirSync(join(dir, n));
    assert.equal(latestBackupAt(dir), Date.parse('2026-12-08T03:13:28.812Z'));
    assert.equal(latestBackupAt(join(dir, 'none')), null);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('Today: a full disk, a failed backup and stuck tasks are named; a daily backup runs once at a time', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const disk = (freeGb: number) => () => ({bavail: freeGb * 1e9 / 4096, bsize: 4096, blocks: 460e9 / 4096}) as any;
    const now = Date.now();
    store.enqueue('import', 'manual', 'old'); db.prepare('UPDATE tasks SET due_at=?').run(now - 7 * 3600000);
    const said = healthNotice(store, now, disk(4))!;
    assert.match(said, /4 GB free/);
    assert.match(said, /1 background task has waited over 6 hours/);
    assert.doesNotMatch(healthNotice(store, now, disk(200))!, /GB free/, 'plenty of room: no disk line');
    if (!latestBackupAt()) assert.deepEqual([60, 9000].map(up => /No backup yet/.test(healthNotice(store, now, disk(200), up) || '')), [false, true], 'a Studio started a minute ago is not in trouble');
    let runs = 0; const result = {ok: false, error: 'disk full'};
    const run = () => { runs++; return new Promise<typeof result>(r => setTimeout(() => r(result), 20)); };
    // An empty folder of its own: the checkout's data folder is the owner's real one, with today's backup in it.
    const none = mkdtempSync(join(tmpdir(), 'no-backups-'));
    assert.equal(dailyBackup(store, now, run, none), true, 'no backup yet: one starts');
    assert.equal(dailyBackup(store, now, run, none), false, 'never two at once');
    rmSync(none, {recursive: true, force: true});
    await new Promise(r => setTimeout(r, 50));
    assert.equal(runs, 1);
    assert.match(healthNotice(store, now, disk(200))!, /The last automatic backup failed: disk full/);
  } finally { db.close(); }
});

test('backups kept: newest 3, one a day for 7 days, one a week for 4 weeks, and any marked keep', async () => {
  const {backupsToKeep} = await import('../../apps/server/src/backup-keep.ts');
  const now = Date.parse('2026-12-31T12:00:00.000Z'), name = (daysAgo: number, h = 1) =>
    'studio-' + new Date(now - daysAgo * 86400000 + h * 60000).toISOString().replace(/[:.]/g, '-');
  const names = [name(0, 1), name(0, 2), name(0, 3), name(0, 4), name(1), name(2), name(6), name(9), name(20), name(40), name(60)];
  const keep = backupsToKeep(names, now, n => n === name(60));
  assert.ok([name(0, 4), name(0, 3), name(0, 2)].every(n => keep.has(n)), 'the newest three');
  assert.ok(!keep.has(name(0, 1)), 'a fourth from the same day goes');
  assert.ok([name(1), name(2), name(6)].every(n => keep.has(n)), 'one a day for a week');
  assert.ok(keep.has(name(9)) && keep.has(name(20)), 'one a week for four weeks');
  assert.ok(!keep.has(name(40)), 'past four weeks goes');
  assert.ok(keep.has(name(60)), 'marked keep stays');
});
