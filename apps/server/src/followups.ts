// Status follow-ups close by themselves (whole-Studio plan phase 5). "Check application status" was 129 items on
// Today that Studio itself could have answered: an application someone replied to, one closed (rejected, an offer,
// withdrawn) or whose posting was taken down needs no check. Run hourly and at startup (main.ts).
// (dashboard plan phase 7): message follow-ups too (they never closed: 133 of 169 overdue), when the person
// replied, the job closed or you skipped it; and any reminder over 30 days past due with no answer.
import type {Store} from './store.ts';

const DAY = 86400000;

export function settleFollowups(store: Store, now = Date.now()) {
  const db = store.db, close = db.prepare("UPDATE followups SET state='cancelled', closed_reason=?, closed_at=? WHERE id=? AND state='pending'");
  const rows = db.prepare(`SELECT f.id, f.job_id, f.kind, f.due_at, f.created_at,
      EXISTS (SELECT 1 FROM job_events e WHERE e.job_id=f.job_id AND e.kind='reply_received' AND e.created_at>=f.created_at)
        OR EXISTS (SELECT 1 FROM messages m WHERE m.job_id=f.job_id AND m.direction='in' AND m.created_at>=f.created_at)
        OR EXISTS (SELECT 1 FROM messages m WHERE f.contact_id IS NOT NULL AND m.contact_id=f.contact_id AND m.direction='in' AND m.created_at>=f.created_at) AS replied,
      (SELECT json_extract(e.details_json,'$.status') FROM job_events e WHERE e.job_id=f.job_id AND e.kind='status' ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1) AS status FROM followups f WHERE f.state='pending' AND f.kind IN ('application','message')`).all() as {id: string; job_id: string | null; kind: string; due_at: number; replied: number; status: string | null}[];
  let closed = 0;
  db.transaction(() => { for (const r of rows) {
    const job = r.job_id ? store.job(r.job_id) : null;
    // An interview closes the status check, not a note to a person (they may be how you got it).
    const done = r.kind === 'application' ? ['rejected', 'withdrawn', 'archived', 'offer', 'interviewing'] : ['rejected', 'withdrawn', 'archived', 'offer'];
    const why = r.replied ? 'reply_received' : done.includes(r.status || '') ? r.status
      : ['not_listed', 'closed_confirmed'].includes(job?.availability || '') ? 'posting_closed'
      : job?.userState === 'dismissed' ? 'job_skipped'
      : now - r.due_at > 30 * DAY ? 'no_answer_30d' : null;
    if (why) closed += close.run(why, now, r.id).changes;
  } })();
  return closed;
}
