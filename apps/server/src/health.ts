// Production health (docs/archive/PRODUCTION-PLAN.md phase D): a backup every day without anyone running it, and Today
// says when something needs you: the disk filling up, no backup for 36 hours, a backup that failed, or tasks stuck in
// the queue.
import {spawn} from 'node:child_process';
import {readdirSync, statfsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import type {Store} from './store.ts';
import {ROOT} from './studio.ts';
export {backupsToKeep} from './backup-keep.ts';

const HOUR = 3600000;
const BACKUPS = () => resolve(ROOT, 'data/backups');
// The newest backup's time, from its folder name (studio-2026-12-08T03-13-28-812Z).
export function latestBackupAt(dir = BACKUPS()) {
  try {
    const names = readdirSync(dir).filter(n => /^studio-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(n)).sort();
    const n = names.at(-1); return n ? Date.parse(n.slice(7).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, 'T$1:$2:$3.$4Z')) : null;
  } catch { return null; }
}
const setting = (s: Store, k: string) => { const r = s.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(k) as {v: string} | undefined; return r ? JSON.parse(r.v) : null; };
const save = (s: Store, k: string, v: unknown) => s.db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(k, JSON.stringify(v));

// Once a day: the same `npm run backup` (a consistent copy of the open database, checked, then the files), in its own
// process so Studio keeps running. The result is kept for Today.
let backingUp = false;
// dir: where backups are looked for; tests pass their own, since the checkout's data is the owner's real one.
export function dailyBackup(store: Store, now = Date.now(), run = runBackup, dir?: string) {
  const last = dir ? latestBackupAt(dir) : latestBackupAt();
  if (backingUp || (last && now - last < 23 * HOUR)) return false;
  backingUp = true;
  void run().then(r => save(store, 'backup_last', {at: Date.now(), ok: r.ok, error: r.ok ? null : r.error}))
    .finally(() => { backingUp = false; });
  return true;
}
function runBackup(): Promise<{ok: boolean; error?: string}> {
  return new Promise(ok => {
    let err = '';
    const p = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'ops', 'backup.ts')], {cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe']});
    p.stderr.on('data', d => { err += d; });
    p.on('close', code => ok(code === 0 ? {ok: true} : {ok: false, error: err.trim().split('\n').at(-1) || `exit ${code}`}));
    p.on('error', e => ok({ok: false, error: e.message}));
  });
}

// What Today should say, or null.
export function healthNotice(store: Store, now = Date.now(), disk = () => statfsSync(ROOT), up = process.uptime()) {
  const out: string[] = [];
  try {
    const d = disk(), free = d.bavail * d.bsize;
    if (free < 5e9) out.push(`This Mac has ${(free / 1e9).toFixed(0)} GB free. Studio needs room for its daily backups.`); // 5 GB: what the installer asks for
  } catch { /* no disk figures: nothing to say */ }
  const last = latestBackupAt();
  // The first backup comes within an hour or so of the first start: a new Studio isn't in trouble yet.
  if (last ? now - last > 36 * HOUR : up > 2 * 3600) out.push(last ? `No backup since ${new Date(last).toLocaleString()}.` : 'No backup yet.');
  const b = setting(store, 'backup_last');
  if (b && !b.ok && (!last || b.at > last)) out.push(`The last automatic backup failed: ${b.error}`);
  const stuck = store.db.prepare("SELECT count(*) n, min(due_at) oldest FROM tasks WHERE state='queued' AND due_at<?").get(now - 6 * HOUR) as {n: number; oldest: number | null};
  if (stuck.n) out.push(`${stuck.n} background task${stuck.n === 1 ? ' has' : 's have'} waited over 6 hours (since ${new Date(stuck.oldest!).toLocaleString()}).`);
  return out.length ? out.join(' ') : null;
}
