// Restore drill, and restore into a clean installation: npm run restore -- <backup folder> <empty target folder>
// Every file is checked against the backup's manifest before anything is copied; then the restored database is opened
// (integrity check, pending migrations applied to the copy) and read through the API. It never writes into this
// installation: the target must be a new or empty folder outside this project's data.
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {createApp} from '../apps/server/src/api.ts';

const [from, to] = process.argv.slice(2).map(p => p && resolve(p));
const stop = (msg: string): never => { console.error(`Restore stopped: ${msg}`); process.exit(1); };
if (!from || !to) stop('usage: npm run restore -- <backup folder> <empty target folder>');
const here = resolve('.');
if (to === here || (to + sep).startsWith(join(here, 'data') + sep) || (to + sep).startsWith(join(here, 'resume') + sep) || (to + sep).startsWith(join(here, 'artifacts') + sep)) stop('the target is part of this installation; pick a new folder');
if (existsSync(to) && readdirSync(to).length) stop(`${to} is not empty`);
const manifest: Record<string, string> = existsSync(join(from, 'manifest.json')) ? JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8')) : stop('no manifest.json in the backup folder');

const bad = Object.entries(manifest).filter(([file, digest]) => {
  const path = resolve(from, file);
  if (relative(from, path).startsWith('..')) return true; // a manifest path outside the backup
  return !existsSync(path) || createHash('sha256').update(readFileSync(path)).digest('hex') !== digest;
}).map(([file]) => file);
if (bad.length) stop(`${bad.length} file(s) missing or changed since the backup: ${bad.slice(0, 5).join(', ')}`);
if (!manifest['data/discovery.sqlite']) stop('the backup has no database');

for (const file of Object.keys(manifest)) { mkdirSync(dirname(join(to, file)), {recursive: true}); cpSync(join(from, file), join(to, file)); }

const db = database(join(to, 'data/discovery.sqlite'));
try {
  db.transaction(() => {
    for (const key of ['auto_mode', 'send_mode', 'mail_receipts_mode']) db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json')
      .run(key, JSON.stringify(key === 'mail_receipts_mode' ? 'shadow' : 'off'));
    db.prepare("DELETE FROM app_settings WHERE key='extension_heartbeat'").run();
    db.prepare('DELETE FROM auto_grants WHERE used_at IS NULL').run();
    db.prepare('UPDATE auto_packet_reviews SET queued_at=NULL').run();
    db.prepare("UPDATE auto_dispatches SET state='unknown',reason='Restored backup: verify employer confirmation before retrying.' WHERE state='pending'").run();
    db.prepare("UPDATE sends SET state='unknown',reason='Restored backup: check Gmail Sent.' WHERE state='sending'").run();
  })();
  const integrity = (db.pragma('integrity_check') as {integrity_check: string}[])[0].integrity_check;
  if (integrity !== 'ok') stop(`database integrity check: ${integrity}`);
  const missing = (db.prepare('SELECT DISTINCT pdf_sha256 FROM artifacts').all() as {pdf_sha256: string}[]).filter(a => !existsSync(join(to, 'artifacts', a.pdf_sha256, 'resume.pdf')));
  if (missing.length) stop(`${missing.length} approved PDF(s) missing`);
  const app = await createApp(new Store(db));
  try {
    const stats = await app.inject({url: '/api/v1/stats', headers: {host: '127.0.0.1:4328'}});
    if (stats.statusCode !== 200) stop(`the restored app could not read its data (${stats.statusCode})`);
    const count = (t: string) => (db.prepare(`SELECT count(*) n FROM ${t}`).get() as {n: number}).n;
    console.log(JSON.stringify({restoredTo: to, files: Object.keys(manifest).length, jobs: count('jobs'), answers: count('profile_answers'), approvedPdfs: count('artifacts'), integrity}));
  } finally { await app.close(); }
} finally { db.close(); }
