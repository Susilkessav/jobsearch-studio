// Bookmarks are local to this browser. Approval and dismissal still require a confirmed server response.
export type ReviewView = 'review' | 'later' | 'attention';
export type ReviewSession = {
  view: ReviewView;
  bookmarks: Partial<Record<ReviewView, string>>;
  later: Record<string, true>;
  problems: Record<string, 'check' | 'save'>;
  lastBatch?: {id: string; recorded: string[]};
  completed: Record<string, 'approved' | 'dismissed'>;
};

const KEY = 'studio.resume-review';
export function readReviewSession(): ReviewSession {
  const empty: ReviewSession = {view: 'review', bookmarks: {}, later: {}, problems: {}, completed: {}};
  try {
    const saved: Partial<ReviewSession> = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
    return {
      view: saved.view === 'later' || saved.view === 'attention' ? saved.view : 'review',
      lastBatch: saved.lastBatch, bookmarks: saved.bookmarks || {}, later: saved.later || {}, problems: saved.problems || {}, completed: saved.completed || {},
    };
  } catch { return empty; }
}

export function saveReviewSession(session: ReviewSession) {
  try { localStorage.setItem(KEY, JSON.stringify(session)); } catch { /* Review still works if storage is unavailable. */ }
}

export function withoutVersion<T>(entries: Record<string, T>, version: string) {
  if (!(version in entries)) return entries;
  const next = {...entries};
  delete next[version];
  return next;
}
