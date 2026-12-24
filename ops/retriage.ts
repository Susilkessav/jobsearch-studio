// Re-triage the open jobs (not dismissed, not submitted) after the skill dictionary or your facts change: verdict and
// priority only (triage's scoreOnly), no resume drafts, form reads or answer drafts. Prints every change. The Auto-apply
// queue follows the current verdict through the same enrollment rule as Studio: referral-first waits for outreach,
// SKIP is held for review, and an obsolete referral wait clears. Owner removals stay removed. Back up first.
//
//   npm run retriage            re-triage and print what changed
//   npm run retriage -- --dry   only list the jobs it would re-triage
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {triage} from '../apps/server/src/studio.ts';
import {enroll} from '../apps/server/src/auto.ts';

export function openJobs(store: Store) {
  return store.db.prepare(`SELECT j.id, json_extract(v.normalized_json,'$.company') company, v.title FROM jobs j
    JOIN job_versions v ON v.id = (SELECT id FROM job_versions WHERE job_id = j.id ORDER BY version_number DESC LIMIT 1)
    JOIN job_user_state u ON u.job_id = j.id WHERE j.merged_into_id IS NULL AND u.state != 'dismissed'
    AND EXISTS (SELECT 1 FROM job_events e WHERE e.job_id = j.id AND e.kind = 'triage')
    AND NOT EXISTS (SELECT 1 FROM job_events e WHERE e.job_id = j.id AND e.kind = 'submitted')`).all() as {id: string; company: string; title: string}[];
}
const last = (store: Store, id: string) => JSON.parse((store.db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='triage' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(id) as {d: string} | undefined)?.d || '{}');

export async function retriage(store: Store, opts: {data?: string; log?: (s: string) => void; triageFn?: (store: Store, id: string) => Promise<unknown>} = {}) {
  const log = opts.log || console.log, changed: {id: string; was: string; now: string}[] = [], failed: string[] = [];
  const queued = store.db.prepare("SELECT job_id,verdict,state FROM auto_apply").all() as {job_id: string; verdict: string; state: string}[];
  for (const j of openJobs(store)) {
    const was = last(store, j.id);
    try { await (opts.triageFn ? opts.triageFn(store, j.id) : triage(store, j.id, opts.data, false, true)); } catch (e) { failed.push(`${j.company} · ${j.title}: ${(e as Error).message.slice(0, 120)}`); continue; }
    const now = last(store, j.id), a = `${was.verdict} ${was.priority || ''}`.trim(), b = `${now.verdict} ${now.priority || ''}`.trim();
    if (a !== b) { changed.push({id: j.id, was: a, now: b}); log(`${j.company} · ${j.title}: ${a} -> ${b}${was.topAsksProven !== now.topAsksProven ? ` (top asks proven ${was.topAsksProven} -> ${now.topAsksProven})` : ''}`); }
  }
  const referral: string[] = [], removed: string[] = [], now = Date.now();
  for (const a of queued) {
    const v = last(store, a.job_id).verdict;
    if (!v) continue;
    enroll(store, a.job_id, v, now);
    const current = store.db.prepare('SELECT verdict,state FROM auto_apply WHERE job_id=?').get(a.job_id) as {verdict: string; state: string};
    if (v === 'SKIP' && current.state === 'left_for_you' && a.state !== 'left_for_you') removed.push(a.job_id);
    else if (current.verdict === 'APPLY-WITH-REFERRAL' && a.verdict === 'APPLY') referral.push(a.job_id);
  }
  return {jobs: openJobs(store).length, changed, failed, referral, removed};
}

async function main() {
  const store = new Store(database(resolve(process.env.DISCOVERY_DB || 'data/discovery.sqlite')));
  if (process.argv.includes('--dry')) { const js = openJobs(store); for (const j of js) console.log(`${j.company} · ${j.title}`); console.log(`${js.length} open jobs`); return; }
  const r = await retriage(store);
  console.log(`\n${r.jobs} open jobs re-triaged; ${r.changed.length} changed.`);
  if (r.failed.length) console.log(`Failed:\n  ${r.failed.join('\n  ')}`);
  console.log(`Auto-apply queue: ${r.referral.length} now require outreach; ${r.removed.length} SKIP jobs held for review.`);
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) void main();
