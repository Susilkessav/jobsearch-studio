// One stage rule for every screen that lists applications: Pipeline's tabs and the deck's In progress lanes
// both come from here, so the same job is always in the same stage, and the deck's counts are Pipeline's, filtered to
// the jobs you applied to from the deck in the last two weeks. Before, each screen had its own rule (Pipeline in the
// dashboard, the deck on the server) and the owner saw 37 vs 29 "Needs you" for the same applications.
import type {Store} from './store.ts';
import {applyYourself, inboxSections, sentRoleTwins, stageOf} from './stage.ts';
export {applyYourself};
import {resumesToApprove} from './studio.ts';
import {careerOf} from './classify.ts';
import {unresolvedDispatch} from './auto-dispatch.ts';

export type Tab = 'preparing' | 'resume' | 'ready' | 'needs' | 'yourself' | 'held' | 'twin' | 'submitted' | 'interviewing' | 'closed';
// Auto-apply states that wait on you: it stopped for you, it filled and waits for your look, or a Submit unconfirmed.
const NEEDS = ['left_for_you', 'would_submit', 'confirmation_pending', 'outcome_unknown'];

// The employer's own board no longer lists it. Worked out from the board each time, so a posting that returns brings its
// application back by itself.
export const takenDown = (j: {availability?: string} | null | undefined) => ['not_listed', 'closed_confirmed'].includes(j?.availability || '');

export function heldForFit(status: 'target' | 'stretch' | 'out' | undefined, auto: string | null, toApprove: boolean) {
  // Keep explicitly prepared stretches reviewable and keep watching runs already scheduled or under way.
  return (status === 'out' || status === 'stretch' && !toApprove) && auto !== 'scheduled' && auto !== 'running';
}

// Your own status wins, then an unconfirmed submission, then a recorded one, then a draft waiting for your approval (the
// same rule as Review resumes), then what Auto-apply is stuck on; anything else started is still being prepared.
export function tabOf(r: {stage: string; dispatch: unknown; auto: string | null; reason?: string | null; toApprove: boolean; career?: ReturnType<typeof careerOf>['status']; twin?: boolean; gone?: boolean}): Tab {
  if (['rejected', 'withdrawn', 'archived'].includes(r.stage)) return 'closed';
  if (['interviewing', 'offer'].includes(r.stage)) return 'interviewing';
  if (r.dispatch) return 'needs';
  if (r.stage === 'submitted') return 'submitted';
  if (r.twin && r.auto !== 'running') return 'twin'; // the role went out under another posting: no work asked for here
  // Taken down before you applied: nothing left to do (Pipeline asked for work on 59 of these).
  if (r.gone && r.auto !== 'running') return 'closed';
  // A resume waiting for your approval is the next step even where Auto-apply left the job for you or it's yours to
  // apply to (10 such jobs were under Apply yourself yet counted in Review resumes, 21 vs 31).
  if (heldForFit(r.career, r.auto, r.toApprove)) return 'held';
  if (r.toApprove) return 'resume';
  if (applyYourself({state: r.auto, reason: r.reason})) return 'yourself';
  if (NEEDS.includes(r.auto || '')) return 'needs';
  return r.stage === 'ready' ? 'ready' : 'preparing';
}

// The tab of one job, from its records now. toApprove: pass resumesToApprove(store) when asking for many jobs.
// sections: pass inboxSections(store) too when asking for many jobs (it rebuilt the applied index for each).
export function pipelineTab(store: Store, jobId: string, toApprove: Set<string> = resumesToApprove(store), sections = inboxSections(store)): Tab {
  const q = store.db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(jobId) as {state: string; reason: string | null} | undefined;
  const job = store.job(jobId);
  return tabOf({gone: takenDown(job), career: job && careerOf(job).status, stage: stageOf(store, jobId).stage, dispatch: unresolvedDispatch(store, jobId) || null, auto: q?.state || null, reason: q?.reason, toApprove: toApprove.has(jobId), twin: sentRoleTwins(store, [jobId], sections).has(jobId)});
}

// The proof ladder (phase 6): how sure Studio is that an application reached the employer, strongest first.
// "Pressed Submit" isn't "submitted": until the employer's page or email says so, it says what is known.
export type Proof = {level: 'email' | 'page' | 'pressed' | 'yours'; say: string; at: number};
export function proofOf(store: Store, jobId: string): Proof | null {
  const db = store.db;
  // Earlier attempts and a receipt you undid cannot prove this attempt arrived.
  const start = db.prepare("SELECT rowid row,created_at at FROM job_events WHERE job_id=? AND kind IN ('reapply','submission_undone') ORDER BY rowid DESC LIMIT 1")
    .get(jobId) as {row: number; at: number} | undefined;
  const mail = db.prepare(`SELECT received_at at FROM mail_receipts WHERE job_id=? AND kind='confirmation'
    AND state IN ('recorded','corroborates') AND received_at>=? ORDER BY received_at LIMIT 1`)
    .get(jobId, start?.at ?? 0) as {at: number} | undefined;
  const ev = db.prepare(`SELECT json_extract(details_json,'$.evidence') e, created_at at FROM job_events
    WHERE job_id=? AND kind='submitted' AND rowid>? ORDER BY rowid`)
    .all(jobId, start?.row ?? 0) as {e: string | null; at: number}[];
  const by = (e: string[]) => ev.find(x => e.includes(x.e || ''));
  if (mail || by(['email'])) return {level: 'email', say: 'Confirmed by the employer\'s email', at: (mail || by(['email']))!.at};
  if (by(['confirmation_page', 'confirmed'])) return {level: 'page', say: 'Confirmation page seen', at: by(['confirmation_page', 'confirmed'])!.at};
  const d = unresolvedDispatch(store, jobId);
  if (d) return {level: 'pressed', say: 'Submit pressed, no confirmation yet', at: d.armed_at};
  if (ev.length) return {level: 'yours', say: 'You marked it submitted; no employer confirmation yet', at: ev[0].at};
  return null;
}

// Jobs Pipeline lists (work on documents or the form, or in the Auto-apply queue). Jobs → To apply leaves them out
// (99 jobs sat in both, so the same application seemed to be handled twice); started, a job lives in
// Pipeline only.
export const STARTED_KINDS = ['prepare_queued', 'resume_drafted', 'resume_edited', 'resume_imported', 'resume_linked', 'cover_drafted', 'cover_edited',
  'answers_saved', 'autofill', 'submitted', 'submitted_earlier', 'submission_undone', 'reapply', 'status', 'status_cleared'];
export function startedJobs(store: Store): Set<string> {
  return new Set([...(store.db.prepare(`SELECT DISTINCT job_id FROM job_events WHERE kind IN (${STARTED_KINDS.map(() => '?').join(',')})`).all(...STARTED_KINDS) as {job_id: string}[]),
    ...(store.db.prepare("SELECT job_id FROM auto_apply WHERE state NOT IN ('submitted','removed')").all() as {job_id: string}[])].map(r => r.job_id));
}
