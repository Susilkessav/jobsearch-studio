// Step 8: import a job from any pasted link, most reliable source first.
//   1. Greenhouse links (job boards, ?gh_jid=)            -> handled by the worker's Greenhouse path (form schema too)
//   2. ATS adapters for pages with no job data:  Workday (/wday/cxs JSON), SmartRecruiters (public postings API)
//   3. The page's own schema.org JobPosting (Lever, Ashby, Kula, company sites): jobPostingFrom()
//   4. A Greenhouse form embedded in the page, or on its apply page (Stripe) -> a Greenhouse job, so step 7 works
// Anything else fails with a message that says what to do. One request per link; public postings only.
import {greenhouseIdentity} from './fetch.ts';

// fromText: read from the page's visible text (no structured data): check the title and company in the dashboard.
export type Posting = {title: string; company: string; location: string; text: string; url: string; greenhouse?: {board: string; id: string}; fromText?: boolean};
type Fetch = (url: string, init?: {method?: string; body?: string; json?: boolean}) => Promise<{body: string; url: string}>;

// Tracking parameters carry nothing about the job; dropping them makes the same posting the same link.
const TRACKING = /^(utm_.*|jr_id|gh_src|src|source|ref|refid|trk|trackingid|lever-source|lever-origin|share_id|t|s|code)$/i;
export function canonicalUrl(input: string) {
  const u = new URL(input.trim()); u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  // Rippling's apply page is the posting plus /apply and its own parameters: the same job.
  if (/(^|\.)rippling\.com$/i.test(u.hostname)) { u.pathname = u.pathname.replace(/\/apply\/?$/, ''); u.search = ''; }
  return u.href.replace(/\?$/, '');
}
// One key per posting for matching jobs: Workday by tenant and requisition (the same requisition posted on two career
// sites, "_2642995" and "_2642995-2", is one job), any other link by its canonical form.
export function postingKey(url: string) {
  try { const wd = workdayIdentity(url); if (wd) return `workday:${wd.replace(/-\d+$/, '')}`; return `url:${canonicalUrl(url).replace(/\/$/, '')}`; } catch { return null; }
}

export const SR_FORM = /^\/oneclick-ui\/company\/([^/]+)\/publication\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
// The posting a SmartRecruiters one-click form belongs to (SBT Global: its form was refused 20 times as "not
// this job", and an import of the form made a second job). Other pages come back as they are. Kept per form address.
const formPostings = new Map<string, string>();
export async function formPosting(url: string, get: Fetch): Promise<string> {
  let u: URL; try { u = new URL(url); } catch { return url; }
  const m = u.hostname === 'jobs.smartrecruiters.com' ? SR_FORM.exec(u.pathname) : null;
  if (!m) return url;
  const key = `${m[1]}/${m[2]}`.toLowerCase();
  if (!formPostings.has(key)) {
    const d = JSON.parse((await get(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(m[1])}/postings/${m[2]}`, {json: true})).body);
    if (typeof d?.postingUrl !== 'string' || !d.postingUrl.startsWith('https://jobs.smartrecruiters.com/')) return url;
    formPostings.set(key, d.postingUrl);
  }
  return formPostings.get(key)!;
}
// The same, for a form already looked up, without asking again (posting-match.ts compares links in one step).
export function knownFormPosting(url: string): string {
  try { const u = new URL(url), m = u.hostname === 'jobs.smartrecruiters.com' ? SR_FORM.exec(u.pathname) : null;
    return m && formPostings.get(`${m[1]}/${m[2]}`.toLowerCase()) || url; } catch { return url; }
}
export type Kind = {kind: 'greenhouse' | 'workday' | 'smartrecruiters' | 'page'; [k: string]: string};
export function classify(url: string): Kind {
  const u = new URL(url), h = u.hostname.replace(/^www\./, '');
  const gh = greenhouseIdentity(url); if (gh) return {kind: 'greenhouse', ...gh};
  // {tenant}.wd{N}.myworkdayjobs.com/(en-US/)?{site}/job/{location}/{slug}
  const wd = /^([\w-]+)\.(wd\d+)\.myworkdayjobs\.com$/.exec(h), wp = /^\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/]+)(\/job\/.+?)\/?(?:apply.*)?$/.exec(u.pathname);
  if (wd && wp) return {kind: 'workday', host: u.host, tenant: wd[1], site: wp[1], path: wp[2]};
  // jobs.smartrecruiters.com/{company}/{postingId}-{slug}, or its one-click form, which names the posting by its uuid
  // (…/oneclick-ui/company/{company}/publication/{uuid}); the public API answers either, with the posting's own link.
  const sr = /^\/([^/]+)\/(\d+)/.exec(u.pathname) || SR_FORM.exec(u.pathname);
  if (h === 'jobs.smartrecruiters.com' && sr) return {kind: 'smartrecruiters', company: sr[1], id: sr[2]};
  return {kind: 'page'};
}

// The schema.org JobPosting a careers page embeds as JSON-LD: title, employer, location and the full description.
export function jobPostingFrom(html: string): {title: string; company: string; location: string; text: string} | null {
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: any; try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const all = (Array.isArray(data) ? data : data['@graph'] || [data]).flat();
    const p = all.find((x: any) => x && ([] as any[]).concat(x['@type']).includes('JobPosting'));
    if (!p?.title || !p.description) continue;
    const places = ([] as any[]).concat(p.jobLocation || []).map((l: any) => { const a = l?.address || {}; return [a.addressLocality, a.addressRegion, a.addressCountry?.name || a.addressCountry].filter(x => typeof x === 'string' && x).join(', '); }).filter(Boolean);
    const remote = /TELECOMMUTE/i.test(String(p.jobLocationType || ''));
    const org = typeof p.hiringOrganization === 'string' ? p.hiringOrganization : p.hiringOrganization?.name;
    return {title: String(p.title).trim(), company: String(org || '').trim() || 'Unknown company', location: [...places, remote ? 'Remote' : ''].filter(Boolean).join(' / '), text: String(p.description)};
  }
  return null;
}

// A Greenhouse application embedded on a company page: <iframe src="…greenhouse.io/embed/job_app?for=stripe&token=8212508">,
// or the board script (<script src="…greenhouse.io/embed/job_board/js?for=bridgeway">) with the job in the link's ?gh_jid=
// (Bridgeway's careers page builds the iframe in JavaScript, so its HTML never says job_app).
export function greenhouseEmbed(html: string, url = ''): {board: string; id: string} | null {
  const jid = (() => { try { return new URL(url).searchParams.get('gh_jid'); } catch { return null; } })();
  const board = /greenhouse\.io\/embed\/job_board\/js\?for=([\w-]+)/.exec(html)?.[1];
  if (board && jid && /^\d+$/.test(jid)) return {board, id: jid};
  const m = /greenhouse\.io\/embed\/job_app\?for=([\w-]+)(?:&amp;|&)token=(\d+)/.exec(html) || /greenhouse\.io\/embed\/job_app\?token=(\d+)(?:&amp;|&)for=([\w-]+)/.exec(html);
  if (!m) return null;
  return /^\d+$/.test(m[1]) ? {board: m[2], id: m[1]} : {board: m[1], id: m[2]};
}

// Workday legal entities read "2100 NVIDIA USA" or "AB3 Nationwide Life and Annuity Insurance Co"; the employer
// people know is the tenant's name as the entity writes it ("NVIDIA", "Nationwide").
export function workdayCompany(name: string, tenant: string) {
  const own = new RegExp(`\\b${tenant.replace(/[^a-z0-9]/gi, '')}\\b`, 'i').exec(name || '')?.[0];
  if (own) return own;
  return (name || '').replace(/^\S*\d\S*\s+/, '').replace(/\s+(USA|US|Inc\.?|LLC|Ltd\.?|Corporation|Corp\.?|Co\.?)$/i, '').trim() || tenant.charAt(0).toUpperCase() + tenant.slice(1);
}

// One Workday posting, however its link is written: /en-US/ or not, site name in any case, the location slug with
// or without "%2C", /apply/applyManually or /apply/autofillWithResume, ?jr_id=… All share the site and the
// requisition id at the end of the job slug (…Software-Engineer_101075, …HPC_JR2013271).
// details: also read …/details/<job>_<requisition> (a posting opened from the site's search; Visa). Off by
// default, because postingKey and the importer (worker.ts) keep this key in the database: a new key for links already
// there would split or merge their jobs.
export function workdayIdentity(url: string, details = false) {
  try {
    const u = new URL(url), h = u.hostname.toLowerCase();
    // wd5.myworkdaysite.com/[en-US/]recruiting/<tenant>/…: the language part comes and goes (UW: the apply page
    // had it, the posting didn't, so the tenant read as "" and the page was never this job).
    const tenant = /\.myworkdayjobs\.com$/.test(h) ? h : /\.myworkdaysite\.com$/.test(h) ? `${h}/${/^\/(?:[a-z]{2}-[a-z]{2}\/)?recruiting\/([^/]+)/i.exec(u.pathname)?.[1]?.toLowerCase() || ''}` : null;
    const req = (/\/job\/[^/]+\/[^/]*_([A-Za-z0-9-]+?)(?:\/|$)/.exec(u.pathname) || (details && /\/details\/[^/]*_([A-Za-z0-9-]+?)(?:\/|$)/.exec(u.pathname)) || [])[1];
    return tenant && req ? `${tenant}:${req.toUpperCase()}` : null;
  } catch { return null; }
}

export async function fetchPosting(rawUrl: string, get: Fetch): Promise<Posting> {
  const url = canonicalUrl(rawUrl), k = classify(url);
  if (k.kind === 'workday') {
    const d = JSON.parse((await get(`https://${k.host}/wday/cxs/${k.tenant}/${k.site}${k.path}`, {json: true})).body);
    const i = d.jobPostingInfo || {};
    if (!i.title) throw new Error('Workday returned no posting for this link; it may be closed.');
    return {title: i.title, company: workdayCompany(d.hiringOrganization?.name, k.tenant), location: [i.location, ...(i.additionalLocations || [])].filter(Boolean).join(' / '), text: i.jobDescription || '', url: i.externalUrl || url};
  }
  if (k.kind === 'smartrecruiters') {
    const d = JSON.parse((await get(`https://api.smartrecruiters.com/v1/companies/${k.company}/postings/${k.id}`, {json: true})).body);
    const s = d.jobAd?.sections || {}, l = d.location || {};
    const text = ['jobDescription', 'qualifications', 'additionalInformation', 'companyDescription'].map(x => s[x]?.text ? `<h3>${s[x].title || ''}</h3>${s[x].text}` : '').join('\n');
    return {title: d.name, company: d.company?.name || k.company, location: [l.city, l.region, (l.country || '').toUpperCase()].filter(Boolean).join(', ') + (l.remote ? ' / Remote' : ''), text, url: d.postingUrl || url};
  }
  // Any other page: its JobPosting data, plus a Greenhouse form embedded there or on its apply page.
  const page = await get(url);
  const posting = jobPostingFrom(page.body);
  let gh = greenhouseEmbed(page.body, url) || greenhouseEmbed(page.body, page.url);
  if (!gh) {
    const apply = [...page.body.matchAll(/href="([^"]*apply[^"]*)"/gi)].map(m => { try { return new URL(m[1].replace(/&amp;/g, '&'), page.url); } catch { return null; } })
      .find(u => u && u.hostname === new URL(page.url).hostname && /\d{5,}/.test(u.pathname));
    if (apply) gh = greenhouseEmbed((await get(apply.href).catch(() => ({body: ''}))).body);
  }
  if (!posting && !gh) {
    // Last resort, like reading the page yourself: its visible text, titled from the page heading and site name.
    const r = readablePage(page.body, page.url);
    if (r) return {...r, url, fromText: true};
    throw new Error('This page has no job text a server can read (it may need sign-in or JavaScript). Open it in Chrome and use "Import this job" in the extension, or paste the description (the link is kept).');
  }
  // A careers site can mark its list of jobs up as a job: that isn't one posting.
  if (posting && listTitle(posting.title)) throw new Error('This page is a list of jobs, not one job. Open the job and import that page.');
  if (!posting) return {title: '', company: '', location: '', text: '', url, greenhouse: gh!}; // the Greenhouse API fills it in
  return {...posting, url, ...(gh ? {greenhouse: gh} : {})};
}

// A page titled as a list of jobs ("Search Results", "Open Roles at Superhuman", "128 Jobs Found") names no one job.
// The whole title must be such words: "Search Engineer" and "Software Engineer, Open Source" are jobs.
export const listTitle = (title: string) => {
  const many = '(jobs|roles|positions|openings|opportunities|vacancies)';
  return new RegExp(`^((job )?search( results| jobs)?|search for( open)? ${many}|(\\d[\\d,+]* )?((all|open|current|available|our|featured|job) )*${many}( found| available)?( (at|with) .+)?|careers?( (at|with) .+)?|join (us|our team)|work with us)$`, 'i')
    .test(title.trim().replace(/\s+/g, ' '));
};

// The page as a reader sees it: scripts, styles, navigation and footers removed. Title from og:title / <h1> /
// <title> (minus "| Careers"-style suffixes), company from og:site_name or the host. Too little text = not a job page.
export function readablePage(html: string, url: string) {
  const attr = (re: RegExp) => (re.exec(html)?.[1] || '').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').trim();
  const strip = (s: string) => s.replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|li|h\d|div|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  const main = /<(main|article)[\s\S]*?<\/\1>/i.exec(html)?.[0] || html;
  const text = strip(main);
  const h1 = strip(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] || '');
  const og = attr(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i), tt = attr(/<title[^>]*>([^<]+)/i);
  const title = (h1 || og || tt).split(/\s+[|–—-]\s+/)[0].trim();
  const host = new URL(url).hostname.replace(/^(www|jobs|careers|apply|boards)\./, '').split('.')[0];
  const company = attr(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i).replace(/\s+careers?$/i, '') || host.charAt(0).toUpperCase() + host.slice(1);
  if (!title || listTitle(title) || text.length < 600) return null;
  return {title: title.slice(0, 300), company: company.slice(0, 300), location: '', text: text.slice(0, 200000)};
}
