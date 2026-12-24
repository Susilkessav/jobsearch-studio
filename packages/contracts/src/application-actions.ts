// Capabilities for display. The server checks the posting, approvals and current state again on every mutation.
export function runControls({state, mode, blocked, resumeApproved, submitted, packet}: {
  state?: string | null; mode?: string; blocked?: unknown; resumeApproved?: boolean; submitted?: boolean;
  packet?: {stale?: boolean} | null;
}) {
  const unresolved = state === 'confirmation_pending' || state === 'outcome_unknown';
  const stopped = state === 'left_for_you' || state === 'would_submit';
  const available = !submitted && !blocked && mode !== 'off' && resumeApproved !== false && !unresolved
    && state !== 'submitted' && state !== 'running';
  return {schedule: !!available && !stopped, retry: !!available && stopped && (!packet || !!packet.stale),
    remove: !!state && !submitted && !unresolved && state !== 'removed' && state !== 'submitted'};
}

export function packetControls({state, mode, tested, review}: {
  state?: string | null; mode?: string; tested?: boolean | null;
  review?: {stale?: boolean; approvedAt: number | null; queuedAt: number | null} | null;
}) {
  const canReview = !!review && !review.stale && (state === 'would_submit' || state === 'left_for_you');
  const approved = !!review && review.approvedAt !== null;
  const queued = !!review?.queuedAt && (state === 'scheduled' || state === 'running');
  const canQueue = canReview && mode === 'on' && tested === true;
  return {approve: canReview && !approved, approveAndQueue: canQueue && !approved,
    queue: canQueue && approved && !queued, revoke: approved && state !== 'confirmation_pending' && state !== 'outcome_unknown', queued};
}
