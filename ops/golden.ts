// Every question Studio has read on a real application form, and what today's answer rules do with it (reliability
// plan step 1, docs/archive/RELIABILITY-PLAN.md). A rules change that moves any real question fails tests/integration/golden-
// questions.test.ts, which lists each one, so a fix for one form can't quietly break another.
//
//   npm run golden             add questions from new form reads (data/discovery.sqlite, read-only) and fail on changes
//   npm run golden -- --accept also take today's outcome for every question that moved (say why in the commit)
//
// Only the employer's own words are kept (label, type, options, company, location). Answers are worked out against the
// made-up test profile and fixed standing approvals below, never yours, so your answers changing never moves it.
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve as path} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {approvalKey, isWritten, resolve, sensitiveQuestion} from '../apps/server/src/answers.ts';
import {scanSamples} from './form-samples.ts';

export const GOLDEN = 'tests/golden/questions.json', PAGES = 'tests/golden/pages.json';
export type Question = {label: string; type: string; options?: string[]; company: string; location: string};
export type Row = Question & {out: string};

// Standing approvals as a typical owner gives them: one per meaning, plus pay.
const APPROVALS: [string, string][] = [['Will you now or in the future require visa sponsorship to work in the United States?', 'Yes'],
  ['Are you legally authorized to work in the United States?', 'Yes'], ['Are you at least 18 years of age?', 'Yes'],
  ['Are you able to work in the office 3 days a week?', 'Yes'], ['Are you willing to relocate?', 'Yes'], ['What is your desired salary?', '100000'],
  ['Gender', 'Male'], ['Race', 'Asian'], ['Are you Hispanic or Latino?', 'No'], ['Veteran status', 'I am not a protected veteran'],
  ['Disability status', 'No, I do not have a disability']];

// What the rules do with one question, as one short line: easy to read in a diff. A relative start date is worked
// out from today, so its value is left out.
export function outcomes(qs: Question[]): string[] {
  process.env.STUDIO_PROFILE = path('tests/fixtures/answers/profile.json');
  const db = database(':memory:'), store = new Store(db);
  try {
    for (const [q, a] of APPROVALS) db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(approvalKey(q), q, a);
    return qs.map(q => {
      const f = {id: 'q', label: q.label, type: q.type, required: true, ...(q.options?.length ? {options: q.options} : {})};
      const r = resolve(store, [f], {company: q.company, location: q.location})[0], s = sensitiveQuestion(f);
      const value = r.value == null ? '' : r.slot === 'start_date' ? '<date>' : String(r.value).slice(0, 60);
      return [r.status, r.slot || '-', s ? (s.eeo ? 'eeo' : 'sensitive') : '-', isWritten(q.label, q.type, q.options) ? 'written' : '-', r.source || '-', value].join(' | ');
    });
  } finally { db.close(); }
}

export const readGolden = (): Row[] => existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : [];
const keyOf = (q: Question) => JSON.stringify([q.label, q.type, q.options || [], q.company, q.location]);
// One row per line, sorted, so a diff shows only the questions that moved.
export const writeGolden = (rows: Row[]) => writeFileSync(GOLDEN, `[\n${rows.sort((a, b) => keyOf(a) < keyOf(b) ? -1 : 1).map(r => JSON.stringify(r)).join(',\n')}\n]\n`);

// Every field of every form read, deduplicated. Fields with no words (a bare file box) are skipped.
function fromDatabase(file = path(process.env.DISCOVERY_DB || 'data/discovery.sqlite')): Question[] {
  // Read-only, then a copy in memory: Store tidies the database it opens, which a read-only one refuses.
  const kept = new Database(file, {readonly: true, fileMustExist: true}), bytes = kept.serialize(); kept.close();
  bytes[18] = bytes[19] = 1; // the header's WAL mark: a database in memory can't open with it
  const db = new Database(bytes);
  const store = new Store(db as any), seen = new Map<string, Question>();
  try {
    for (const e of db.prepare("SELECT job_id, details_json FROM job_events WHERE kind='form_schema'").all() as {job_id: string; details_json: string}[]) {
      const job = (store.job(e.job_id) || {}) as {company?: string; location?: string};
      for (const f of JSON.parse(e.details_json).fields || []) {
        if (!f?.label || f.type === 'file') continue;
        const q: Question = {label: String(f.label), type: String(f.type || 'text'), ...(f.options?.length ? {options: f.options.map(String)} : {}), company: job.company || '', location: job.location || ''};
        seen.set(keyOf(q), q);
      }
    }
  } finally { db.close(); }
  return [...seen.values()];
}

// Step 2: what the filler reads on each saved real page (data/form-samples/, details removed, not in git): every field's
// id, label, type, required and number of options. The snapshot is in git; each Mac checks the pages it has.
export const pageLines = (scan: any): string[] => (scan?.fields || []).map((f: any) =>
  [f.id, String(f.label || '').slice(0, 120), f.type, f.required ? 'required' : '-', f.options?.length ? `${f.options.length} options` : '-'].join(' | '));
export const readPages = (): Record<string, string[]> => existsSync(PAGES) ? JSON.parse(readFileSync(PAGES, 'utf8')) : {};
const writePages = (p: Record<string, string[]>) => writeFileSync(PAGES, `{\n${Object.keys(p).sort().map(k => `${JSON.stringify(k)}: ${JSON.stringify(p[k])}`).join(',\n')}\n}\n`);

async function main() {
  const accept = process.argv.includes('--accept'), old = readGolden(), known = new Set(old.map(keyOf));
  const added = fromDatabase().filter(q => !known.has(keyOf(q))), all: Question[] = [...old.map(({out, ...q}) => q), ...added];
  const now = outcomes(all), moved = old.filter((r, i) => r.out !== now[i]);
  for (const r of moved) console.log(`moved: ${r.label.slice(0, 80)}\n  was ${r.out}\n  now ${now[old.indexOf(r)]}`);
  if (moved.length && !accept) { console.log(`\n${moved.length} question(s) moved. Fix the rules, or run npm run golden -- --accept if intended.`); process.exitCode = 1; }
  writeGolden(all.map((q, i) => ({...q, out: i < old.length && !accept ? old[i].out : now[i]})));
  console.log(`${all.length} questions (${added.length} new), ${moved.length} moved${accept && moved.length ? ', accepted' : ''}.`);
  const pages = readPages(), scans = await scanSamples();
  let changed = 0, fresh = 0;
  for (const {file, scan} of scans) {
    const lines = pageLines(scan);
    if (!pages[file]) { pages[file] = lines; fresh++; continue; }
    if (JSON.stringify(pages[file]) === JSON.stringify(lines)) continue;
    changed++; console.log(`page changed: ${file}`); if (accept) pages[file] = lines;
  }
  if (changed && !accept) { console.log(`${changed} saved page(s) read differently. Fix filler.js, or run npm run golden -- --accept if intended.`); process.exitCode = 1; }
  writePages(pages);
  console.log(`${scans.length} saved pages here (${fresh} new), ${changed} read differently${accept && changed ? ', accepted' : ''}.`);
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) void main();
