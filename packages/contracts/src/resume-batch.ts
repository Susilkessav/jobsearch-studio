// Which drafts "Use the best" links in one press: every check passes and fit is at least 50, best fits first, and at
// most 3 per company (30 applications to one employer in a day reads as spam to its recruiters). You press it; each
// draft still goes through the same link route, and its checks run again there.
export const BATCH_FIT = 50, BATCH_PER_COMPANY = 3;
export function batchPick<T extends {ok: boolean; fit: number; company: string}>(items: T[]): T[] {
  const per = new Map<string, number>();
  return [...items].filter(x => x.ok && x.fit >= BATCH_FIT).sort((a, b) => b.fit - a.fit).filter(x => {
    const k = x.company.trim().toLowerCase(), n = per.get(k) || 0;
    if (n >= BATCH_PER_COMPANY) return false; per.set(k, n + 1); return true;
  });
}
