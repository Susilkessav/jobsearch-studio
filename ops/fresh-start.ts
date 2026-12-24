// Fresh start: archive every job you have not applied to, and clear what was waiting on it (its Auto-apply queue
// entry, packet review and queued draft). Archived means dismissed: hidden from the Inbox, Today and Pipeline, but
// still known, so a board that still lists the posting cannot bring it back. The job page's Restore undoes one.
// Kept as they are: applications (submitted, interviewing, offer, rejected, withdrawn), anything still waiting on a
// submission receipt, people, messages, answers, accounts, boards and settings.
//
//   node_modules/node/bin/node --import tsx ops/fresh-start.ts            dry run: prints the counts, changes nothing
//   node_modules/node/bin/node --import tsx ops/fresh-start.ts --apply    does it (run `npm run backup` first)
//   add --started-only to keep the jobs you never started (Inbox jobs with no work and not in the Auto-apply queue):
//   only applications in progress are cleared (owner's choice).
import {mkdirSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {stageOf} from '../apps/server/src/stage.ts';
import {unresolvedDispatch} from '../apps/server/src/auto-dispatch.ts';

const APPLIED = ['submitted', 'interviewing', 'offer', 'rejected', 'withdrawn', 'archived'];

export function freshStart(store: Store, apply: boolean, startedOnly = false) {
  const db = store.db, kept: Record<string, number> = {}, archive: {id: string; revision: number; stage: string}[] = [];
  let already = 0;
  // Every job row, not store.jobs(): a job whose posting can no longer be read is left out of that list, but it can
  // still sit in Today with a draft.
  const all = db.prepare('SELECT j.id, u.state AS userState, u.revision FROM jobs j JOIN job_user_state u ON u.job_id=j.id').all() as {id: string; userState: string; revision: number}[];
  const queuedIds = new Set((db.prepare("SELECT job_id FROM auto_apply WHERE state NOT IN ('removed','submitted')").all() as {job_id: string}[]).map(r => r.job_id));
  for (const j of all) {
    const stage = stageOf(store, j.id).stage;
    if (unresolvedDispatch(store, j.id)) kept['waiting on a receipt'] = (kept['waiting on a receipt'] || 0) + 1;
    else if (APPLIED.includes(stage)) kept[stage] = (kept[stage] || 0) + 1;
    else if (j.userState === 'dismissed') already++;
    else if (startedOnly && !queuedIds.has(j.id) && ['discovered', 'saved'].includes(stage)) kept['not started'] = (kept['not started'] || 0) + 1;
    else archive.push({id: j.id, revision: j.revision, stage});
  }
  const ids = archive.map(a => a.id), marks = ids.map(() => '?').join(',') || "''";
  const queued = (db.prepare(`SELECT count(*) n FROM auto_apply WHERE state NOT IN ('removed','submitted') AND job_id IN (${marks})`).get(...ids) as {n: number}).n;
  const drafts = (db.prepare(`SELECT count(*) n FROM tasks WHERE state='queued' AND kind IN ('tailor','triage','brief') AND entity_id IN (${marks})`).get(...ids) as {n: number}).n;
  const report = {archive: archive.length, queueCleared: queued, tasksCancelled: drafts, kept, alreadyArchived: already, applied: apply, failed: 0};
  if (!apply) return {...report, ids};
  const now = Date.now();
  db.transaction(() => {
    for (const j of archive) if (!store.userState(j.id, 'dismissed', j.revision)) report.failed++;
    db.prepare(`UPDATE auto_apply SET state='removed', reason='fresh start', lease_until=NULL, updated_at=? WHERE state NOT IN ('removed','submitted') AND job_id IN (${marks})`).run(now, ...ids);
    db.prepare(`DELETE FROM auto_packet_reviews WHERE job_id IN (${marks})`).run(...ids);
    db.prepare(`UPDATE tasks SET state='cancelled' WHERE state='queued' AND kind IN ('tailor','triage','brief') AND entity_id IN (${marks})`).run(...ids);
    // From here on a job is prepared (resume draft, form read, Auto-apply queue) when you ask, not after every triage.
    db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('prepare','\"ask\"') ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run();
  })();
  return {...report, ids};
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const apply = process.argv.includes('--apply'), db = database(process.env.DISCOVERY_DB), store = new Store(db);
  const {ids, ...report} = freshStart(store, apply, process.argv.includes('--started-only'));
  if (apply) { // the list of what was archived, beside the backups, in case you want any of it back
    mkdirSync(resolve('data/backups'), {recursive: true});
    const file = resolve('data/backups', `fresh-start-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(file, JSON.stringify({at: new Date().toISOString(), ...report, ids}, null, 1));
    console.log(`Archived job ids saved to ${file}`);
  }
  console.log(JSON.stringify(report, null, 1));
  console.log(apply ? 'Done.' : 'Dry run: nothing was changed. Add --apply to do it.');
  db.close();
}
