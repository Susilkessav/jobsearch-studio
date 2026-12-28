// Collecting politely and only when something changed (docs/JOB-COLLECTION.md phases 2–3).
// - Conditional requests: each URL's ETag / Last-Modified is kept, so an unchanged board or list answers 304 with no
//   body (Greenhouse, Ashby, Lever and GitHub all do).
// - Pacing: one site at a time with a gap, longer for Workday, and a site that said "too many requests" is left alone
//   until it said to come back (or an hour), so queued links to it wait instead of being refused one by one.
// - Backoff: a rate limit is retried after hours, not minutes; other passing failures keep the short backoff.
// - Intervals: each board is checked as often as it posts roles that fit you.
import type {Store} from './store.ts';

type Fetched = {body: string; url: string; status: number; etag?: string; lastModified?: string};
export type Fetcher = (url: string, signal?: AbortSignal, limit?: number, headers?: Record<string, string>, post?: string) => Promise<Fetched>;
const HOUR = 3600000, DAY = 24 * HOUR;

const key = (url: string) => `validators:${url}`;
// The answer, or null when it hasn't changed. Call save() only once the body was used: a run that failed halfway
// must fetch the full body again next time, not get a 304 for something it never read.
export async function fetchIfChanged(store: Store, fetcher: Fetcher, url: string, limit?: number) {
  const row = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(key(url)) as {v: string} | undefined;
  const v = row ? JSON.parse(row.v) as {etag?: string; lastModified?: string} : {};
  const headers: Record<string, string> = {};
  if (v.etag) headers['If-None-Match'] = v.etag;
  if (v.lastModified) headers['If-Modified-Since'] = v.lastModified;
  const r = await fetcher(url, undefined, limit, headers);
  if (r.status === 304) return null;
  const save = () => { if (r.etag || r.lastModified) store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json')
    .run(key(url), JSON.stringify({etag: r.etag, lastModified: r.lastModified})); };
  return {...r, save};
}

// "retry after 120" (seconds) or an HTTP date, from the error message fetch.ts writes.
export function retryAfterMs(message: string, now = Date.now()) {
  const m = /retry after ([^;]+?)\.?$/i.exec(message); if (!m) return null;
  const n = Number(m[1]); if (Number.isFinite(n)) return n * 1000;
  const at = Date.parse(m[1]); return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

// HTTP and background browsers share refusals, so changing the reader never bypasses a site's wait.
const cooldowns = new Map<string, {until: number; status: string}>();
export function checkSite(host: string, now = Date.now()) {
  const c = cooldowns.get(host);
  // held: the site wasn't asked for this link, only for an earlier one.
  if (c && now < c.until) throw Object.assign(new Error(`Source returned HTTP ${c.status}; retry after ${Math.ceil((c.until - now) / 1000)}.`), {held: true});
}
export function deferSite(host: string, message: string, now = Date.now()) {
  const status = /HTTP (403|429|503)\b/.exec(message)?.[1];
  if (status) cooldowns.set(host, {status, until: Math.max(cooldowns.get(host)?.until || 0, now + Math.max(HOUR, retryAfterMs(message, now) ?? 0))});
}

// A Workday link its site refused is asked for once more, after the wait, then not again by itself, nor by "Retry" on a
// whole list. Waiting for the site's cool-down (held) isn't a refusal: it was never asked.
export const workdayRefused = (url: string | null | undefined, message: string | null) =>
  /^https?:\/\/[^/]+\.myworkday(jobs|site)\.com(\/|$)/i.test(url || '') && /HTTP (403|429|503)\b/.test(message || '');

// When a failed task runs again. A block or rate limit (403, 429, 503): what the site asked for, at least 1, 4, then
// 12 hours, and four tries in all. Anything else that passes: 30 s, 2, 8, 32 min (at most 2 hours), five tries.
export function backoff(message: string, attempts: number, now = Date.now()) {
  if (/HTTP (403|429|503)\b/.test(message)) {
    const floor = [HOUR, 4 * HOUR, 12 * HOUR][attempts - 1] ?? 12 * HOUR;
    return {retry: attempts < 4, wait: Math.max(floor, retryAfterMs(message, now) ?? 0)};
  }
  return {retry: attempts < 5, wait: Math.min(2 * HOUR, 30000 * 4 ** (attempts - 1))};
}

// One request at a time per site with a gap between them (3 s for Workday, which limits hard; 1 s elsewhere), and a
// site that refused is not asked again until its cool-down ends: the request fails at once with the same message, so
// the task waits its turn under backoff() without touching the site.
export function paced(fetcher: Fetcher, opts: {sleep?: (ms: number) => Promise<void>; now?: () => number} = {}): Fetcher {
  const last = new Map<string, number>(), tail = new Map<string, Promise<unknown>>();
  // Each site's requests take turns. With two lanes, two callers could pass the gap check together.
  const turn = <T>(host: string, run: () => Promise<T>) => {
    const p = (tail.get(host) || Promise.resolve()).then(run); tail.set(host, p.catch(() => {})); return p;
  };
  const sleep = opts.sleep || (ms => new Promise(r => setTimeout(r, ms))), now = opts.now || Date.now;
  return async (url, signal, limit, headers, post) => turn(new URL(url).hostname, async () => {
    const host = new URL(url).hostname, gap = /myworkdayjobs\.com$/.test(host) ? 3000 : 1000;
    checkSite(host, now());
    const wait = (last.get(host) ?? -Infinity) + gap - now(); if (wait > 0) await sleep(wait);
    checkSite(host, now());
    last.set(host, now());
    try { return await fetcher(url, signal, limit, headers, post); }
    catch (e) {
      const msg = (e as Error).message;
      deferSite(host, msg, now());
      throw e;
    }
  });
}

// How often to check a board, from how many roles that fit you it listed for the first time in the last 30 days:
// two a week or more, hourly; a couple a month, every 3 hours; one, every 6; none in 30 days, every 12; none in 90,
// once a day. An employer that sponsors visas is checked at least every 3 hours.
export function intervalFor(new30: number, new90: number, sponsor: boolean) {
  const h = new30 >= 8 ? 1 : new30 >= 2 ? 3 : new30 >= 1 ? 6 : new90 >= 1 ? 12 : 24;
  return (sponsor ? Math.min(h, 3) : h) * 3600;
}

// Pruning (docs/JOB-COLLECTION.md phase 8): a board with a month of history that hasn't listed a job the fit check
// liked in 30 days (its first pick-up doesn't count) is checked weekly. Settings → Sources says so, and "Check more
// often" keeps that board on its learned pace (PRUNE_KEEP, by source id).
export const WEEK = 7 * 86400, PRUNE_KEEP = 'prune_keep';
export const pruneKeep = (store: Store): Record<string, number> => { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(PRUNE_KEEP) as {v: string} | undefined; return r ? JSON.parse(r.v) : {}; };
export function learnIntervals(store: Store, sponsor: (company: string) => boolean, now = Date.now()) {
  const keep = pruneKeep(store);
  const rows = store.db.prepare(`SELECT s.id, s.connector, s.interval_seconds cur, c.display_name company,
      (SELECT max(l.first_seen_at) FROM source_documents d JOIN listings l ON l.document_id=d.id JOIN job_listings jl ON jl.listing_id=l.id
        WHERE d.source_id=s.id AND l.first_seen_at > (SELECT min(l2.first_seen_at) FROM source_documents d2 JOIN listings l2 ON l2.document_id=d2.id WHERE d2.source_id=s.id) + 3600000
        AND (SELECT json_extract(e.details_json,'$.verdict') FROM job_events e WHERE e.job_id=jl.job_id AND e.kind='triage' ORDER BY e.created_at DESC LIMIT 1) LIKE 'APPLY%') lastFit,
      (SELECT count(*) FROM source_documents d JOIN listings l ON l.document_id=d.id WHERE d.source_id=s.id AND l.first_seen_at>=?) n30,
      (SELECT count(*) FROM source_documents d JOIN listings l ON l.document_id=d.id WHERE d.source_id=s.id AND l.first_seen_at>=?) n90,
      (SELECT min(l.first_seen_at) FROM source_documents d JOIN listings l ON l.document_id=d.id WHERE d.source_id=s.id) first
    FROM sources s JOIN companies c ON c.id=s.company_id WHERE s.connector!='manual'`).all(now - 30 * DAY, now - 90 * DAY) as any[];
  const changed: {id: string; from: number; to: number}[] = [];
  for (const r of rows) {
    // A board's first collection lists everything it already had: those aren't new, so a board followed less than
    // 30 days ago keeps its interval until it has a month of history.
    if (!r.first || r.first > now - 30 * DAY) continue;
    // Workday: never more often than every 2 hours (owner's call; workday.ts).
    const quiet = !keep[r.id] && (!r.lastFit || r.lastFit < now - 30 * DAY);
    const to = quiet ? WEEK : r.connector === 'workday' ? Math.max(7200, intervalFor(r.n30, r.n90, sponsor(r.company))) : intervalFor(r.n30, r.n90, sponsor(r.company));
    if (to !== r.cur) { store.db.prepare('UPDATE sources SET interval_seconds=?, next_due_at=min(next_due_at, ?) WHERE id=?').run(to, now + to * 1000, r.id); changed.push({id: r.id, from: r.cur, to}); }
  }
  return changed;
}
