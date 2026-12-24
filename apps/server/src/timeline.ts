// One timeline per job (dashboard plan phase 9): what happened to it, in plain words, from the events Studio
// already records, so "what happened?" has one answer on the job page. Internal steps (searches, form reads, each
// Auto-apply step) are left out; the Activity page and the run's own steps show those.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';

type Row = {kind: string; details_json: string; created_at: number};
const SAY: Record<string, (d: any) => string> = {
  discovered: () => 'Found', changed: () => 'Posting updated', not_listed: () => 'Posting taken down', listed_again: () => 'Posting back up',
  triage: d => `Fit check: ${d.verdict === 'SKIP' ? 'skip' : d.verdict === 'APPLY-WITH-REFERRAL' ? 'apply with a referral' : 'apply'}`,
  user_state: d => ({dismissed: 'Skipped', saved: 'Saved', seen: 'Opened', unread: 'Back to undecided'} as Record<string, string>)[d.state] || `Marked ${d.state}`,
  deck_pick: () => 'Picked on the Deck', best_pick: () => 'Counted in the best-fits trial', prepare_queued: () => 'Preparing', resume_drafted: () => 'Resume drafted', resume_edited: () => 'Resume edited',
  resume_approved: () => 'Resume approved', resume_linked: () => 'Resume approved', resume_unlinked: () => 'Resume approval undone', deck_approved: () => 'Resume approved by rule', lane_c_approved: () => 'Resume approved by rule (lane C)',
  cover_drafted: () => 'Cover letter drafted', cover_approved: () => 'Cover letter approved', answers_saved: () => 'Answers saved',
  auto_scheduled: () => 'Scheduled for Auto-apply', fill_stopped: d => `Fill stopped${d.reason ? `: ${String(d.reason).split(';')[0]}` : ''}`,
  submitted: d => `Submitted${d.evidence === 'email' ? ' (confirmation email)' : d.evidence === 'confirmation_page' ? ' (confirmation page)' : ''}`,
  legacy_ledger: () => 'Applied (old ledger)', message_sent: d => `Message sent${d.to ? ` to ${d.to}` : ''}`, reached_out: () => 'Reached out',
  reply_received: d => `Reply${d.from ? ` from ${d.from}` : ''}`, status: d => `Status: ${d.status}`, merged: () => 'Merged with a duplicate posting',
};

export function jobTimeline(store: Store, jobId: string) {
  const rows = store.db.prepare(`SELECT kind, details_json, created_at FROM job_events WHERE job_id=? AND kind IN (${Object.keys(SAY).map(() => '?').join(',')})
    ORDER BY created_at DESC, rowid DESC LIMIT 200`).all(jobId, ...Object.keys(SAY)) as Row[];
  return rows.map(r => { let d: any = {}; try { d = JSON.parse(r.details_json); } catch { /* an event with no details */ }
    return {at: r.created_at, kind: r.kind, say: SAY[r.kind](d)}; });
}

export function timeline(app: FastifyInstance, store: Store) {
  app.get('/api/v1/jobs/:id/timeline', async (req, reply) => {
    const id = (req.params as {id: string}).id;
    if (!store.job(id)) return reply.code(404).send({error: 'Job not found.'});
    return {events: jobTimeline(store, id)};
  });
}
