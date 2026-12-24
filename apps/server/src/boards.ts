// Board finder: a company's own Greenhouse, Ashby or Lever board, found from a job link on it or from the company's
// careers page, followed as a source that keeps only roles that fit you (family and seniority, as the Inbox does).
// One followed board then brings every new fitting role for free, without re-finding.
import type {Store} from './store.ts';
import {httpUrl} from './fetch.ts';
import {workdayBoardOf} from './workday.ts';

// A Workday board is its site's host and name: "cadence.wd1.myworkdayjobs.com/University_Talent_NCG" (workday.ts).
export type Found = {ats: 'greenhouse' | 'ashby' | 'lever' | 'workable' | 'recruitee' | 'smartrecruiters' | 'workday'; board: string; careersUrl: string};
type Fetch = (url: string) => Promise<{body: string; url: string}>;

// A board from any link to it: a posting, the board page, Greenhouse's embed script or its API.
// Greenhouse board names are tokens; "embed" and "v1" are paths, not boards.
export function boardOf(link: string): {ats: Found['ats']; board: string} | null {
  let u: URL; try { u = new URL(link); } catch { return null; }
  const first = u.pathname.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch { return s; } }); // Ashby's "Bioscope%20AI"
  const name = (s?: string) => s && (/^[a-zA-Z0-9._-]{1,100}$/.test(s) || (/^(jobs\.ashbyhq\.com|jobs\.lever\.co)$/.test(u.hostname) && /^[\w .&'-]{1,100}$/.test(s))) ? s : null;
  if (/^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(u.hostname)) {
    const b = first[0] === 'embed' ? u.searchParams.get('for') : first[0];
    return name(b ?? undefined) ? {ats: 'greenhouse', board: b!} : null;
  }
  if (u.hostname === 'boards-api.greenhouse.io' && first[0] === 'v1' && first[1] === 'boards') return name(first[2]) ? {ats: 'greenhouse', board: first[2]} : null;
  if (u.hostname === 'jobs.ashbyhq.com') return name(first[0]) ? {ats: 'ashby', board: first[0].toLowerCase()} : null;
  if (u.hostname === 'jobs.lever.co') return name(first[0]) ? {ats: 'lever', board: first[0].toLowerCase()} : null;
  // Workable (apply.workable.com/<account>), Recruitee (<company>.recruitee.com), SmartRecruiters (jobs.smartrecruiters.com/<Company>).
  if (u.hostname === 'apply.workable.com' && first[0] !== 'j' && first[0] !== 'api') return name(first[0]) ? {ats: 'workable', board: first[0].toLowerCase()} : null;
  const rc = /^([a-z0-9-]{2,60})\.recruitee\.com$/.exec(u.hostname); if (rc && rc[1] !== 'www') return {ats: 'recruitee', board: rc[1]};
  if (/^(jobs|careers)\.smartrecruiters\.com$/.test(u.hostname)) return name(first[0]) ? {ats: 'smartrecruiters', board: first[0]} : null;
  const wd = workdayBoardOf(u.href); if (wd) return {ats: 'workday', board: `${wd.host}/${wd.site}`};
  return null;
}

// The board a page links to (links, scripts, iframes, or a URL written in its code). Several different boards on one
// page (a job aggregator, a portfolio list) are not one employer's board: none is chosen.
export function boardOnPage(html: string, base: string) {
  const urls = new Set<string>();
  for (const m of html.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)) { try { urls.add(new URL(m[1].replace(/&amp;/g, '&'), base).href); } catch {} }
  for (const m of html.matchAll(/https?:\/\/(?:job-boards|boards|boards-api)(?:\.eu)?\.greenhouse\.io\/[^\s"'<>\\)]+|https?:\/\/jobs\.(?:ashbyhq\.com|lever\.co)\/[^\s"'<>\\)]+|https?:\/\/(?:apply\.workable\.com|[a-z0-9-]+\.recruitee\.com|jobs\.smartrecruiters\.com)\/[^\s"'<>\\)]*/gi)) urls.add(m[0]);
  const found = new Map<string, {ats: Found['ats']; board: string}>();
  for (const u of urls) { const b = boardOf(u); if (b) found.set(`${b.ats}:${b.board.toLowerCase()}`, b); }
  return found.size === 1 ? [...found.values()][0] : null;
}

// From a link: the board itself if the link is on one, else the page, then its /careers and /jobs pages.
export async function findBoard(fetcher: Fetch, link: string): Promise<Found | null> {
  const start = httpUrl(link), direct = boardOf(start.href);
  if (direct) return {...direct, careersUrl: start.href};
  const tried = new Set<string>();
  for (const url of [start.href, new URL('/careers', start).href, new URL('/jobs', start).href]) {
    if (tried.has(url)) continue; tried.add(url);
    const page = await fetcher(url).catch(() => null); if (!page) continue;
    const b = boardOnPage(page.body, page.url); if (b) return {...b, careersUrl: page.url};
  }
  return null;
}

// Follow it: a source that keeps only fitting roles, collected now. A board already followed is left as it is.
// Workday boards are off: Workday refused nearly all of Studio's checks (132 of 135), and a
// hidden browser must not be used to get past that. The boards followed before are paused and can't be resumed.
export const WORKDAY_OFF = "Workday boards are off: Workday refuses Studio's checks, and Studio doesn't go around that. Paste a job's link or its description instead.";
export function followBoard(store: Store, company: string, f: Found, relevantOnly = true) {
  if (f.ats === 'workday') throw Object.assign(new Error(WORKDAY_OFF), {statusCode: 409});
  const known = store.db.prepare('SELECT id FROM sources WHERE source_key=?').get(`${f.ats}:${f.ats === 'greenhouse' ? f.board : f.board.toLowerCase()}`) as {id: string} | undefined;
  if (known) return {...followedBoard(store, known.id), added: false};
  const sourceId = store.addBoard(company, f.board, f.careersUrl, f.ats, {relevantOnly});
  const taskId = store.enqueueOnce('collect', sourceId, `found:${Date.now()}`);
  return {sourceId, taskId, state: 'enabled', added: true};
}

export function followedBoard(store: Store, sourceId: string) {
  const source = store.source(sourceId);
  const task = store.db.prepare("SELECT id FROM tasks WHERE kind='collect' AND entity_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(sourceId) as {id: string} | undefined;
  return {sourceId, taskId: task?.id ?? null, state: source.access_state};
}
