// When a job's own posting changes (UNIVERSAL-APPLYING.md §4.5 and 1.13), what was approved for the old one no
// longer counts. Nothing is deleted: approved files, answers, packets and receipts stay as history. target.ts exports
// this too; it is its own file because store.ts calls it, and target.ts depends on store.ts.
import type {Store} from './store.ts';
import {unresolvedDispatch} from './auto-dispatch.ts';
import {comparePosting} from './posting-match.ts';

// When the job's posting last changed (zeros: never). An approval kept as a record of its own counts only if it is
// newer: a job_events row by rowid (cover_approved, conflict_ok, auto_scheduled, lane_c …), any other by time.
export function approvalsSince(store: Store, jobId: string): {row: number; at: number} {
  const r = store.db.prepare("SELECT rowid row, created_at at FROM job_events WHERE job_id=? AND kind='posting_changed' ORDER BY rowid DESC LIMIT 1").get(jobId) as {row: number; at: number} | undefined;
  return r ?? {row: 0, at: 0};
}

export function postingChanged(store: Store, jobId: string, from: string, to: string): {ok: true} | {ok: false; why: string} {
  const db = store.db;
  if (from === to || comparePosting(from, to) === 'same') return {ok: false, why: 'it is the same posting'};
  return db.transaction((): {ok: true} | {ok: false; why: string} => {
    // Sent, or possibly sent: that application keeps its posting. A submission you undid, or applying again, doesn't count.
    if (unresolvedDispatch(store, jobId)) return {ok: false, why: 'a submission is still awaiting confirmation'};
    if (db.prepare(`SELECT 1 FROM job_events e WHERE e.job_id=? AND e.kind='submitted' AND e.rowid>coalesce((SELECT max(u.rowid) FROM job_events u
      WHERE u.job_id=e.job_id AND u.kind IN ('submission_undone','reapply')),0)`).get(jobId)
      || db.prepare("SELECT 1 FROM auto_apply WHERE job_id=? AND state='submitted'").get(jobId)) return {ok: false, why: 'its application was already sent'};
    const now = Date.now();
    store.event(jobId, 'posting_changed', {from, to});
    // The resume, as when its draft changes (unlinkIfChanged): the file and its row stay, and when it was approved.
    const approved = db.prepare('SELECT pdf_sha256 AS pdfSha256, approved_at AS approvedAt FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL').all(jobId) as {pdfSha256: string; approvedAt: number}[];
    if (approved.length) {
      db.prepare('UPDATE artifacts SET approved_at=NULL WHERE job_id=?').run(jobId);
      store.event(jobId, 'resume_unlinked', {pdfSha256: approved.map(a => a.pdfSha256), approved, reason: "the job's posting changed"});
    }
    db.prepare('UPDATE auto_packet_reviews SET approved_at=NULL,queued_at=NULL WHERE job_id=?').run(jobId);
    // An unused grant stops working (readiness needs its run's own end time); used_at would say Submit was pressed.
    db.prepare('UPDATE auto_grants SET expires_at=min(expires_at,?) WHERE job_id=? AND used_at IS NULL').run(now, jobId);
    // A run in progress ends by its own report. Anything waiting goes back to the resume, with no time set.
    db.prepare("UPDATE auto_apply SET due_at=NULL WHERE job_id=?").run(jobId);
    const queued = db.prepare(`UPDATE auto_apply SET state='waiting_resume',reason='the posting changed: approve a resume for the new one',updated_at=?
      WHERE job_id=? AND state IN ('waiting_resume','waiting_outreach','scheduled','would_submit')`).run(now, jobId).changes;
    // The new posting needs its own fit check. A newer one also ends an older Run now or Schedule (explicitRun, auto.ts).
    if (queued) store.enqueue('triage', jobId, `posting-changed:${now}`);
    return {ok: true};
  })();
}
