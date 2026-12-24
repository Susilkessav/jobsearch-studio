import {detailFor, STAGES, type Detail, type RunCode, type Stage} from '../../../packages/contracts/src/run-codes.ts';
import type {Store} from './store.ts';
export type {ApplicationPacket as DispatchPacket} from '../../../packages/contracts/src/index.ts';
export type Dispatch = {
  id: string;
  job_id: string;
  fill_attempt: string | null;
  url: string;
  packet_json: string | null;
  state: 'pending' | 'unknown' | 'confirmed' | 'reported' | 'aborted';
  reason: string | null;
  armed_at: number;
};
export const unresolvedDispatch = (store: Store, jobId: string) =>
  store.db.prepare("SELECT * FROM auto_dispatches WHERE job_id=? AND state IN ('pending','unknown')").get(jobId) as Dispatch | undefined;

export const dispatchStatus = (d: Dispatch) => ({
  dispatchId: d.id,
  state: d.state === 'pending' ? 'confirmation_pending' : 'outcome_unknown',
  reason: d.reason || 'Check the employer page or confirmation email before applying again.'
});

// ---- Run records (1.12, docs/UNIVERSAL-APPLYING.md). One per automatic run, written before its page opens.
export {RUN_CODES, type RunCode} from '../../../packages/contracts/src/run-codes.ts';
export type Pressed = 'no' | 'maybe' | 'yes';
export type Run = {id: string; job_id: string; posting_key: string | null; browser: 'chrome' | 'studio'; ext_version: string | null;
  started_at: number; ended_at: number | null; code: RunCode | null; reason: string | null; submit: Pressed | null; dispatch_id: string | null;
  settings_version: number | null; press_allowed_at: number | null; code_used_at: number | null; held_at: number | null;
  detail: string | null; codes_json: string | null; stages_json: string | null};
export const LEASE = 25 * 60000; // how long a run has its job (and its claim on the posting)
export const getRun = (store: Store, id: string) => store.db.prepare('SELECT * FROM auto_runs WHERE id=?').get(id) as Run | undefined;
export const latestRun = (store: Store, jobId: string) =>
  store.db.prepare('SELECT * FROM auto_runs WHERE job_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1').get(jobId) as Run | undefined;

// What the page shows is never kept: an older extension's reason quotes it ('"Gender" shows "…"', which may be cut off).
const noValues = (s: string) => s.replace(/\b(shows|filled|typed)\s+"(?:[^"\\]|\\.)*(?:"|\\?$)/gi, '$1 (value not kept)').slice(0, 500);

// The first ending stands: a duplicate or late report never adds another.
export function endRun(store: Store, run: Run, end: {code: RunCode; detail?: string | null; reason?: string | null; submit: Pressed}, now: number) {
  // The detail its page names, else the one the last check gave for the same main code.
  const was = getRun(store, run.id), detail = detailFor(end.code, end.detail) ?? (was?.code === end.code ? detailFor(end.code, was.detail) : null);
  return store.db.prepare('UPDATE auto_runs SET ended_at=?,code=?,detail=?,reason=?,submit=? WHERE id=? AND ended_at IS NULL')
    .run(now, end.code, detail, noValues(end.reason || '') || `No reason was given (${end.code}).`, end.submit, run.id).changes > 0;
}
// When a run first reached a stage. Only while it's open, so an ended record stays as it ended.
export function markStage(store: Store, run: {id: string} | undefined, stage: Stage, now: number) {
  if (run) store.db.prepare(`UPDATE auto_runs SET stages_json=json_set(coalesce(stages_json,'{}'),'$.'||@stage,@now)
    WHERE id=@id AND ended_at IS NULL AND json_extract(stages_json,'$.'||@stage) IS NULL`).run({id: run.id, stage, now});
}
export const stagesOf = (run: Pick<Run, 'stages_json'>) => JSON.parse(run.stages_json || '{}') as Partial<Record<Stage, number>>;
export const lastStage = (run: Pick<Run, 'stages_json'>) => { const s = stagesOf(run); return [...STAGES].reverse().find(x => s[x]) ?? null; };
// A run nobody reported (Chrome closed, the page stalled, Studio restarted). Once armed, Submit may have been pressed.
function endUnreported(store: Store, run: Run, why: string, now: number) {
  const armed = !!run.dispatch_id;
  return endRun(store, run, {code: armed ? 'submit_unknown' : 'interrupted', submit: armed ? 'maybe' : 'no',
    reason: armed ? `${why} Submit may have been pressed: check the employer page or confirmation email.` : why}, now);
}
// A dispatch whose page later said it may have pressed, while another was unresolved for that job: once that one is
// settled, this one goes back to unknown for you. Called wherever one is settled, and on every queue check.
export const heldRun = (store: Store, jobId: string) => store.db.prepare('SELECT * FROM auto_runs WHERE job_id=? AND held_at IS NOT NULL').get(jobId) as Run | undefined;
export function reopenHeld(store: Store) {
  for (const run of store.db.prepare('SELECT * FROM auto_runs WHERE held_at IS NOT NULL ORDER BY started_at').all() as Run[]) {
    if (unresolvedDispatch(store, run.job_id)) continue;
    store.db.prepare("UPDATE auto_dispatches SET state='unknown',reason=? WHERE id=? AND state='aborted'").run(TWICE, run.dispatch_id);
    store.db.prepare('UPDATE auto_runs SET held_at=NULL WHERE id=?').run(run.id);
  }
}
export const TWICE = 'This application may have been sent twice: two runs may have pressed Submit. Check the employer page and your email.';
// Called on every queue check: ends runs whose time is up, and follows a receipt you undid.
export function settleRuns(store: Store, now: number) {
  reopenHeld(store);
  for (const run of store.db.prepare('SELECT * FROM auto_runs WHERE ended_at IS NULL AND started_at<?').all(now - LEASE) as Run[])
    endUnreported(store, run, 'The run did not finish (the browser closed or the page stalled).', now);
  store.db.prepare(`UPDATE auto_runs SET code='submit_unknown',reason='The local receipt was undone. Check the employer before applying again.'
    WHERE code='confirmed' AND dispatch_id IN (SELECT id FROM auto_dispatches WHERE state='unknown')`).run();
}
// When Studio starts: whatever was open was cut off. Only the records change. Nothing is queued, started or pressed, and
// a page that outlived the restart can't be armed or pressed any more; its run's claim lasts until its time is up.
export function closeOpenRuns(store: Store, now = Date.now()) {
  return (store.db.prepare('SELECT * FROM auto_runs WHERE ended_at IS NULL').all() as Run[])
    .filter(run => endUnreported(store, run, 'Studio restarted during this run.', now)).length;
}
// A submission was recorded for this dispatch. A confirmation shows it was sent, not who pressed Submit, so an open run
// ends as Maybe and one already ended keeps its value. Your own report isn't a confirmation.
export function runRecorded(store: Store, dispatchId: string, code: 'confirmed' | 'submit_unknown', reason: string, now: number) {
  store.db.prepare("UPDATE auto_runs SET code=?,detail=NULL,reason=?,ended_at=coalesce(ended_at,?),submit=coalesce(submit,'maybe') WHERE dispatch_id=?")
    .run(code, reason, now, dispatchId);
}

// ---- What you do when a run stopped (docs/UNIVERSAL-APPLYING.md §4.6), the same on the job page, Today and Pipeline.
// next: what the button does. answer: the Questions step. resume: Resume Studio. page: the employer's page. review: What
// will be sent. sent: "was it sent?". wait and none: nothing to press here. again: whether the job may be run or filled
// again once that's done. Never for a job, posting or submission that isn't settled.
export type Next = {next: 'answer' | 'resume' | 'page' | 'review' | 'sent' | 'wait' | 'none'; say: string; again: boolean};
const page = (say: string): Next => ({next: 'page', say, again: true});
export const NEXT: Record<RunCode, Next> = {
  answer_conflict: {next: 'answer', say: 'Choose which of the two answers is right', again: true},
  approval_missing: {next: 'answer', say: 'OK the answers that wait for you', again: true},
  question_open: {next: 'answer', say: 'Answer what is still open', again: true},
  form_not_found: page('Open the page and go to its application form'),
  identity_unknown: page('Check that the page is this job, then press Fill yourself'),
  identity_conflict: {next: 'none', say: 'The page belongs to another job, so this one can’t be filled from it. Open the posting and look for the right one', again: false},
  already_claimed: {next: 'wait', say: 'Another Fill has this posting. Wait for it to finish', again: false},
  already_applied: {next: 'none', say: 'Nothing to do: this posting was already applied to', again: false},
  file_mismatch: page('Check the resume box on the page'),
  page_invalid: page('Look at the page and fix what it marks'),
  wall: page('Finish the check on the page yourself'),
  site_untrusted: {next: 'review', say: 'Review what will be sent, then press Submit yourself in your Chrome', again: true},
  site_paused: {next: 'review', say: 'You paused automatic submission on this site: review it and press Submit yourself', again: true},
  limit_reached: {next: 'wait', say: 'Nothing to do: it waits for the limit or the hold to end', again: true},
  trial: {next: 'review', say: 'Trial stops before Submit: review what would be sent', again: true},
  interrupted: page('Look at the page, or run it again'),
  submit_unknown: {next: 'sent', say: 'Check whether it was sent: the employer’s page or your email', again: false},
  confirmed: {next: 'none', say: 'Nothing to do: it was sent', again: false},
  other: page('Look at the page'),
};
export const EXACT: Partial<Record<Detail, Next>> = {
  captcha: page('Solve the CAPTCHA on the page yourself'),
  sms_or_authenticator: page('Enter the code from your phone on the page yourself'),
  sso_only: page('Sign in on the page yourself: this site takes only Google, LinkedIn or the like'),
  email_only: page('This site signs you in by an emailed link or code only: do that on the page yourself'),
  account_help: page('Finish the site’s account page yourself, up to its application form'),
  terms_required: page('Read the terms on the page and decide yourself'),
  login_rejected: page('Sign in on the page yourself: it refused the saved sign-in'),
  email_wait: page('Open the site’s email and use its code or link on the page'),
  site_refused: {next: 'wait', say: 'The site refused for now. Leave it for a while', again: false},
  resume_unapproved: {next: 'resume', say: 'Approve the resume', again: true},
  wrong_file: page('The resume box holds another file: remove it, then press Fill'),
  upload_failed: page('The page says the upload failed: attach the resume by hand'),
  upload_pending: page('The page hadn’t shown the resume yet: check it is attached'),
  frame_permission: page('Open the page, press Allow in the side panel, and Fill goes on'),
  field_not_held: page('Set the fields named here on the page yourself: it didn’t keep Studio’s answer'),
  still_loading: page('The page never finished loading: open it and see whether it does for you'),
  error_page: page('The site showed an error instead of the job: open it and see whether the job is still there'),
  apply_by_email: page('This job takes applications by email: send yours yourself'),
  posting_closed: {next: 'none', say: 'Nothing to do: the posting was taken down', again: false},
};
// A site that refused is left alone for a day; a page of another job stays closed to this one until its link is changed.
export function nextOf(run: Pick<Run, 'code' | 'detail' | 'ended_at' | 'posting_key'>, key?: string | null, now = Date.now()): Next {
  const next = EXACT[run.detail as Detail] || NEXT[run.code || 'other'];
  if (run.detail === 'site_refused' && now - (run.ended_at || 0) > 24 * 3600000) return {next: 'page', say: 'The site refused a day ago: try it again, or apply there yourself', again: true};
  if (run.code === 'identity_conflict' && key && run.posting_key && key !== run.posting_key) return {next: 'page', say: 'The link was changed since: run it again', again: true};
  return next;
}
// The job may have been stopped since by something else (you marked a duplicate): then the run isn't why it waits.
export const stoppedBy = (run: Pick<Run, 'ended_at'>, stoppedAt: number) => !!run.ended_at && Math.abs(stoppedAt - run.ended_at) < 5000;
