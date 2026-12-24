// Fill replay from the command line: today's answer logic over every form Studio has read, on a copy of the database
// (fillReplay in apps/server/src/forms.ts; Insights shows the same numbers).
//
//   node_modules/node/bin/node --import tsx ops/fill-replay.ts            the summary
//   ... ops/fill-replay.ts --list                                         also every form's open questions
//   ... ops/fill-replay.ts --expected <file.json>                         also score it against your own labels
//
// The labels are [{"form": job id or company, "field": id or wording, "value": "…" or null to be left for you}]. Keep
// the file in data/ (not in git). It prints counts and which fields missed, never a value, and fails if any is wrong.
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {fillReplay, scoreReplay, type Expected} from '../apps/server/src/forms.ts';
export {kindOf} from '../apps/server/src/forms.ts';

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'fill-replay-')), copy = join(dir, 'copy.sqlite');
  const live = new Database(resolve(process.env.DISCOVERY_DB || 'data/discovery.sqlite'), {readonly: true, fileMustExist: true});
  await live.backup(copy); live.close();
  const db = database(copy), store = new Store(db);
  const pct = (n: number, of: number) => `${n} (${Math.round(100 * n / Math.max(1, of))}%)`;
  try {
    const r = await fillReplay(store), n = r.forms.length;
    console.log(`${n} forms read. Every required question answered:`);
    console.log(`  now                                           ${pct(r.complete, n)}`);
    console.log(`  after you answer each reusable question once  ${pct(r.afterOnce, n)}`);
    console.log(`  and tick the consent boxes on the page        ${pct(r.afterOnceAndTicks, n)}`);
    console.log(`Reusable questions to answer once: ${r.reusable}. Open required questions by kind (forms):`);
    for (const t of r.top.slice(0, 30)) console.log(`${String(t.n).padStart(4)}  ${t.kind.padEnd(5)} ${t.label}`);
    if (process.argv.includes('--list')) for (const f of r.forms.filter(x => x.open.length)) console.log(`\n${f.company}: ${f.open.map(o => `${o.label.slice(0, 60)} [${o.kind}, ${o.status}${o.sensitive ? ', sensitive' : ''}]`).join(' | ')}`);
    const at = process.argv.indexOf('--expected');
    if (at > 0) {
      const s = scoreReplay(r, JSON.parse(readFileSync(resolve(process.argv[at + 1] || ''), 'utf8')) as Expected[]);
      console.log(`\nAgainst your labels: ${s.right} right, ${s.wrong.length} wrong (${s.wrong.filter(x => x.sensitive).length} sensitive), ${s.falseAbstentions.length} left blank that had an answer, ${s.rightlyBlank} rightly left, ${s.unlabelled} unlabelled.`);
      for (const x of s.wrong) console.log(`  WRONG  ${x.form}: ${x.label.slice(0, 80)}${x.sensitive ? ' [sensitive]' : ''} (${x.source})`);
      for (const x of s.falseAbstentions) console.log(`  blank  ${x.form}: ${x.label.slice(0, 80)}`);
      for (const x of s.missing) console.log(`  no such field  ${x}`);
      if (s.wrong.length) process.exitCode = 1;
    }
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) void main();
