// One-time import of Resume 2's pipeline.jsonl. Every entry stays UNVERIFIED: the old ledger defaulted to
// "applied" whenever a resume was prepared, so it is not proof of submission. Safe to re-run (skips seen JDs).
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {Worker} from '../apps/server/src/worker.ts';
import {ROOT} from '../apps/server/src/studio.ts';

const db = database(process.env.DISCOVERY_DB), store = new Store(db), worker = new Worker(store);
const rows = readFileSync(join(ROOT, 'data', 'legacy', 'pipeline.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const seen = new Set((db.prepare("SELECT json_extract(details_json,'$.jd') jd FROM job_events WHERE kind='legacy_ledger'").all() as any[]).map(r => r.jd));
const words = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
let added = 0, skipped = 0, missing = 0;

for (const r of rows) {
  if (seen.has(r.jd)) { skipped++; continue; }
  const jdPath = join(ROOT, 'data', 'jds', 'legacy', r.jd);
  if (!existsSync(jdPath)) { missing++; console.log('JD file missing, skipped:', r.jd); continue; }
  const base = r.jd.replace(/_jd\.txt$/, ''), text = readFileSync(jdPath, 'utf8');
  // JD files start with "Company: X / Title: Y" or just two lines "X / Y"; fall back to file names.
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 2);
  const labelled = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, 'im').exec(text)?.[1]?.trim();
  const short = (s?: string) => s && s.length <= 100 ? s : undefined;
  const fromResume = r.resume ? words(r.resume.split('/').pop().replace(/_resume\.tex$/, '').replace(new RegExp('^' + base.split('_')[0] + '_?'), '')) : undefined;
  const company = labelled('Company') || short(lines[0]) || words(base.split('_')[0]);
  const title = labelled('Title') || (labelled('Company') ? undefined : short(lines[1])) || fromResume || words(base);
  const taskId = store.enqueue('import', 'manual', `ledger:${r.jd}`, {title, company, location: '', text});
  for (let i = 0; i < 50; i++) {
    const t = db.prepare('SELECT state, payload_json FROM tasks WHERE id=?').get(taskId) as any;
    if (t.state === 'succeeded') {
      const jobId = JSON.parse(t.payload_json).jobIds[0];
      store.event(jobId, 'legacy_ledger', {jd: r.jd, ledgerStatus: r.status, via: r.via, verdict: r.verdict, tier: r.tier, priority: r.priority, resume: r.resume, loggedAt: r.ts, verified: false});
      added++; break;
    }
    if (t.state === 'failed') { console.log('Import failed:', r.jd); break; }
    await worker.tick();
  }
}
db.close();
console.log(`Ledger import: ${added} added, ${skipped} already imported, ${missing} without a JD file. All marked unverified.`);
