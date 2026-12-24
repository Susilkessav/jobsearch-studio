import {family} from './classify.ts';
import {canonicalUrl} from './importers.ts';

// SimplifyJobs keeps the machine-readable data behind its New-Grad-Positions README here (about 19k rows, 13 MB).
export const SIMPLIFY_NEW_GRAD = 'https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json';

// Boards an import reads through their APIs. Company career sites are left out: most render in JavaScript and would
// only fill the queue with "no job text" errors. EU Greenhouse boards aren't read yet.
const IMPORTABLE = /(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|myworkdayjobs\.com|smartrecruiters\.com)$/;
const CATEGORIES = new Set(['Software', 'Software Engineering', 'AI/ML/Data', 'Data Science, AI & Machine Learning']);
// For someone who needs sponsorship, a listing Simplify marks as never sponsoring is skipped before it's fetched.
const NO_SPONSOR = new Set(['Does Not Offer Sponsorship', 'U.S. Citizenship is Required']);

// The new postings worth importing: active, software or AI/data, posted in the last `days`, on a board an import can
// read, in a role family you target, newest first, at most `max`. `known` says a link was already queued once.
export function simplifyPicks(rows: unknown, known: (url: string) => boolean, now = Date.now(), days = 7, max = 25) {
  if (!Array.isArray(rows)) throw new Error('SimplifyJobs listings changed shape (expected an array).');
  const picks: {url: string; company: string; posted: number}[] = [];
  for (const l of rows as any[]) {
    if (!l || l.active !== true || l.is_visible === false || typeof l.url !== 'string' || typeof l.title !== 'string') continue;
    if (!CATEGORIES.has(l.category) || NO_SPONSOR.has(l.sponsorship) || family(l.title) === 'other') continue;
    if (!(now / 1000 - l.date_posted < days * 86400)) continue;
    let url: string; try { url = canonicalUrl(l.url); const host = new URL(url).hostname; if (!IMPORTABLE.test(host) || /\.eu\.greenhouse\.io$/.test(host)) continue; } catch { continue; }
    if (!known(url)) picks.push({url, company: String(l.company_name || '').trim(), posted: l.date_posted});
  }
  return picks.sort((a, b) => b.posted - a.posted).slice(0, max);
}

// ---- More new-grad lists (docs/JOB-COLLECTION.md phase 2) -------------------------------------------------
// Read hourly with conditional requests (poll.ts). A link already imported from any list is skipped, so the same
// posting on two lists is one import; a board link the import can't read is skipped as Simplify's are.
export type Pick = {url: string; company: string; posted: number};
type Resolve = (url: string) => Promise<string | null>;
export type ListSource = {origin: string; url: string; limit?: number; picks: (body: string, known: (url: string) => boolean, resolve: Resolve, now: number) => Promise<Pick[]>};
const MAX = 25, DAY = 86400000;
// Titles a new grad doesn't apply to; Simplify's own list is already filtered, the others aren't all.
export const NOT_NEW_GRAD = /\b(intern(ship)?|co-?op|senior|sr\.?|staff|principal|lead|manager|director|iii|iv)\b/i;
const importable = (url: string) => { try { const host = new URL(url).hostname; return IMPORTABLE.test(host) && !/\.eu\.greenhouse\.io$/.test(host); } catch { return false; } };
const fits = (title: string) => family(title) !== 'other' && !NOT_NEW_GRAD.test(title);

// "14h", "2d", "3w", "1mo" → days ago.
export const ageDays = (s: string) => { const m = /(\d+)\s*(mo|h|d|w)/i.exec(s); if (!m) return null; const n = Number(m[1]);
  return ({h: n / 24, d: n, w: n * 7, mo: n * 30} as Record<string, number>)[m[2].toLowerCase()]; };

// A Markdown table in a README: rows as {column name: cell}, the link in a cell kept as `<name>.url`.
export function markdownRows(md: string) {
  const rows: Record<string, string>[] = []; let head: string[] | null = null;
  for (const line of md.split('\n')) {
    if (!line.startsWith('|')) { head = null; continue; }
    const cells = line.slice(1, line.trimEnd().endsWith('|') ? line.trimEnd().length - 1 : undefined).split('|').map(c => c.trim());
    if (!head) { head = cells.map(c => c.replace(/[*_]/g, '').toLowerCase()); continue; }
    if (cells.every(c => /^:?-+:?$/.test(c))) continue;
    const row: Record<string, string> = {};
    cells.forEach((c, i) => { const name = head![i] || String(i);
      row[name] = c.replace(/<[^>]+>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_]/g, '').trim();
      const link = /href="([^"]+)"/.exec(c)?.[1] || /\]\((https?:\/\/[^)\s]+)\)/.exec(c)?.[1]; if (link) row[name + '.url'] = link; });
    rows.push(row);
  }
  return rows;
}

// zapply's links name the board: greenhouse-<board>-<id>, ashby-<board>-<uuid>, lever-<board>-<uuid>. Others redirect.
export function zapplyTarget(link: string) {
  const m = /zapply\.jobs\/l\/d\/([a-z]+)-(.+?)\/?(\?|$)/.exec(link); if (!m) return null;
  const [, ats, rest] = m, uuid = /^(.+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(rest), gh = /^(.+)-(\d+)$/.exec(rest);
  if (ats === 'greenhouse' && gh) return `https://job-boards.greenhouse.io/${gh[1]}/jobs/${gh[2]}`;
  if (ats === 'ashby' && uuid) return `https://jobs.ashbyhq.com/${uuid[1]}/${uuid[2]}`;
  if (ats === 'lever' && uuid) return `https://jobs.lever.co/${uuid[1]}/${uuid[2]}`;
  return null;
}

// Newest first, every check passed, at most MAX; a link that only redirects is followed at most 40 times a run.
async function choose(cands: {title: string; company: string; link: string; posted: number; direct: string | null}[], known: (u: string) => boolean, resolve: Resolve, now: number) {
  const out: Pick[] = []; let followed = 0;
  for (const c of cands.filter(c => fits(c.title) && now - c.posted < 7 * DAY).sort((a, b) => b.posted - a.posted)) {
    if (out.length >= MAX) break;
    let url = c.direct;
    if (!url) { if (followed++ >= 40) continue; url = await resolve(c.link).catch(() => null); }
    if (!url || !importable(url)) continue;
    try { url = canonicalUrl(url); } catch { continue; }
    if (!known(url) && !out.some(p => p.url === url)) out.push({url, company: c.company, posted: c.posted});
  }
  return out;
}

export const LISTS: Record<string, ListSource> = {
  'simplify-newgrad': {origin: 'simplify', url: SIMPLIFY_NEW_GRAD, limit: 32 * 1024 * 1024,
    picks: async (body, known, _r, now) => simplifyPicks(JSON.parse(body), known, now)},
  // vanshb03/New-Grad-2027: Simplify's format without categories; its links are go.vansh.nyc redirects.
  vanshb03: {origin: 'vanshb03', url: 'https://raw.githubusercontent.com/vanshb03/New-Grad-2027/dev/.github/scripts/listings.json', limit: 8 * 1024 * 1024,
    picks: async (body, known, resolve, now) => {
      const rows = JSON.parse(body); if (!Array.isArray(rows)) throw new Error('vanshb03 listings changed shape (expected an array).');
      return choose(rows.filter((l: any) => l?.active === true && l.is_visible !== false && typeof l.url === 'string' && typeof l.title === 'string' && !NO_SPONSOR.has(l.sponsorship))
        .map((l: any) => ({title: l.title, company: String(l.company_name || '').trim(), link: l.url, posted: l.date_posted * 1000, direct: importable(l.url) ? l.url : null})), known, resolve, now);
    }},
  // speedyapply/2027-SWE-College-Jobs: a README table of US new-grad roles; links go straight to the posting.
  speedyapply: {origin: 'speedyapply', url: 'https://raw.githubusercontent.com/speedyapply/2027-SWE-College-Jobs/main/NEW_GRAD_USA.md',
    picks: async (body, known, resolve, now) => choose(markdownRows(body).filter(r => r['posting.url'] && r.position).map(r => ({title: r.position, company: r.company || '',
      link: r['posting.url'], posted: now - (ageDays(r.age || '') ?? 99) * DAY, direct: r['posting.url']})), known, resolve, now)},
  // zapplyjobs: a README table with a visa column; roles that say no sponsorship or citizens only are skipped.
  zapply: {origin: 'zapply', url: 'https://raw.githubusercontent.com/zapplyjobs/New-Grad-Software-Engineering-Jobs-2027/main/README.md',
    picks: async (body, known, resolve, now) => choose(markdownRows(body).filter(r => r['apply.url'] && r.role && !/no\b|citizen|❌/i.test(r.visa || '')).map(r => ({title: r.role,
      company: r.company || '', link: r['apply.url'], posted: now - (ageDays(r.posted || '') ?? 99) * DAY, direct: zapplyTarget(r['apply.url'])})), known, resolve, now)},
};

// A redirecting list link, followed once and remembered (an empty answer: it led nowhere Studio can import).
export async function resolveLink(db: import('better-sqlite3').Database, fetcher: (url: string) => Promise<{url: string}>, link: string) {
  const k = `listlink:${link}`, hit = db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(k) as {v: string} | undefined;
  if (hit) return JSON.parse(hit.v) as string || null;
  const to = await fetcher(link).then(r => r.url, () => null);
  if (to !== null) db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(k, JSON.stringify(importable(to) ? to : ''));
  return to && importable(to) ? to : null;
}
