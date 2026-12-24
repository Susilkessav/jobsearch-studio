// The resolver (docs/archive/AUTO-APPLY-AGENTS.md phase 3): a job that came from a job board's ad (LinkedIn, Indeed,
// Google Jobs …) gets the employer's own posting of the same role, so Auto-apply and Fill open a real application
// form instead of a page with none. Studio never reads LinkedIn for this: it searches the employer's side only.
//   1. Jobs Studio already has from that employer (a followed board, a list, an import): the same title.
//   2. Else the employer's public board APIs, by the obvious board names for its name: Greenhouse (which says whose a
//      board is), SmartRecruiters (each posting names its company), then Ashby and Lever (full-name boards only, since
//      they don't say whose they are; the exact title on top makes a wrong employer very unlikely).
// The same title means the same words (job-board extras like "(Remote)" and requisition numbers aside). The posting
// must be where the ad is (placeFits), even when it is the only one with the title. Several left must narrow to one by
// place, else nothing is chosen. Two openings can still match on all three, so a find never becomes the ad's own link
// (R22): it is kept as a possible posting (employer_candidate) and imported as its own job, or Studio's own
// copy is used. The ad stays yours to apply to and can't run; the owner chooses one of the two, and once one is
// applied to the other can't be. Each job is searched at most once every 14 days; one you applied to that waits in
// Apply yourself is searched at once, then daily (searchPicks).
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {AGGREGATOR} from './apify.ts';
import {companyKey} from './briefs.ts';
import {norm} from './answers.ts';
import {safeFetch} from './fetch.ts';
import {inIndia, inUs, onlyAbroad, relevantJob} from './store.ts';
import {ashbyPlaces, boardPostings, careersSearch, companySites, leverPlaces, siteName, wikiSite} from './careers.ts';
import {registrable} from './accounts.ts';
import {boardOf} from './boards.ts';
import {ATS_HOST, comparePosting, postingPage, workdaySays} from './posting-match.ts';
import {compareOwn, jobsOfPosting, ownPostings, type Refusal} from './target.ts';
import {inboxSections, savedLink} from './stage.ts';

type Get = (url: string) => Promise<{body: string}>;
export type Posting = {title: string; location: string; url: string};
const DAY = 86400000, AGAIN = 14 * DAY;
const hostOf = (u?: string | null) => { try { return new URL(u || '').hostname; } catch { return ''; } };
export const isAd = (url?: string | null) => AGGREGATOR.test(hostOf(url));

// Employers' application systems: a page on one of these, reached from a job's posting, is that job's application.
export {ATS_HOST};
// applyUrl lives in stage.ts (which can't import this file without an import cycle); here for its old callers.
export {applyUrl} from './stage.ts';

// The application form's own page for a posting link, so a run opens the form, not the description (one employer's
// Lever posting and Kira's Ashby posting stopped on "no form"): Lever's …/apply and Ashby's …/application.
export function formUrl(url: string | null) {
  if (!url) return url;
  try { const u = new URL(url), parts = u.pathname.split('/').filter(Boolean);
    if (u.hostname === 'jobs.lever.co' && parts.length === 2) { u.pathname = `/${parts.join('/')}/apply`; return u.href; }
    if (u.hostname === 'jobs.ashbyhq.com' && parts.length === 2) { u.pathname = `/${parts.join('/')}/application`; return u.href; }
  } catch {}
  return url;
}
const EXTRA = new Set(['remote', 'hybrid', 'onsite', 'on', 'site', 'us', 'usa', 'united', 'states', 'f', 'm', 'x', 'd', 'all', 'genders']);
export const words = (title: string) => new Set(norm(title).split(' ').filter(w => w.length >= 2 && !EXTRA.has(w) && !/^r?\d{4,}$/.test(w)));
export function sameRole(a: string, b: string) { const x = words(a), y = words(b); return x.size >= 2 && x.size === y.size && [...x].every(w => y.has(w)); }
// ---- Where an ad and a posting are ----
// Databricks' New York ad got its Mountain View posting, the only one with that title that day: place was only compared
// when several had the title. Two places are the same when a city matches and what is said around it (state, country)
// doesn't conflict. A posting open to the whole US, or with no place to compare, still fits. When unsure, no: the ad
// stays in Apply yourself instead of an application going to another city. Not for hiring posts (loosePick, posts.ts):
// their place is loose, and their match is imported as its own job, with its own place.
export const STATES = new Map(('AL alabama,AK alaska,AZ arizona,AR arkansas,CA california,CO colorado,CT connecticut,DE delaware,FL florida,GA georgia,HI hawaii,ID idaho,'
  + 'IL illinois,IN indiana,IA iowa,KS kansas,KY kentucky,LA louisiana,ME maine,MD maryland,MA massachusetts,MI michigan,MN minnesota,MS mississippi,MO missouri,'
  + 'MT montana,NE nebraska,NV nevada,NH new hampshire,NJ new jersey,NM new mexico,NY new york,NC north carolina,ND north dakota,OH ohio,OK oklahoma,OR oregon,'
  + 'PA pennsylvania,RI rhode island,SC south carolina,SD south dakota,TN tennessee,TX texas,UT utah,VT vermont,VA virginia,WA washington,WV west virginia,'
  + 'WI wisconsin,WY wyoming,DC district of columbia').split(',').map(s => [s.slice(3), s.slice(0, 2).toLowerCase()] as const));
const CODES = new Set(STATES.values());
const ALIAS: Record<string, string> = {'new york city': 'new york', nyc: 'new york', sf: 'san francisco'};
// Areas whose cities don't share their name. ponytail: the five LinkedIn ads use most (86 of 92); any other is its own
// name ("Greater Pittsburgh Region" is Pittsburgh), so a suburb under it isn't matched. Add one here if that costs you.
const AREAS: [RegExp, string, string][] = [
  [/\bbay area\b/, 'ca', 'san francisco,south san francisco,oakland,berkeley,emeryville,alameda,palo alto,menlo park,mountain view,sunnyvale,santa clara,san jose,cupertino,san mateo,redwood city,foster city,burlingame,san bruno,san carlos,fremont,milpitas,los gatos,pleasanton,san ramon,richmond'],
  [/\bnew york\b.*\bmetro/, 'ny,nj,ct', 'new york,brooklyn,queens,long island city,jersey city,hoboken,newark,white plains,stamford'],
  [/\bwashington\b.*\barea\b/, 'dc,md,va', 'washington,baltimore,arlington,alexandria,mclean,tysons,reston,herndon,fairfax,chantilly,bethesda,rockville,silver spring,columbia'],
  [/\bdallas\b.*\b(metroplex|area)\b/, 'tx', 'dallas,fort worth,arlington,plano,irving,frisco,richardson,addison,southlake,westlake'],
  [/\bkansas city\b.*\b(metro|area)/, 'ks,mo', 'kansas city,overland park,lenexa,olathe,leawood,north kansas city'],
];
const NOISE = /\b(fully|remote|hybrid|on ?site|in ?office|offices?|headquarters|hq|flexible|anywhere|distributed|nationwide|multiple|various|locations?|\d+|united states( of america)?|usa|us|u s( a)?|greater|metropolitan|metroplex|metro|area|region)\b/g;
const OPEN = /\b(remote|anywhere|distributed|nationwide|united states|usa|us|u s)\b/;
type Place = {city: string | null; around: Set<string>}; // around: states as codes, and any other place named beside it
// One location as its places, and whether any part of it is open to everyone ("Remote", "United States").
function placesOf(location = '') {
  const out: Place[] = []; let open = false;
  // Lowercase "or"/"and" only: "Portland, OR" is Oregon.
  for (const piece of location.split(/\s*(?:[;|•/&\n]|\bor\b|\band\b)\s*/).filter(Boolean)) {
    const said = norm(piece).replace(/\bd c\b/g, 'dc'), area = AREAS.find(([re]) => re.test(said));
    if (area) { for (const city of area[2].split(',')) out.push({city, around: new Set(area[1].split(','))}); continue; }
    const segs = piece.replace(/^US-([A-Z]{2})-/, '$1, ').split(/[,()]|\s[-–—]\s/).map(s => norm(s).replace(/\bd c\b/g, 'dc').replace(NOISE, ' ').replace(/\s+/g, ' ').trim().replace(/^saint /, 'st '))
      .flatMap(s => { const m = /^(.+) ([a-z]{2})$/.exec(s); return m && CODES.has(m[2]) ? [m[1], m[2]] : [s]; }).filter(Boolean).map(s => ALIAS[s] || s);
    if (!segs.length) { open ||= OPEN.test(said); continue; }
    const code = (s: string) => STATES.get(s) || s, isState = (s: string) => CODES.has(code(s));
    if (segs.length === 1 && isState(segs[0]) && !['new york', 'washington'].includes(segs[0])) { out.push({city: null, around: new Set([code(segs[0])])}); continue; }
    // Each name can be the city, except a state standing as one ("Albany, New York"); after a code it is ("NY, New York").
    segs.forEach((s, i) => { if (!CODES.has(s) && (i === 0 || !STATES.has(s) || CODES.has(segs[i - 1]))) out.push({city: s, around: new Set(segs.filter((_, k) => k !== i).map(code))}); });
  }
  return {places: out, open};
}
const overlap = (a: Set<string>, b: Set<string>) => [...a].some(x => b.has(x));
export function placeFits(ad: string | undefined, posting: string | undefined) {
  if (inIndia({location: ad}) !== inIndia({location: posting}) && (inIndia({location: ad}) ? inUs({location: posting}) || placesOf(posting).open : inUs({location: ad}))) return false;
  const a = placesOf(ad), p = placesOf(posting);
  // Remote from a place abroad ("London; Remote") is remote there, not here.
  if (!inIndia({location: ad}) && onlyAbroad((posting || '').split(/\s*;\s*/).filter(x => !/^remote$/i.test(x)).join('; '))) return false;
  if (!a.places.length) return true; // an ad for the US or remote names no city to compare
  if (!p.places.length || p.open) return true;
  return a.places.some(x => p.places.some(y => x.city && y.city ? x.city === y.city && (!x.around.size || !y.around.size || overlap(x.around, y.around)) : overlap(x.around, y.around)));
}
// The one posting with this title where the ad is; several narrow by a place word they share with the job's location.
export function pick(job: {title: string; location?: string}, postings: Posting[]): Posting | null {
  const same = postings.filter(p => p.url && sameRole(job.title, p.title) && placeFits(job.location, p.location));
  const uniq = [...new Map(same.map(p => [p.url, p])).values()];
  if (uniq.length <= 1) return uniq[0] || null;
  const place = new Set(norm(job.location || '').split(' ').filter(w => w.length >= 3 && !EXTRA.has(w)));
  const near = uniq.filter(p => norm(p.location).split(' ').some(w => place.has(w)));
  return near.length === 1 ? near[0] : null;
}

// ---- One clear match, for your pressed Fill on an ad's job only (§4.5) ----
// Is the address the employer's? Its whole name (legal endings aside) must be the site's own name or, on an application
// system employers share, the board's or tenant's. Until its first word anywhere in the address was enough, and
// Lowe's "Software Engineer - LCE" got Lowe's "Senior Software Engineer - OMS". Never proof of which job it is.
// Is this name (a site's, a board's or a tenant's) the employer's whole name, legal endings aside?
export function isEmployer(company: string, name: string) {
  const flat = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, ''), said = flat(name);
  const names = [flat(company), flat(siteName(company))].filter(n => n.length >= 3);
  return names.includes(said) || names.includes(said.replace(/^(careers|jobs|lifeat)|(careers|jobs)$/g, ''));
}
export function namesEmployer(company: string, page: string) {
  let u: URL; try { u = new URL(page); } catch { return false; }
  const host = u.hostname.replace(/^www\./, '');
  let board = ''; try { board = decodeURIComponent(u.pathname.split('/')[1] || ''); } catch {}
  const said = ATS_HOST.test(host) ? [...host.split('.').slice(0, -2), board, u.searchParams.get('for') || ''] : [registrable(host).split('.')[0]];
  return said.some(s => isEmployer(company, s));
}
export const employerPage = (job: {url?: string | null; company?: string}, page: string) =>
  isAd(job.url) && /^https:/.test(page) && !isAd(page) && namesEmployer(String(job.company || ''), page);
// Does a page's title name exactly this role, with only the employer's name or "Careers" after it? "Senior Software
// Engineer - LCE" has every word of "Software Engineer - LCE" and is another job.
function titled(job: {title: string; company: string}, title: string) {
  const company = [norm(job.company), siteName(job.company)];
  const tail = (s: string) => company.includes(norm(s).replace(/ (careers|jobs)$/, '')) || /^(careers|jobs)$/i.test(s.trim());
  return title.replace(/^\s*job application for\s+/i, '').split(/\s*[|·]\s*/).some(part => {
    const m = /^(.*\S)\s+(?:[-–—@]|at)\s+(\S.*)$/.exec(part);
    return sameRole(job.title, part) || (!!m && tail(m[2]) && sameRole(job.title, m[1]));
  });
}
// null: this page is the one posting of this employer that fits the ad's role and place, with nothing in conflict. Where
// the address names a posting on a board with a public list (Greenhouse, Ashby, Lever, SmartRecruiters …), the list
// says its title and place and whether another one fits too. Never Workday (Studio doesn't search it). Any other page
// must say the role in its title (a Workday page says it in its address), and no other job you have at that employer
// may fit it. saved: a page saved for this job, where only a conflict matters, not whose address it is.
export async function clearMatch(store: Store, job: Job, page: string, title: string, get: Get, saved = false): Promise<Refusal | null> {
  const unsure = {code: 'identity_unknown' as const, why: `Studio can't be sure this page is "${job.title}" at ${job.company}. Import this page as its own job, or open that job's own posting.`};
  if (!postingPage(page) || !(saved || employerPage(job, page))) return unsure;
  const conflict = (t: string, place = '') => ({code: 'identity_conflict' as const, why: `This page is "${t}"${place ? ` (${place})` : ''}, not "${job.title}"${job.location ? ` (${job.location})` : ''}.`});
  const board = boardOf(page);
  if (board && board.ats !== 'workday') {
    const list = await boardPostings(get, {...board, careersUrl: page}), here = list.find(p => p.url && comparePosting(p.url, page) === 'same');
    if (!here) return unsure;
    if (!sameRole(job.title, here.title) || !placeFits(job.location, here.location)) return conflict(here.title, here.location);
    return list.filter(p => sameRole(job.title, p.title) && placeFits(job.location, p.location)).length === 1 ? null : unsure;
  }
  const wd = workdaySays(page);
  if (wd && !sameRole(job.title, wd.title)) return conflict(wd.title, wd.place);
  // Its place has no commas to read it by ("Iowa Des Moines 1100 Locust Street"), so the ad's city must be in it.
  const city = norm((job.location || '').split(',')[0]);
  if (wd?.place && placesOf(job.location).places.length && !` ${wd.place} `.includes(` ${city} `)) return unsure;
  return (wd || titled(job, title)) && !fitsToo(store, job).length ? null : unsure;
}
type Job = {id: string; url?: string | null; title: string; company: string; location?: string};
// Other jobs you have that the same page could be.
const fitsToo = (store: Store, job: Job) => { const key = companyKey(job.company);
  return store.jobs().filter(o => o.id !== job.id && companyKey(o.company) === key && sameRole(job.title, o.title)); };
// The one ad's job an open page names by employer and role, so the panel can show it (no job chosen, nothing filled).
export function shownAd(ads: Job[], page: string, title: string): Job | null {
  const named = postingPage(page) ? ads.filter(j => employerPage(j, page) && titled(j, title)) : [];
  return named.length === 1 ? named[0] : null;
}

// Board names to try: the whole name first ("Otter.ai" → otterai), then without the legal ending (otter). Each board must
// have the role; a board that answers but doesn't is passed over ("otter" is another company's board).
const slugs = (company: string, first = false) => {
  const all = norm(company).split(' ').filter(Boolean), w = companyKey(company).split(' ').filter(Boolean);
  return [...new Set([all.join(''), all.join('-'), w.join(''), w.join('-'), ...(first ? [w[0]] : [])])].filter(s => s && /^[a-z0-9-]{2,60}$/.test(s));
};
const json = async (get: Get, url: string) => { try { return JSON.parse((await get(url)).body); } catch { return null; } };

// Amazon's own public search (17 of the 142 open ads with no employer link were Amazon's). It lists the same
// title in dozens of cities, and one result isn't proof (an Arlington, VA ad's only match was Seattle's job), so only
// postings in the ad's own city and state are offered. Only for ads Amazon posted under its own name.
// ponytail: US cities, and each posting's main location; its other locations if too few match.
async function amazon(get: Get, job: {title: string; location?: string}, choose: Choose) {
  const [city, region = ''] = (job.location || '').split(',').map(x => x.trim());
  if (!city) return null;
  const d = await json(get, `https://www.amazon.jobs/en/search.json?base_query=${encodeURIComponent(job.title)}&result_limit=100`);
  const here = (d?.jobs || []).filter((x: any) => { const [country, state, town] = String(x.location || '').split(',').map(s => s.trim());
    return country === 'US' && !!town && norm(town) === norm(city) && (!/^[A-Z]{2}$/.test(region) || region === state) && /^\/en\/jobs\/\d+\//.test(String(x.job_path)); });
  return choose(job, here.map((x: any) => ({title: String(x.title || ''), location: String(x.location), url: `https://www.amazon.jobs${x.job_path}`})));
}

// The employer's public boards, most trustworthy first; stops at the first board that has the role.
// choose: how a board's postings are matched to the role (an ad's exact title by default; a hiring post's looser words).
type Choose = (job: {title: string; location?: string}, postings: Posting[]) => Posting | null;
export async function boards(get: Get, job: {title: string; company: string; location?: string}, choose: Choose = pick) {
  const key = companyKey(job.company);
  if (/^amazon( |$)/.test(key)) { const p = await amazon(get, job, choose); return p && {...p, how: "Amazon's own job search"}; }
  // Greenhouse says whose a board is: the legal name may be longer than the board's, never shorter (as guessGreenhouse).
  // Its own posting link is used, not the company page it may point to, so the form is read as Greenhouse (Tested).
  for (const s of slugs(job.company, true)) {
    const b = await json(get, `https://boards-api.greenhouse.io/v1/boards/${s}`), bk = companyKey(String(b?.name || ''));
    if (!bk || !(key === bk || key.startsWith(bk + ' '))) continue;
    const d = await json(get, `https://boards-api.greenhouse.io/v1/boards/${s}/jobs`);
    const p = choose(job, (d?.jobs || []).map((x: any) => ({title: String(x.title || ''), location: String(x.location?.name || ''), url: x.id ? `https://job-boards.greenhouse.io/${s}/jobs/${x.id}` : ''})));
    if (p) return {...p, how: `Greenhouse board ${s}`};
  }
  for (const s of slugs(job.company)) {
    const d = await json(get, `https://api.smartrecruiters.com/v1/companies/${s}/postings?limit=100&q=${encodeURIComponent(job.title)}`);
    const theirs = (d?.content || []).filter((x: any) => { const k = companyKey(String(x.company?.name || '')); return k && (k === key || key.startsWith(k + ' ')); });
    const p = choose(job, theirs.map((x: any) => ({title: String(x.name || ''), location: [x.location?.city, x.location?.region].filter(Boolean).join(', ') + (x.location?.remote ? '; Remote' : ''),
      url: `https://jobs.smartrecruiters.com/${encodeURIComponent(String(x.company?.identifier || s))}/${encodeURIComponent(String(x.id || ''))}`})));
    if (p) return {...p, how: `SmartRecruiters board ${s}`};
  }
  for (const s of slugs(job.company)) {
    const a = await json(get, `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(s)}`);
    let p = choose(job, (a?.jobs || []).filter((x: any) => x.isListed !== false).map((x: any) => ({title: String(x.title || ''), location: ashbyPlaces(x), url: String(x.jobUrl || '')})));
    if (p) return {...p, how: `Ashby board ${s}`};
    const l = await json(get, `https://api.lever.co/v0/postings/${encodeURIComponent(s)}?mode=json`);
    p = choose(job, (Array.isArray(l) ? l : []).map((x: any) => ({title: String(x.text || ''), location: leverPlaces(x), url: String(x.hostedUrl || '')})));
    if (p) return {...p, how: `Lever board ${s}`};
  }
  return null;
}

// One job: search, record what was found (or that nothing was), and import what was found as its own job, with its own
// text, fit check, resume and approvals. Nothing approved or picked for the ad is used for it.
export async function resolveJob(store: Store, jobId: string, get: Get) {
  const j = store.job(jobId); if (!j || !isAd(j.url)) return {found: null as string | null, how: 'not a job-board ad'};
  const key = companyKey(j.company);
  const known = store.jobs().filter(o => o.id !== jobId && key && companyKey(o.company) === key && o.url && !isAd(o.url)).map(o => ({title: o.title, location: o.location, url: o.url!}));
  // Then the employer's boards by its name, then the board its own website uses (careers.ts: YC's list, its brief).
  const mine = pick(j, known);
  let hit: {title: string; location: string; url: string; how: string} | null = mine ? {...mine, how: 'a posting Studio already has'} : await boards(get, j), seen: string[] = [];
  if (!hit) { const c = await careersSearch(get, await companySites(store, j.company, [], c => wikiSite(c, get)), j, pick).catch(() => ({hit: null, seen: [] as string[]})); hit = c.hit; seen = c.seen; }
  if (hit && !postingPage(hit.url)) hit = null; // a list of jobs or a sign-in page
  store.event(jobId, 'employer_search', {found: hit?.url || null, how: hit?.how || null, ...(seen.length ? {sites: seen} : {})});
  if (!hit) return {found: null, how: 'no posting with this title on the employer boards Studio can read'};
  store.event(jobId, 'employer_candidate', {url: hit.url, how: hit.how, title: hit.title, location: hit.location});
  // Its own task kind of sender ('resolver'), so it never brings back a job you dismissed, as a link you paste does.
  // Never Workday: the boards searched here have none, and this keeps it that way.
  if (!jobsOfPosting(store, hit.url).length && !/\.myworkday(jobs|site)\.com$/i.test(hostOf(hit.url))) store.enqueue('import', 'resolver', hit.url, {url: hit.url, company: j.company});
  store.db.prepare("UPDATE auto_apply SET reason=?, updated_at=? WHERE job_id=? AND state='left_for_you' AND reason LIKE 'Apply yourself%'")
    .run("Apply yourself: this is a job board's ad. What may be the employer's own posting of it is now its own job: choose one of the two.", Date.now(), jobId);
  return {found: hit.url, how: hit.how};
}

// Jobs that may be one opening: an ad, and the employer's posting found for it that is its own job. Both ways. Not one
// whose title is another role (an old link to "Senior Software Engineer - OMS" for an LCE ad says nothing about LCE).
export function sameOpenings(store: Store): Map<string, string[]> {
  const rows = store.db.prepare("SELECT DISTINCT job_id id, json_extract(details_json,'$.url') url FROM job_events WHERE kind IN ('employer_candidate','employer_link')").all() as {id: string; url: string | null}[];
  const out = new Map<string, string[]>(); if (!rows.length) return out;
  const owners = ownPostings(store), add = (a: string, b: string) => { if (!out.get(a)?.includes(b)) out.set(a, [...(out.get(a) || []), b]); };
  for (const r of rows) {
    const job = r.url && postingPage(r.url) ? store.job(r.id) : null;
    if (job) for (const o of owners(r.url!)) if (o.id !== job.id && sameRole(o.title, job.title)) { add(job.id, o.id); add(o.id, job.id); }
  }
  return out;
}

// Hourly in the app: ad jobs with no employer posting yet, ones you're applying to first, then the fit check's picks.
export function toResolve(store: Store, now = Date.now()) {
  const db = store.db, recent = (id: string) => db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND (kind IN ('employer_link','employer_candidate') OR (kind='employer_search' AND created_at>?))").get(id, now - AGAIN);
  const rank = (id: string) => db.prepare("SELECT 1 FROM auto_apply WHERE job_id=? AND state<>'removed'").get(id) ? 0
    : db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='triage' AND json_extract(details_json,'$.verdict') LIKE 'APPLY%'").get(id) ? 1 : 2;
  return store.jobs().filter(j => isAd(j.url) && relevantJob(j) && !recent(j.id)).map(j => ({id: j.id, r: rank(j.id), t: j.firstSeenAt})).sort((a, b) => a.r - b.r || b.t - a.t).map(x => x.id);
}
// Jobs you applied to that wait in Apply yourself for their employer's posting: searched at once, then once a day (Nov
// 30). Whatever its title: your Apply is the choice. The hourly search takes only titles that fit your roles, so it would
// never have looked for LangChain's "Deployed Engineer"; Neuralink's it just hadn't reached. Daily, because a search
// made while the Mac is offline finds nothing. One that fails outright, recording nothing, waits an hour.
const tried = new Map<string, number>();
export function picksToSearch(store: Store, now = Date.now()) {
  return (store.db.prepare(`SELECT a.job_id id FROM auto_apply a WHERE a.state='left_for_you' AND a.reason LIKE 'Apply yourself%' AND NOT EXISTS (SELECT 1 FROM job_events e
    WHERE e.job_id=a.job_id AND (e.kind IN ('employer_link','employer_candidate') OR (e.kind='employer_search' AND e.created_at>?))) ORDER BY a.updated_at DESC`).all(now - DAY) as {id: string}[])
    .map(r => r.id).filter(id => isAd(store.job(id)?.url) && now - (tried.get(id) ?? 0) > 3600000);
}
export async function searchPicks(store: Store, get: Get) {
  const ids = picksToSearch(store).slice(0, 15); for (const id of ids) tried.set(id, Date.now());
  return resolveSweep(store, get, 15, ids);
}
export async function resolveSweep(store: Store, get: Get, limit = 15, ids = toResolve(store)) {
  let found = 0;
  for (const id of ids.slice(0, limit)) if ((await resolveJob(store, id, get).catch(() => ({found: null}))).found) found++;
  return found;
}

// Every employer link saved for a job that nothing proves is its posting (1.4; Settings → Auto-apply): found by
// name, title and place, or kept by a Fill because the employer's name was in the address. Read only: the links stay
// as history, and no automatic run uses one (autoTarget). opened: whether Studio still shows it and your own Fill
// may use it. use: the job that is that posting itself.
export function unprovenLinks(store: Store) {
  const owners = ownPostings(store), sections = inboxSections(store), seen = new Set<string>();
  const rows = store.db.prepare("SELECT job_id, json_extract(details_json,'$.url') url, json_extract(details_json,'$.title') title, json_extract(details_json,'$.how') how, created_at at FROM job_events WHERE kind='employer_link' ORDER BY rowid DESC").all() as {job_id: string; url: string | null; title: string | null; how: string | null; at: number}[];
  const links = rows.flatMap(r => {
    const j = store.job(r.job_id), key = `${r.job_id} ${r.url}`;
    if (!j || !r.url || seen.has(key) || (!isAd(j.url) && compareOwn(j as any, r.url) === 'same')) return [];
    seen.add(key);
    const use = owners(r.url).find(o => o.id !== j.id), by = r.how?.replace(/^found by the resolver: /, 'found by its name, title and place on ');
    const why = !postingPage(r.url) ? 'A sign-in page, a list of jobs or a front page, not a posting.'
      : use ? 'This posting is its own job in Studio. Use that one.'
      : !isAd(j.url) && compareOwn(j as any, r.url) === 'different' ? "Another posting than this job's own."
      : r.title && !sameRole(j.title, r.title) ? `This is "${r.title}", not this role.`
      : by ? `Not proven: ${by}.` : "Not proven: kept by a Fill because the employer's name was in the address.";
    return [{jobId: j.id, company: j.company, title: j.title, location: j.location || '', link: r.url, at: r.at, why, opened: savedLink(store, j.id) === r.url,
      status: sections.has(j.id) ? 'applied' : j.userState === 'dismissed' ? 'dismissed' : 'open', use: use ? {id: use.id, title: use.title} : null}];
  });
  return links.sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open') || b.at - a.at);
}

export function resolveRoutes(app: FastifyInstance, store: Store, get: Get = u => safeFetch(u)) {
  app.get('/api/v1/employer-links', async () => ({links: unprovenLinks(store)}));
  // The other jobs that may be this one's opening, for the job page. waiting: found, and not imported yet (or it
  // couldn't be): its link, to open and look at.
  app.get('/api/v1/jobs/:id/same-opening', async req => {
    const id = (req.params as any).id, jobs = (sameOpenings(store).get(id) || []).map(o => store.job(o)!).filter(Boolean);
    const waiting = (store.db.prepare("SELECT DISTINCT json_extract(details_json,'$.url') url, json_extract(details_json,'$.title') title FROM job_events WHERE job_id=? AND kind='employer_candidate'").all(id) as {url: string; title: string}[])
      .filter(c => !jobsOfPosting(store, c.url).length);
    return {jobs: jobs.map(o => ({id: o.id, company: o.company, title: o.title, location: o.location || '', ad: isAd(o.url)})), waiting};
  });
  app.post('/api/v1/jobs/:id/employer-posting', async req => resolveJob(store, (req.params as any).id, get));
}
