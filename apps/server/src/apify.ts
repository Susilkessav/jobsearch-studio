// Phase 24, hiring posts collected while you're away (owner's rule, AGENTS.md): Apify actors that search public
// posts on LinkedIn and X by keyword, logged out (never your login or cookies, never profiles or people searches), once
// a day, inside the monthly cap you set ($20). Each run is counted at its largest cost before it starts, so a
// lost answer still counts; a run that would pass the cap doesn't start. Posts go through the same savePosts and
// sorting as the side panel's capture and keep only what Hiring posts keeps. The token lives in Keychain only:
//   security add-generic-password -U -s jobsearch-studio-app.apify -a apify -w
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {keychain} from './accounts.ts';
import {linkedinQuery, linkedinRoundup, ROUNDUP, savePosts, searchesOf, sortPosts, xQuery, xRoundup, type Post} from './posts.ts';
import {background} from './model-queue.ts';

export const APIFY_SERVICE = 'jobsearch-studio-app.apify';
// The actors, fixed here (not a setting) so a cookie-using one can't be swapped in from the dashboard. Prices are the
// listings'; X's actor needs at least 50 results a query and forbids repeating a query at short intervals.
export const ACTORS = {
  linkedin: {actor: 'apimaestro~linkedin-posts-search-scraper-no-cookies', perItem: 0.005, perSearch: 20,
    input: (role: string, n: number) => ({keyword: role === ROUNDUP ? linkedinRoundup : linkedinQuery(role), sort_type: 'date_posted', limit: n, total_posts: n})},
  x: {actor: 'apidojo~tweet-scraper', perItem: 0.0004, perSearch: 50,
    input: (role: string, n: number) => ({searchTerms: [role === ROUNDUP ? xRoundup : xQuery(role)], sort: 'Latest', maxItems: n, tweetLanguage: 'en'})},
} as const;
type Site = keyof typeof ACTORS;

// Job ads (AGENTS.md allows public job ads): LinkedIn Jobs and Google Jobs listings, logged out, each role
// search, posted in the last day, in the US. Ads only, never people; Google's employer-email lookup stays off (Studio
// never collects or guesses an email address). Google's actor won't start under a $0.50 ceiling a run; it charges per
// job, so the ceiling is reserved and the rest refunded once the run says what it returned.
const SENIOR_TITLES = ['senior', 'sr', 'staff', 'principal', 'lead', 'manager', 'director', 'head of', 'vp'];
const SENIOR = /\b(senior|sr\.?|staff|principal|lead|manager|director|head of|vp)\b/i;
export const JOB_ACTORS = {
  linkedin: {actor: 'valig~linkedin-jobs-scraper', perItem: 0.0004, perSearch: 25, minCharge: 0,
    input: (role: string, n: number) => ({keywords: role, location: 'United States', datePosted: 'r86400', limit: n, titleExclude: SENIOR_TITLES})},
  google: {actor: 'memo23~google-jobs-scraper', perItem: 0.0025, perSearch: 20, minCharge: 0.5,
    input: (role: string, n: number) => ({keywords: [`entry level ${role}`], locations: ['United States'], country: 'us', postedWithinHours: 24,
      maxPagesPerQuery: 2, maxItems: n, enrichEmails: false, qualifyByPayment: false})},
} as const;
type JobSite = keyof typeof JOB_ACTORS;
// Boards that list other employers' jobs: an employer's own careers link is preferred over these.
// Only a real ending may follow the name (.com, .co.uk, .com.au): talent.lowes.com is Lowe's own site, not talent.com.
// The second list is whole addresses, each looked at boards in Studio's own records showing several employers'
// jobs, or known to. Left out on purpose: sites you apply on (Handshake, Work at a Startup, startup.jobs, NEOGOV).
export const AGGREGATOR = /(^|\.)(linkedin|indeed|glassdoor|ziprecruiter|monster|simplyhired|jooble|talent|lensa|bebee|adzuna|careerbuilder|dice|snagajob|jobright|builtin|wellfound|salary|jobleads|jobilize|hiringcafe|learn4good|thefreshdev|vettedtalents|digitalhire|jobicy|weworkremotely|remoteok|remotive|gethyr|nearskill|careerowl|gigsniper|spotdhire|rolechemy|firstroles|gulfcareerhunt|tealhq|jobfound|jobspresso|optnation|hackajob)\.(?:[a-z]+|com?\.[a-z]{2})$|(^|\.)(o11y\.jobs|talents\.vaia\.com|rozgarjobs\.in|hireeing\.com|remotelyaijobs\.com|theladders\.com|trabajo\.org|giveinterview\.com|hiringsonar\.com|foxrole\.skyn8t\.com|jobs\.techtree\.dev|moledao\.io|simplify\.jobs|jobrapido\.com|jobfinder-ai\.com|remotide\.vercel\.app|jobalert\.world|jobgether\.com|jobsfordevelopers\.com|softwareengineeringjobs\.com|olive\.jobs|clearancejobs\.com|experteer\.com|remoterocketship\.com|workincybersecurity\.com)$/i;

export type JobAd = {url: string; title: string; company: string; location?: string; text: string};
// One ad as an import: the employer's own link when Google lists one (its board can then be followed), else the ad's.
export function toJobAd(site: JobSite, it: any): JobAd | null {
  const s = (v: unknown) => typeof v === 'string' && v.trim() && v !== 'None' ? v.trim() : undefined;
  const title = s(it?.title), company = s(it?.companyName) || s(it?.company), text = s(it?.descriptionHtml) || s(it?.descriptionText) || s(it?.description); // HTML keeps its line breaks
  let url = site === 'linkedin' ? s(it?.applyUrl) || s(it?.url) : undefined;
  if (site === 'google') {
    const host = (u: string) => { try { return new URL(u).hostname; } catch { return ''; } };
    const links = (Array.isArray(it?.applyLinks) ? it.applyLinks : []).map((l: any) => s(l?.url)).filter(Boolean) as string[];
    url = links.find(u => host(u) && !AGGREGATOR.test(host(u))) || s(it?.applyUrl) || links[0];
  }
  if (!url || !url.startsWith('https://') || !title || !company || !text || SENIOR.test(title)) return null;
  const clean = new URL(url); for (const k of [...clean.searchParams.keys()]) if (k.startsWith('utm_')) clean.searchParams.delete(k);
  return {url: clean.href, title, company, location: s(it?.location), text: text.slice(0, 60000)};
}

const get = (store: Store, key: string) => { const r = store.db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(key) as {value_json: string} | undefined; return r ? JSON.parse(r.value_json) : null; };
const put = (store: Store, key: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key, JSON.stringify(v));
export const apifySettings = (store: Store) => ({on: false, cap: 20, searches: 5, jobs: true, ...(get(store, 'apify') || {})}) as {on: boolean; cap: number; searches: number; jobs: boolean};
const month = (t: number) => new Date(t).toISOString().slice(0, 7);
export const spent = (store: Store, now = Date.now()) => { const s = get(store, 'apify_spend'); return s?.month === month(now) ? Number(s.usd) || 0 : 0; };
const addSpend = (store: Store, usd: number, now: number) => put(store, 'apify_spend', {month: month(now), usd: Math.round((spent(store, now) + usd) * 10000) / 10000});

// One item as Hiring posts keeps it. Field names differ by actor and version, so the common ones are tried in turn.
export function toPost(site: Site, it: any): Post | null {
  const a = it?.author || {}, s = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined;
  const url = s(it?.url) || s(it?.post_url) || s(it?.postUrl) || s(it?.link) || s(it?.twitterUrl);
  const text = s(it?.text) || s(it?.content) || s(it?.postText) || s(it?.full_text) || s(it?.commentary);
  if (!url || !text) return null;
  const postId = s(it?.urn) || s(it?.activity_urn) || s(it?.full_urn) || s(it?.post_id) || (it?.id != null ? String(it.id) : undefined) || url;
  const author = s(a.name) || s(it?.author_name) || s(it?.authorName) || s([a.first_name, a.last_name].filter(Boolean).join(' '));
  const posted = s(it?.posted_at?.date) || s(it?.postedAt) || s(it?.createdAt) || s(it?.date) || (typeof it?.posted_at?.timestamp === 'number' ? new Date(it.posted_at.timestamp).toISOString() : undefined);
  // A company page's "headline" is its follower count ("833 followers"): not a headline, so not kept (as on People).
  const head = s(a.headline) || s(it?.author_headline) || (site === 'x' ? s(a.description) : undefined);
  return {postId, url, text: text.slice(0, 8000), author, headline: head && !/^[\d.,]+\s*[km]?\s+followers?$/i.test(head) ? head : undefined,
    profileUrl: s(a.profile_url) || s(a.profileUrl) || s(a.url) || s(a.linkedinUrl), posted, links: [...new Set(text.match(/https?:\/\/[^\s)"'<>]+/g) || [])].slice(0, 20)};
}

export type ApifyFetch = (url: string, init: {method: string; headers: Record<string, string>; body: string}) => Promise<{ok: boolean; status: number; json(): Promise<any>}>;
const realFetch: ApifyFetch = (url, init) => fetch(url, {...init, ...(init.method === 'GET' ? {body: undefined} : {}), signal: AbortSignal.timeout(90000)}) as any;
// One actor run, started and checked until it finishes ("run and wait" gave up after 5 minutes on 7 of 10
// searches, all of X's; the runs went on at Apify, charged up to their ceiling, and their posts never arrived). Start
// it, ask every minute (Apify answers when it ends or after 60 s), up to 15 minutes, then read its dataset. A run that
// ended badly (failed, timed out at Apify) still gives the items it found, since they're charged.
const API = 'https://api.apify.com/v2', LIVE = ['READY', 'RUNNING'];
export async function runActor(go: ApifyFetch, token: string, actor: string, query: string, input: unknown, maxMs = 15 * 60000) {
  const auth = {authorization: `Bearer ${token}`}, until = Date.now() + maxMs;
  const r = await go(`${API}/acts/${actor}/runs?${query}&waitForFinish=60`, {method: 'POST', headers: {...auth, 'content-type': 'application/json'}, body: JSON.stringify(input)});
  // Apify's own reason with the status (a bare "Apify said 403" for a week hid "monthly usage limit exceeded").
  if (!r.ok) { const why = await r.json().then((j: any) => j?.error?.message || j?.error?.type).catch(() => null);
    return {ok: false as const, status: r.status, error: `Apify said ${r.status}${why ? `: ${String(why).slice(0, 160)}` : ''}`}; }
  let run = (await r.json())?.data;
  while (LIVE.includes(run?.status) && Date.now() < until) {
    const p = await go(`${API}/actor-runs/${run.id}?waitForFinish=60`, {method: 'GET', headers: auth, body: ''});
    if (!p.ok) break; run = (await p.json())?.data;
  }
  if (!run?.defaultDatasetId) return {ok: false as const, status: 0, error: 'Apify gave no run to read'};
  if (LIVE.includes(run.status)) return {ok: false as const, status: 0, error: `still running at Apify after ${Math.round(maxMs / 60000)} min (run ${run.id})`};
  const d = await go(`${API}/datasets/${run.defaultDatasetId}/items?clean=true&format=json`, {method: 'GET', headers: auth, body: ''});
  // A run was already paid for. A failed dataset read must not refund its reservation.
  if (!d.ok) return {ok: false as const, status: 0, error: `Apify dataset could not be read (${d.status})`};
  const items = await d.json();
  if (!Array.isArray(items)) return {ok: false as const, status: 0, error: 'Apify dataset was not a list of items'};
  return {ok: true as const, items, runStatus: String(run.status)};
}

// Your Apify account's own monthly limit ($19.02 of $19 used in its cycle to so it refused all
// 22 searches a day while Studio's calendar-month count showed $18.42 of $20). Read before any run; null when unknown.
export async function apifyRoom(go: ApifyFetch, token: string) {
  try {
    const r = await go(`${API}/users/me/limits`, {method: 'GET', headers: {authorization: `Bearer ${token}`}, body: ''}); if (!r.ok) return null;
    const d = (await r.json())?.data, used = Number(d?.current?.monthlyUsageUsd), max = Number(d?.limits?.maxMonthlyUsageUsd), resets = Date.parse(d?.monthlyUsageCycle?.endAt);
    return Number.isFinite(used) && Number.isFinite(max) ? {used, max, resets: Number.isFinite(resets) ? resets + 1000 : null} : null;
  } catch { return null; }
}
// The smallest run Studio starts, so a limit with less than this left counts as used up.
const SMALLEST = Math.min(...Object.values(ACTORS).map(a => a.perItem * a.perSearch));

// One day's collection: up to `searches` of your role searches per site, each counted against the cap before it runs.
export async function collect(store: Store, opts: {token?: string | null; fetch?: ApifyFetch; now?: number} = {}) {
  const now = opts.now ?? Date.now(), set = apifySettings(store), token = opts.token !== undefined ? opts.token : keychain(APIFY_SERVICE)?.secret;
  if (!set.on) return {ran: false, why: 'off'};
  if (!token) return {ran: false, why: 'no Apify token in Keychain (jobsearch-studio-app.apify)'};
  const go = opts.fetch || realFetch, out: {site: Site; role: string; posts?: number; error?: string; held?: string}[] = [];
  // Apify's limit used up: nothing is started (every run would be refused), and the daily run waits for its reset.
  const room = await apifyRoom(go, token);
  // Your cap goes by Apify's own usage for its billing month (Studio's count had reached $19.99 after four days of
  // December ads while Apify had charged $19.02 for a whole month, so it held every search). Runs below are added to it.
  // Studio's own count is used only when Apify doesn't answer.
  // ponytail: Apify's figure can trail a run by minutes, so pressing Collect now repeatedly could pass the cap by a run
  // or two; Apify's own limit still stops it. Take the larger of the two counts within an hour if that ever matters.
  if (room) put(store, 'apify_spend', {month: month(now), usd: room.used});
  if (room && room.max - room.used < SMALLEST) {
    put(store, 'apify_last', {...(get(store, 'apify_last') || {}), at: now, runs: [], ads: [], refusedDays: 0, limit: room});
    return {ran: false, why: `your Apify account's monthly limit ($${room.max}) is used up${room.resets ? `; it resets ${new Date(room.resets).toLocaleString()}` : ''}`};
  }
  // Your role searches, then one for roundup posts (several startups in one post, split by posts.ts roundupOf).
  for (const site of Object.keys(ACTORS) as Site[]) for (const role of [...searchesOf(store).slice(0, set.searches), ROUNDUP]) {
    const a = ACTORS[site], max = a.perItem * a.perSearch;
    if (spent(store, now) + max > set.cap) { out.push({site, role, held: `the $${set.cap} monthly cap`}); continue; }
    addSpend(store, max, now); // counted at its largest cost before it starts
    try {
      const r = await runActor(go, token, a.actor, `maxItems=${a.perSearch}&maxTotalChargeUsd=${max.toFixed(4)}`, a.input(role, a.perSearch));
      if (!r.ok) { if (r.status && r.status < 500) addSpend(store, -max, now); out.push({site, role, error: r.error}); continue; } // a refusal costs nothing
      const items = r.items, posts = items.map(it => toPost(site, it)).filter(Boolean) as Post[];
      addSpend(store, a.perItem * Math.min(items.length, a.perSearch) - max, now); // discarded items were paid for too
      savePosts(store, site, posts, now); out.push({site, role, posts: posts.length});
    } catch (e) { out.push({site, role, error: String((e as Error).message).slice(0, 200)}); }
  }
  // Job ads: each is imported once ever (its own task key), then triaged like any import.
  const ads: {site: JobSite; role: string; jobs?: number; imported?: number; error?: string; held?: string}[] = [];
  if (set.jobs) for (const site of Object.keys(JOB_ACTORS) as JobSite[]) for (const role of searchesOf(store).slice(0, set.searches)) {
    const a = JOB_ACTORS[site], max = Math.max(a.perItem * a.perSearch, a.minCharge);
    if (spent(store, now) + max > set.cap) { ads.push({site, role, held: `the $${set.cap} monthly cap`}); continue; }
    addSpend(store, max, now);
    try {
      const r = await runActor(go, token, a.actor, `maxItems=${a.perSearch}&maxTotalChargeUsd=${max.toFixed(4)}`, a.input(role, a.perSearch));
      if (!r.ok) { if (r.status && r.status < 500) addSpend(store, -max, now); ads.push({site, role, error: r.error}); continue; }
      const list: any[] = r.items;
      addSpend(store, a.perItem * Math.min(list.length, a.perSearch) - max, now);
      let imported = 0;
      for (const ad of list.map(it => toJobAd(site, it)).filter(Boolean) as JobAd[]) {
        if (!store.db.prepare('SELECT 1 FROM tasks WHERE work_key=?').get(`import:apify-jobs:${ad.url}`)) imported++;
        store.enqueue('import', 'apify-jobs', ad.url, ad);
      }
      ads.push({site, role, jobs: list.length, imported});
    } catch (e) { ads.push({site, role, error: String((e as Error).message).slice(0, 200)}); }
  }
  // Days in a row Apify refused every search (403 on all 22, every day): after 3, the daily run stops (apifyTick).
  const all = [...out, ...ads], refused = all.length > 0 && all.every(r => /^Apify said 40[13]\b/.test(r.error || ''));
  put(store, 'apify_last', {at: now, runs: out, ads, refusedDays: refused ? (get(store, 'apify_last')?.refusedDays || 0) + 1 : 0});
  if (out.some(o => o.posts)) void background('Sorting hiring posts', () => sortPosts(store, undefined, now)).catch(() => null);
  return {ran: true, runs: out, ads, spent: spent(store, now)};
}

export const REFUSED_DAYS = 3;
// Waiting for Apify's own limit to reset, until when (Studio runs again by itself after it).
const limitUntil = (store: Store, now: number) => { const l = get(store, 'apify_last')?.limit; return l?.resets && l.resets > now ? l.resets as number : null; };
export const apifyStopped = (store: Store, now = Date.now()) => { const n = get(store, 'apify_last')?.refusedDays || 0, until = limitUntil(store, now);
  if (apifySettings(store).on && until) return `Your Apify account's monthly limit is used up, so collection waits until it resets ${new Date(until).toLocaleString()}. Raise the limit at apify.com → Billing to go sooner.`;
  return apifySettings(store).on && n >= REFUSED_DAYS ? `Apify refused every search ${n} days in a row (403: check the token and your Apify account's usage limit), so the daily collection stopped. Collect now (Settings → Sources) tries again.` : null; };
// Once a day, after 7am, when on, unless Apify kept refusing (Run now, your choice, still runs and resets the count).
export async function apifyTick(store: Store, now = Date.now()) {
  const last = get(store, 'apify_last')?.at || 0, d = new Date(now);
  if (!apifySettings(store).on || apifyStopped(store, now) || d.getHours() < 7 || new Date(last).toDateString() === d.toDateString()) return null;
  return collect(store, {now});
}

export function apifyRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/apify', async () => ({...apifySettings(store), stopped: apifyStopped(store), spent: spent(store), month: month(Date.now()), token: !!keychain(APIFY_SERVICE), last: get(store, 'apify_last'),
    actors: Object.fromEntries(Object.entries(ACTORS).map(([k, v]) => [k, {actor: v.actor, perSearch: v.perSearch, perItem: v.perItem}])),
    jobActors: Object.fromEntries(Object.entries(JOB_ACTORS).map(([k, v]) => [k, {actor: v.actor, perSearch: v.perSearch, perItem: v.perItem}]))}));
  app.put('/api/v1/apify', {schema: {body: {type: 'object', additionalProperties: false, properties: {on: {type: 'boolean'}, jobs: {type: 'boolean'}, cap: {type: 'number', minimum: 0, maximum: 200}, searches: {type: 'integer', minimum: 1, maximum: 15}}}}},
    async req => { put(store, 'apify', {...apifySettings(store), ...(req.body as any)}); return apifySettings(store); });
  app.post('/api/v1/apify/run', async () => collect(store));
}
