import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import Database from 'better-sqlite3';
import {backupsToKeep} from '../apps/server/src/backup-keep.ts';

const base = resolve('data/backups');
// Every backup is a full copy (~1 GB), so old ones are thinned by backupsToKeep (backup-keep.ts; owner's choice:
// newest 3, one a day for 7 days, one a week for 4 weeks). A backup holding a file named `keep` stays. Only
// studio-<time> folders are touched; anything else in data/backups is left alone.
function rotate(now: number) {
  const names = readdirSync(base).filter(n => /^studio-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(n));
  const keep = backupsToKeep(names, now, n => existsSync(join(base, n, 'keep')));
  for (const n of names) if (!keep.has(n)) rmSync(join(base, n), {recursive: true, force: true});
}
mkdirSync(base, {recursive: true});
const staging = mkdtempSync(join(base, '.partial-'));
const db = new Database(resolve(process.env.DISCOVERY_DB || 'data/discovery.sqlite'), {readonly: true, fileMustExist: true});
try {
  mkdirSync(join(staging, 'data'));
  await db.backup(join(staging, 'data/discovery.sqlite'));
  for (const path of ['data/kb', 'resume/kb', 'data/documents', 'artifacts', 'data/applications', 'data/jds', 'data/resumes', 'data/covers', 'data/outreach', 'data/legacy']) {
    if (existsSync(path)) cpSync(path, join(staging, path), {recursive: true});
  }
  const manifest: Record<string, string> = {};
  function index(dir: string) {
    for (const item of readdirSync(join(staging,dir), {withFileTypes: true})) {
      const path = join(dir, item.name);
      if (item.isDirectory()) index(path);
      else manifest[path] = createHash('sha256').update(readFileSync(join(staging,path))).digest('hex');
    }
  }
  index('');
  const snapshot = new Database(join(staging, 'data/discovery.sqlite'), {readonly: true, fileMustExist: true});
  try {
    // The copy must open and pass SQLite's own check, or this backup isn't kept.
    const check = snapshot.pragma('quick_check', {simple: true});
    if (check !== 'ok') throw new Error('The backup copy failed its integrity check: ' + check);
    for (const {pdf_sha256: sha} of snapshot.prepare('SELECT DISTINCT pdf_sha256 FROM artifacts').all() as {pdf_sha256:string}[]) {
      if (manifest[`artifacts/${sha}/resume.pdf`] !== sha) throw new Error('Missing or corrupt PDF: ' + sha);
    }
  } finally { snapshot.close(); }
  // Hash the original schema snapshot. Only restore applies newer migrations.
  manifest['data/discovery.sqlite'] = createHash('sha256').update(readFileSync(join(staging,'data/discovery.sqlite'))).digest('hex');
  writeFileSync(join(staging,'manifest.json'), JSON.stringify(manifest, null, 2));
  const destination = join(base, 'studio-' + new Date().toISOString().replace(/[:.]/g,'-'));
  renameSync(staging, destination);
  rotate(Date.now());
  console.log(destination);
} finally { db.close(); rmSync(staging, {recursive:true, force:true}); }
