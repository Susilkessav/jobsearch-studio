import {proofOf} from './pipeline.ts';
import type {Store} from './store.ts';

type Event = {kind: string; at: number; evidence?: string; status?: string; answer?: string};
const evidence = (kind?: string) => kind === 'email' ? 'Employer email' : kind === 'confirmation_page' || kind === 'confirmed'
  ? 'Employer confirmation page' : kind === 'user_report' ? 'Your report' : 'Recorded submission';

export function submissionHistory(store: Store, jobId: string, events: Event[]) {
  const current = events.findLast(e => e.kind === 'submitted');
  const proof = current ? proofOf(store, jobId) : null;
  // Corroborating emails and receipts strengthen the current evidence, rather than adding submissions to the timeline.
  const earlier = events.flatMap(e => {
    switch (e.kind) {
      case 'submitted_earlier': return [{at: e.at, say: `Earlier submission · ${evidence(e.evidence)}`}];
      case 'submission_undone': return [{at: e.at, say: 'Submission record undone'}];
      case 'reapply': return [{at: e.at, say: 'New application attempt started'}];
      case 'applied_twice': return [{at: e.at, say: 'A separate submission was reported. Check the employer’s records.'}];
      case 'applied_twice_settled': return [{at: e.at, say: e.answer === 'once' ? 'You checked: the second email was a repeat, one application.' : 'You checked: two applications went in.'}];
      default: return [];
    }
  });
  return {current: current ? {at: current.at, say: proof?.say || evidence(current.evidence)} : null, earlier};
}

// Outcomes belong to the attempt that was open when they arrived.
export function submissionAttempts(store: Store, now: number) {
  return store.db.prepare(`WITH timeline AS (
    SELECT job_id, rowid seq, created_at at, kind,
      lead(created_at,1,?) OVER order_of_work until,
      lead(rowid,1,0) OVER order_of_work untilSeq
    FROM job_events WHERE kind IN ('submitted','submitted_earlier','reapply') AND created_at<=?
    WINDOW order_of_work AS (PARTITION BY job_id ORDER BY created_at,rowid)
  ) SELECT job_id,seq,at,until,untilSeq FROM timeline WHERE kind<>'reapply' ORDER BY at,seq`)
    .all(now + 1, now) as {job_id: string; seq: number; at: number; until: number; untilSeq: number}[];
}
