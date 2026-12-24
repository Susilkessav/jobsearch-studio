// A company's own careers page (docs/archive/HANDS-OFF-APPLYING.md §6). Many startups have no board under their name,
// but their site shows a hosted one (Ashby 39%, Greenhouse 13%, Lever about 5% of 967 seed-to-Series C boards). Two
// steps, shared by the resolver (job-board ads) and hiring posts:
//   1. The company's website: a link you or the poster gave, YC's company list (the public yc-oss dataset, refreshed
//      weekly: 9,671 names with their sites), the site pages its company brief read, else Wikidata's "official
//      website" (most large employers: Booz Allen → boozallen.com). Never guessed.
//   2. The board finder reads that site, its /careers and /jobs pages and its careers. and jobs. hosts; the board's
//      public list is matched to the role. A Workday site is named, never
//      searched.
// Tried on 40 LinkedIn ads Studio couldn't resolve: they were large employers and agencies, 1 in YC's list;
// Wikidata knew most large employers' sites, and Booz Allen's careers host led to its Workday site.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Store} from './store.ts';
import {companyKey} from './briefs.ts';
import {norm} from './answers.ts';
// A company's name for finding its website: only legal endings dropped. companyKey also drops AI, Labs, Technologies,
// right for matching your records ("Otter.ai" is Otter) but wrong here ("Salt AI" became "salt" and got Salt
// Security's site). The caches below were rebuilt with this key (v2 files).
const LEGAL_END = new Set(['inc', 'incorporated', 'llc', 'ltd', 'co', 'corp', 'corporation', 'company', 'plc', 'gmbh']);
export const siteName = (name: string) => { const w = norm(name).split(' ').filter(Boolean), core = w.filter(x => !LEGAL_END.has(x)); return (core.length ? core : w).join(' '); };
// A second, looser look: also without Labs, Technologies or HQ ("Nessie Labs" is YC's "Nessie"), never without AI.
const LOOSE_END = new Set(['labs', 'technologies', 'technology', 'hq']);
const looseName = (name: string) => { const w = siteName(name).split(' '), core = w.filter(x => !LOOSE_END.has(x)); return (core.length ? core : w).join(' '); };
import {boardOnPage, findBoard, type Found} from './boards.ts';
import {AGGREGATOR} from './apify.ts';
import {inPage} from './careers-browser.ts';
import {safeFetch} from './fetch.ts';

export type Posting = {title: string; location: string; url: string};
type Get = (url: string) => Promise<{body: string; url?: string}>;
type Choose = (job: {title: string; location?: string}, postings: Posting[]) => Posting | null;
const DATA = fileURLToPath(new URL('../../../data/', import.meta.url));
// Under the test runner (node --test sets NODE_TEST_CONTEXT) nothing here reaches the network or your data folder unless
// a test passes its own fetch and folder (a test's "Acme" was looked up on Wikidata and cached in data/).
const TESTING = !!process.env.NODE_TEST_CONTEXT;
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
// Not a company's own site: social sites, job boards and application systems (a board link is found directly instead).
const NOT_SITE = /(^|\.)(linkedin\.com|licdn\.com|twitter\.com|x\.com|t\.co|lnkd\.in|bsky\.app|youtube\.com|youtu\.be|instagram\.com|facebook\.com|medium\.com|substack\.com|github\.com|calendly\.com|forms\.gle|google\.com|notion\.site|ycombinator\.com|news\.ycombinator\.com|wellfound\.com|angel\.co)$/i;

// ---- 1. The website ----
const YC_URL = 'https://yc-oss.github.io/api/companies/all.json', WEEK = 7 * 86400000;
let yc: Record<string, string> | null = null;
const ycFile = (dir = DATA) => join(dir, 'yc-sites.v2.json');
// YC's list, kept as name → website (a few hundred KB of the 11 MB file); read again once a week.
// The list is 11 MB, over the usual 10 MB download limit: 32 MB for this one file.
export async function refreshYc(get?: Get, now = Date.now(), dir?: string) {
  if (TESTING && (!get || !dir)) return {fresh: false};
  get ??= u => safeFetch(u, undefined, 32 * 1048576); dir ??= DATA;
  const f = ycFile(dir);
  if (existsSync(f) && now - (JSON.parse(readFileSync(f, 'utf8')).at || 0) < WEEK) return {fresh: false};
  const all = JSON.parse((await get(YC_URL)).body) as {name?: string; former_names?: string[]; website?: string}[];
  const sites: Record<string, string> = {};
  for (const c of all) if (c.website && /^https?:\/\//.test(c.website))
    for (const n of [c.name, ...(c.former_names || [])]) { const k = n && siteName(n), l = n && `~${looseName(n)}`; if (k && !sites[k]) sites[k] = c.website; if (l && !sites[l]) sites[l] = c.website; }
  mkdirSync(dirname(f), {recursive: true}); writeFileSync(f, JSON.stringify({at: now, sites})); yc = sites;
  return {fresh: true, companies: Object.keys(sites).filter(k => !k.startsWith('~')).length};
}
export function ycSite(company: string, dir?: string): string | null {
  if (!yc && TESTING && !dir) return null;
  if (!yc) { try { yc = JSON.parse(readFileSync(ycFile(dir ?? DATA), 'utf8')).sites; } catch { yc = {}; } }
  return yc![siteName(company)] || yc![`~${looseName(company)}`] || null;
}
export const resetYc = () => { yc = null; };
// The sites its company brief read (company_briefs.sources_json, kind "site").
function briefSites(store: Store, company: string) {
  const b = store.db.prepare('SELECT sources_json s FROM company_briefs WHERE company_key=?').get(companyKey(company)) as {s: string} | undefined;
  try { return b ? (JSON.parse(b.s) as any[]).filter(x => x.kind === 'site' && x.url).map(x => String(x.url)) : []; } catch { return []; }
}
// Wikidata's official website (P856) for a company name, cached per company for 90 days in data/company-sites.json
// (a miss too). Wikidata refuses quick bursts (429 after about ten), so calls are 5 s apart and a refusal pauses
// it for an hour.
const WIKI = 'https://www.wikidata.org/w/api.php', UA = {'user-agent': 'JobSearchStudio/1.0 (personal job search, run locally)'};
let wikiAt = 0, wikiBlocked = 0;
const sitesFile = (dir = DATA) => join(dir, 'company-sites.v2.json');
const readSites = (dir = DATA): Record<string, {site: string | null; at: number}> => { try { return JSON.parse(readFileSync(sitesFile(dir), 'utf8')); } catch { return {}; } };
export async function wikiSite(company: string, get?: Get, now = Date.now(), dir?: string, gapMs = 5000) {
  if (TESTING && !dir) return null;
  get ??= u => safeFetch(u, undefined, undefined, UA); dir ??= DATA;
  const key = siteName(company), cache = readSites(dir), hit = cache[key];
  if (!key) return null;
  if (hit && now - hit.at < 90 * 86400000) return hit.site;
  if (now - wikiBlocked < 3600000) return null;
  const wait = async () => { const w = wikiAt + gapMs - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w)); wikiAt = Date.now(); };
  try {
    await wait(); const s = JSON.parse((await get(`${WIKI}?action=wbsearchentities&search=${encodeURIComponent(company)}&language=en&type=item&limit=5&format=json`)).body);
    // The search's first item must be the company by name ("CSL" may be a word): its label or an alias, as a company key.
    // The first of the top 5 that is the company: its name (or the name and a legal ending, "MITRE" → "MITRE
    // Corporation"), and Wikidata describes it as an organization ("Mitre", a family name, is passed over).
    const ORG = /\b(company|corporation|organi[sz]ation|business|firm|manufacturer|enterprise|bank|retailer|conglomerate|contractor|laborator\w*|employer|non-?profit|agency|institute|startup|provider|developer|maker|services?)\b/i;
    const LEGAL = /^(corp(oration)?|inc|incorporated|company|co|group|holdings|llc|ltd|plc|technologies|technology|international)$/;
    const isIt = (it: any) => { const names = [it?.label, ...(it?.aliases || []), it?.match?.text].filter(Boolean).map((n: string) => siteName(n));
      return ORG.test(String(it?.description || '')) && (names.includes(key) || names.some(n => n.startsWith(key + ' ') && LEGAL.test(n.slice(key.length + 1)))); };
    const item = (s.search || []).find(isIt), same = !!item;
    let site: string | null = null;
    if (item?.id && same) {
      await wait(); const c = JSON.parse((await get(`${WIKI}?action=wbgetclaims&entity=${item.id}&property=P856&format=json`)).body);
      const v = c.claims?.P856?.[0]?.mainsnak?.datavalue?.value; site = typeof v === 'string' && /^https?:\/\//.test(v) ? v : null;
    }
    cache[key] = {site, at: now}; mkdirSync(dirname(sitesFile(dir)), {recursive: true}); writeFileSync(sitesFile(dir), JSON.stringify(cache));
    return site;
  } catch (e) { if (/429/.test((e as Error).message)) wikiBlocked = Date.now(); return null; }
}
export const resetWiki = () => { wikiAt = 0; wikiBlocked = 0; };
// Every candidate website for a company, most certain first, one per host.
export async function companySites(store: Store, company: string, links: string[] = [], wiki: (c: string) => Promise<string | null> = c => wikiSite(c)) {
  const own = links.filter(l => { const h = hostOf(l); return /^https?:\/\//.test(l) && h && !NOT_SITE.test(h) && !AGGREGATOR.test(h); });
  const all = [...own, ycSite(company), ...briefSites(store, company)].filter(Boolean) as string[];
  if (!all.length) { const w = await wiki(company); if (w) all.push(w); }
  return [...new Map(all.map(u => [hostOf(u), u])).values()].slice(0, 3);
}
// Where a site's careers live: the site, then its careers. and jobs. hosts (large employers: careers.boozallen.com).
const careerPlaces = (site: string) => { const h = hostOf(site).replace(/^(careers|jobs)\./, ''); return [site, `https://careers.${h}`, `https://jobs.${h}`]; };

// ---- 2. The board behind the site, and its postings ----
// Every place a posting lists: Ashby and Lever name a main one and keep the rest apart (an ad's city is often
// one of the rest). "Remote" only when the posting says remote itself; Ashby's isRemote is also true for hybrid.
type AshbyJob = {location?: string; secondaryLocations?: {location?: string}[]; workplaceType?: string};
type LeverJob = {categories?: {location?: string; allLocations?: string[]}; workplaceType?: string};
const places = (all: (string | undefined)[], type?: string) => [...new Set([...all, /^remote$/i.test(type || '') ? 'Remote' : ''].filter(Boolean))].join('; ');
export const ashbyPlaces = (x: AshbyJob) => places([x.location, ...(x.secondaryLocations || []).map(l => l?.location)], x.workplaceType);
export const leverPlaces = (x: LeverJob) => places([x.categories?.location, ...(x.categories?.allLocations || [])], x.workplaceType);
const LISTS: Partial<Record<Found['ats'], (b: string) => string>> = {
  greenhouse: b => `https://boards-api.greenhouse.io/v1/boards/${b}/jobs`,
  ashby: b => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(b)}`,
  lever: b => `https://api.lever.co/v0/postings/${encodeURIComponent(b)}?mode=json`,
  smartrecruiters: b => `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(b)}/postings?limit=100`,
  workable: b => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(b)}`,
  recruitee: b => `https://${b}.recruitee.com/api/offers/`,
};
export async function boardPostings(get: Get, f: Found): Promise<Posting[]> {
  const list = LISTS[f.ats]; if (!list) return [];
  let d: any = null; try { d = JSON.parse((await get(list(f.board))).body); } catch { return []; }
  switch (f.ats) {
    case 'greenhouse': return (d?.jobs || []).map((x: any) => ({title: String(x.title || ''), location: String(x.location?.name || ''), url: x.id ? `https://job-boards.greenhouse.io/${f.board}/jobs/${x.id}` : ''}));
    case 'ashby': return (d?.jobs || []).filter((x: any) => x.isListed !== false).map((x: any) => ({title: String(x.title || ''), location: ashbyPlaces(x), url: String(x.jobUrl || '')}));
    case 'lever': return (Array.isArray(d) ? d : []).map((x: any) => ({title: String(x.text || ''), location: leverPlaces(x), url: String(x.hostedUrl || '')}));
    case 'smartrecruiters': return (d?.content || []).map((x: any) => ({title: String(x.name || ''), location: [x.location?.city, x.location?.region].filter(Boolean).join(', ') + (x.location?.remote ? '; Remote' : ''),
      url: `https://jobs.smartrecruiters.com/${encodeURIComponent(String(x.company?.identifier || f.board))}/${encodeURIComponent(String(x.id || ''))}`}));
    case 'workable': return (d?.jobs || []).map((x: any) => ({title: String(x.title || ''), location: [x.city, x.state, x.country].filter(Boolean).join(', '), url: String(x.url || x.shortlink || '')}));
    case 'recruitee': return (d?.offers || []).map((x: any) => ({title: String(x.title || ''), location: String(x.location || ''), url: String(x.careers_url || '')}));
    default: return [];
  }
}
export type SiteHit = Posting & {how: string};
// The board a company's own site uses, to follow it (roundup posts): the fetched pages first, then the page as a
// browser draws it. Only boards Studio reads as a whole list (not Workday, which is followed only for visa sponsors).
export async function siteBoard(get: Get, sites: string[], b: Browse | null = TESTING ? null : browse): Promise<Found | null> {
  for (const site of sites) {
    for (const place of careerPlaces(site)) { const f = await findBoard(async u => { const r = await get(u); return {body: r.body, url: r.url || u}; }, place).catch(() => null); if (f && LISTS[f.ats]) return f; }
    if (b) for (const place of [...new Set([...careerPlaces(site), new URL('/careers', site).href])]) {
      const pg = await b.page(place).catch(() => null); const f = pg && boardOnPage(pg.html, pg.url);
      if (f && LISTS[f.ats]) return {...f, careersUrl: pg!.url};
    }
  }
  return null;
}
// Careers pages drawn by scripts (P5). Surveyed on the large employers of unresolved LinkedIn ads: Phenom
// (GSK, Bechtel, Chewy, CVS, Mastercard, MITRE: careers.<site>/us/en), SuccessFactors' career site (ExxonMobil), and
// Workday links a page adds after loading (GDIT, Accenture). In the browser page (careers-browser.ts inPage):
//   - the rendered page is read for a board link, as a fetched one is;
//   - Phenom: its own search page (…/search-results?keywords=), whose results the page holds in phApp.ddo;
//   - SuccessFactors: its own search page (/search/?q=), whose rows are links with class jobTitle-link.
// Eightfold (CACI) and Radancy (BlackRock) aren't read yet.
export type Browse = {
  page: (url: string) => Promise<{url: string; html: string; phenom: boolean}>;
  phenom: (url: string) => Promise<Posting[]>;
  sf: (url: string) => Promise<Posting[]>;
};
const SF = /rmkcdn\.successfactors|jobs2web\.com|successfactors\.(com|eu)\/career/i;
const PHENOM_JOBS = `(() => {
  const jobs = (window.phApp && window.phApp.ddo && window.phApp.ddo.eagerLoadRefineSearch && window.phApp.ddo.eagerLoadRefineSearch.data && window.phApp.ddo.eagerLoadRefineSearch.data.jobs) || [];
  const links = [...document.querySelectorAll('a[href*="/job/"]')].map(a => a.href);
  return jobs.map(j => ({title: String(j.title || ''), location: String(j.location || j.cityStateCountry || ''),
    url: (typeof j.jobUrl === 'string' && /^https?:/.test(j.jobUrl) ? j.jobUrl : links.find(h => h.includes('/job/' + j.jobId + '/')))
      || location.origin + location.pathname.replace(/\\/search-results.*$/, '') + '/job/' + j.jobId}));
})()`;
const SF_JOBS = `[...document.querySelectorAll('a.jobTitle-link')].map(a => ({title: (a.textContent || '').trim(),
  location: ((a.closest('tr, li, .data-row') || document).querySelector('.jobLocation') || {textContent: ''}).textContent.trim(), url: a.href}))`;
export const browse: Browse = {
  page: url => inPage(url, async p => ({url: p.url(), html: await p.content(), phenom: await p.evaluate(() => !!(window as any).phApp?.ddo)})),
  // Sent as text: the TypeScript loader renames helpers inside functions (__name), which don't exist in the page.
  phenom: url => inPage(url, p => p.evaluate(PHENOM_JOBS) as Promise<Posting[]>),
  sf: url => inPage(url, p => p.evaluate(SF_JOBS) as Promise<Posting[]>),
};
// The rendered page of each place: a board link it shows, else Phenom's or SuccessFactors' own search for the role.
async function rendered(b: Browse, site: string, title: string): Promise<{found?: Found; list?: Posting[]; how?: string; error?: string}> {
  // The places a fetch tried, and the site's /careers page (findBoard reads that one itself when fetching).
  for (const place of [...new Set([...careerPlaces(site), new URL('/careers', site).href])]) {
    const pg = await b.page(place).catch(() => null); if (!pg) continue;
    const board = boardOnPage(pg.html, pg.url); if (board) return {found: {...board, careersUrl: pg.url}};
    const u = new URL(pg.url), prefix = /^\/[a-z]{2}\/[a-z]{2}(?=\/|$)/.exec(u.pathname)?.[0] || '';
    try {
      if (pg.phenom) return {list: await b.phenom(`${u.origin}${prefix}/search-results?keywords=${encodeURIComponent(title)}`), how: `Phenom career site (${u.host})`};
      if (SF.test(pg.html)) return {list: await b.sf(`${u.origin}/search/?q=${encodeURIComponent(title)}`), how: `SuccessFactors career site (${u.host})`};
    } catch (e) { return {error: `${u.host}: the career site's search didn't answer (${(e as Error).message.slice(0, 80)})`}; }
  }
  return {};
}
// The role on the board the company's own site uses. found: what each site showed, for the record (a Workday site
// found but not searched, say).
export async function careersSearch(get: Get, sites: string[], job: {title: string; location?: string}, choose: Choose, b: Browse | null = TESTING ? null : browse) {
  const seen: string[] = [];
  for (const site of sites) {
    let f: Found | null = null;
    for (const place of careerPlaces(site)) { f = await findBoard(async u => { const r = await get(u); return {body: r.body, url: r.url || u}; }, place).catch(() => null); if (f) break; }
    // Nothing in the fetched pages: the page as a browser draws it (P5).
    if (!f && b) {
      const r = await rendered(b, site, job.title);
      if (r.error) { seen.push(r.error); continue; }
      if (r.list) { const p = choose(job, r.list); if (p) return {hit: {...p, how: `their ${r.how}`} as SiteHit, seen}; seen.push(`${hostOf(site)}: ${r.how}, no posting with this role`); continue; }
      f = r.found || null;
    }
    if (!f) { seen.push(`${hostOf(site)}: no job board found`); continue; }
    const name = f.ats[0].toUpperCase() + f.ats.slice(1);
    if (!LISTS[f.ats]) { seen.push(`${hostOf(site)}: ${name} site ${f.board} (not searched)`); continue; }
    const list = await boardPostings(get, f);
    const p = choose(job, list);
    if (p) return {hit: {...p, how: `their site's ${name} board (${hostOf(site)})`} as SiteHit, seen};
    seen.push(`${hostOf(site)}: ${name} board ${f.board}, no posting with this role`);
  }
  return {hit: null, seen};
}
