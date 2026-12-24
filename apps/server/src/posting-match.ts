import {createHash} from 'node:crypto';
import {greenhouseIdentity} from './fetch.ts';
import {sharedTenant} from './receipts.ts';
import {canonicalUrl, knownFormPosting, SR_FORM, workdayIdentity} from './importers.ts';

// Workday's separate sign-in page (…/Cisco_Careers/login?redirect=/en-US/Cisco_Careers/job/…/apply/applyManually)
// names the job only in its redirect. That counts only when the redirect is a path on the same Workday site.
function workdayRedirect(u: URL) {
  if (!/\.myworkday(jobs|site)\.com$/i.test(u.hostname)) return null;
  const r = u.searchParams.get('redirect'); if (!r || !r.startsWith('/') || r.startsWith('//')) return null;
  try { const t = new URL(r, u.origin); return t.origin === u.origin ? t.href : null; } catch { return null; }
}
function greenhouse(url: URL): {board: string | null; id: string} | null {
  // Greenhouse's "Thank you for applying" page is the posting's own …/jobs/<id>/confirmation.
  const direct = greenhouseIdentity(url.href.replace(/\/confirmation\/?(?=$|[?#])/, ''));
  if (direct) return direct;
  // A company careers page with the Greenhouse form embedded (careers.formlabs.com/job/…?gh_jid=8402093): it names the
  // job but not the board. Greenhouse job ids are unique across boards, so the id alone is the posting.
  const jid = url.searchParams.get('gh_jid');
  if (jid && /^\d+$/.test(jid) && !/greenhouse\.io$/.test(url.hostname)) return {board: null, id: jid};
  if (!/^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(url.hostname) || !/^\/embed\/job_app(\/confirmation)?\/?$/.test(url.pathname)) return null;
  const board = url.searchParams.get('for'), id = url.searchParams.get('token');
  return board && id && /^\d+$/.test(id) ? {board, id} : null;
}

// Ashby's posting id: jobs.ashbyhq.com/<company>/<id>[/application], or a company page embedding it (?ashby_jid=<id>,
// Superhuman's careers page). The id is Ashby's own UUID, so it names one posting on any site.
export function ashbyId(url: URL) {
  const id = url.hostname === 'jobs.ashbyhq.com' ? url.pathname.split('/')[2] : url.searchParams.get('ashby_jid');
  return id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

// Oracle keeps the posting's tenant, career site and job number on numbered application steps.
function oracle(u: URL): Named | null {
  if (!/(^|\.)oraclecloud\.com$/.test(u.hostname) || u.hash || u.port || u.username || u.password) return null;
  const m = /^\/hcmUI\/CandidateExperience\/[^/]+\/sites\/([^/]+)\/job\/(\d+)(?:\/apply(?:\/section\/\d+|\/email)?)?\/?$/i.exec(u.pathname);
  return m ? {system: 'oracle', owner: `${u.hostname}/${m[1].toLowerCase()}`, id: m[2], site: u.hostname} : null;
}

// A bucket two addresses must share for samePosting to say yes: the Greenhouse or Ashby posting id, the Workday
// identity (a redirect's too), else the site. Comparing only within a bucket gives the same answers as comparing every
// pair, which took most of Studio's CPU in Auto-apply's check.
export function postingBucket(url: string) {
  try {
    const u = new URL(url), g = greenhouse(u); if (g) return 'gh:' + g.id;
    const a = ashbyId(u); if (a) return 'ashby:' + a;
    const o = oracle(u); if (o) return `oracle:${o.owner}:${o.id}`;
    const w = workdayIdentity(url, true) || workdayIdentity(workdayRedirect(u) || '', true); if (w) return 'wd:' + w;
    return 'site:' + u.origin;
  } catch { return null; }
}
// The page a form turns into once sent: the same site and posting path as the form Studio filled, give or take the
// form's own ending (/apply, /application, /thanks, /confirmation …) and anything after "?" (Lever's /apply →
// /thanks and Ashby's ?submitted weren't the same posting, so their confirmation pages were never recorded).
const ENDING = /\/(apply|application|applymanually|autofillwithresume|thanks|thank-you|thankyou|confirmation|confirm|submitted|success|complete)$/i;
export function sameForm(formUrl: string, pageUrl: string) {
  let f: URL, p: URL; try { f = new URL(formUrl); p = new URL(pageUrl); } catch { return false; }
  // Two postings can share one path and differ only after "?" (Greenhouse's embedded form: …/job_app?token=<id>).
  if (f.hostname !== p.hostname || comparePosting(formUrl, pageUrl) === 'different') return false;
  const base = (u: URL) => { let path = u.pathname.replace(/\/+$/, ''); while (ENDING.test(path)) path = path.replace(ENDING, ''); return path.toLowerCase(); };
  const a = base(f), c = base(p);
  return a.length > 1 && (a === c || c.startsWith(`${a}/`) || a.startsWith(`${c}/`) && c.split('/').length > 3);
}
// Answers kept by link pair: Hiring posts compared every post with every job on each open (7 s). Pure, so a
// kept answer never goes stale. ponytail: cleared whole when full; an LRU if the hit rate ever matters.
const sameKept = new Map<string, boolean>();
export function samePosting(saved: string, current: string) {
  const key = `${saved}\n${current}`, kept = sameKept.get(key);
  if (kept !== undefined) return kept;
  if (sameKept.size > 200_000) sameKept.clear();
  const answer = matchPosting(saved, current);
  sameKept.set(key, answer);
  return answer;
}
function matchPosting(saved: string, current: string) {
  if ((saved.includes('?') && read(saved)?.conflict) || (current.includes('?') && read(current)?.conflict)) return false;
  try {
    const a = new URL(saved), b = new URL(current);
    const first = greenhouse(a), second = greenhouse(b);
    if (first || second) return !!first && !!second && first.id === second.id && (first.board === second.board || !first.board || !second.board) && a.protocol === b.protocol;
    const aa = ashbyId(a), ab = ashbyId(b);
    if (aa || ab) return aa === ab;
    const oa = oracle(a), ob = oracle(b);
    if (oa || ob) return !!oa && !!ob && oa.owner === ob.owner && oa.id === ob.id && a.protocol === b.protocol;
    const wa = workdayIdentity(saved, true), wb = workdayIdentity(current, true) || workdayIdentity(workdayRedirect(b) || '', true);
    if (wa || wb) return wa === wb;
    if (a.origin !== b.origin) return false;
    const clean = (url: URL) => canonicalUrl(url.href).replace(/\/$/, '');
    if (clean(a) === clean(b)) return true;
    const parent = new URL(b);
    // The form page under the posting: …/apply, or Ashby's …/application.
    parent.pathname = parent.pathname.replace(/\/(apply|application)\/?$/, '');
    return clean(a) === clean(parent) && a.pathname.split('/').filter(Boolean).length >= 2;
  } catch { return false; }
}

// ---- Same, different or unknown (UNIVERSAL-APPLYING.md 1.1) ----
// samePosting answers yes or no, so "no" mixed "another job" with "can't tell". comparePosting keeps them apart:
// "different" always refuses, whatever else says yes; only "same" can let an automatic run fill. It needs the posting's
// id with whose it is (Greenhouse's board, Ashby's and Lever's organisation, Workday's tenant, SmartRecruiters'
// company), because the same number can be another employer's job. Any other site needs the whole address.
export type PostingId = {system: string; owner: string | null; id: string};
// site: where an id with no owner was seen. whole: Workday's requisition with its repeat number. place: Workday's.
type Named = PostingId & {site: string; whole?: string; place?: string};
// conflict: it names a posting or an employer more than once, or two ways. Never proof of anything.
type Link = {u: URL; owner: {system: string; owner: string} | null; ids: Named[]; conflict: boolean};
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const GREENHOUSE_HOST = /^(boards|job-boards)(\.eu)?\.greenhouse\.io$/;
const decoded = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const partsOf = (u: URL) => u.pathname.split('/').filter(Boolean).map(s => decoded(s).toLowerCase());

// Workday adds "-1", "-2" to a requisition it posts again (another career site, another place): _2642995, _2642995-2.
// Only dropped after a number of 5 digits or more: in R-2024-15 the last part is the requisition itself.
const requisition = (whole: string) => { const base = whole.replace(/-\d{1,2}$/, ''); return /\d{5}/.test(base) ? base : whole; };
function workday(u: URL): Named | null {
  const key = workdayIdentity(u.href, true); if (!key) return null;
  const at = key.lastIndexOf(':'), tenant = key.slice(0, at), whole = key.slice(at + 1);
  return {system: 'workday', owner: tenant.endsWith('/') ? null : tenant, id: requisition(whole), site: u.hostname, whole,
    place: decoded(/\/job\/([^/]+)\/[^/]*_/.exec(u.pathname)?.[1] || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ') || undefined};
}
// What a Workday posting's address says about itself (Studio never searches Workday): its title and its place's words.
export function workdaySays(link: string): {title: string; place?: string} | null {
  try { const u = new URL(link), w = workday(u), slug = w && /\/(?:job\/[^/]+|details)\/([^/]+)_[^/_]+(?:\/|$)/.exec(u.pathname)?.[1];
    return slug ? {title: decoded(slug).replace(/-+/g, ' '), place: w!.place} : null; } catch { return null; }
}
// Whose page it is on a system employers share, whether or not it names a posting (a sign-in page, the board's list).
function ownerOf(u: URL): Link['owner'] {
  const o = oracle(u); if (o?.owner) return {system: o.system, owner: o.owner};
  const h = u.hostname.toLowerCase(), p = partsOf(u), is = (system: string, owner?: string | null) => owner ? {system, owner: owner.toLowerCase()} : null;
  if (GREENHOUSE_HOST.test(h)) return is('greenhouse', p[0] === 'embed' ? u.searchParams.get('for') : p[0]);
  if (h === 'jobs.ashbyhq.com') return is('ashby', p[0]);
  if (h === 'jobs.lever.co') return is('lever', p[0]);
  if (/^(jobs|careers)\.smartrecruiters\.com$/.test(h)) return is('smartrecruiters', SR_FORM.exec(u.pathname)?.[1] || (/^\d/.test(p[1] || '') ? p[0] : null));
  if (/\.myworkdayjobs\.com$/.test(h)) return is('workday', h);
  const tenant = /\.myworkdaysite\.com$/.test(h) && /^\/(?:[a-z]{2}-[a-z]{2}\/)?recruiting\/([^/]+)/i.exec(u.pathname)?.[1];
  return tenant ? is('workday', `${h}/${tenant}`) : null;
}
// ---- Systems many employers share. Each reads the employer and posting from the shapes Studio has seen; null is
// "this address doesn't show it", and a system with no reader shows neither. ids: whether its postings can be told apart.
export const ATS_HOST = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkday(jobs|site)?\.com|smartrecruiters\.com|icims\.com|jobvite\.com|workable\.com|recruitee\.com|bamboohr\.com|taleo\.net|successfactors\.(com|eu)|oraclecloud\.com|rippling\.com|breezy\.hr|applytojob\.com|paylocity\.com|ultipro\.com|ukg\.net|dayforcehcm\.com|kula\.ai)$/i;
const OTHER_SHARED = /(^|\.)(adp\.com|teamtailor\.com|brassring\.com|paradox\.ai|ultipro\.ca|avature\.net|eightfold\.ai|csod\.com|pinpointhq\.com|personio\.(de|com)|comeet\.com|freshteam\.com|zohorecruit\.com|jazz\.co|jazzhr\.com|applicantstack\.com|silkroad\.com|phenompeople\.com)$/i;
const OWN_LABEL = /^(?!(www|app|apply|login|secure|jobs?|careers?|api|auth|accounts?|my|id|portal|help|support|status|cdn|static)\.)([a-z0-9-]+)\./;
type Shared = {system: string; owner: string | null; id: string | null; ids: boolean};
const uuid = (s = '') => UUID.exec(s)?.[0] === s ? s : null;
const READERS: [RegExp, string, (u: URL, p: string[]) => [(string | null | undefined)?, (string | null | undefined)?]][] = [
  [/^apply\.workable\.com$/, 'workable', (_u, p) => p[0] === 'j' ? [null, p[1]] : p[0] === 'api' ? [] : [p[0], p[1] === 'j' ? p[2] : null]],
  [/^[a-z0-9-]+\.recruitee\.com$/, 'recruitee', (u, p) => [OWN_LABEL.exec(u.hostname)?.[2], p[0] === 'o' ? p[1] : null]],
  [/^[a-z0-9-]+\.bamboohr\.com$/, 'bamboohr', (u, p) => [OWN_LABEL.exec(u.hostname)?.[2], /^(careers|jobs)$/.test(p[0] || '') && /^\d+$/.test(p[1] || '') ? p[1] : null]],
  [/^(?:careers|jobs|uscareers|external)-[a-z0-9-]+\.icims\.com$/, 'icims', (u, p) => [/^[a-z]+-([a-z0-9-]+)\./.exec(u.hostname)?.[1], p[0] === 'jobs' && /^\d+$/.test(p[1] || '') ? p[1] : null]],
  [/^ats\.rippling\.com$/, 'rippling', (_u, p) => { const q = /^[a-z]{2}-[a-z]{2}$/.test(p[0] || '') ? p.slice(1) : p; return q[1] === 'jobs' ? [q[0], uuid(q[2])] : []; }],
  [/^careers\.kula\.ai$/, 'kula', (_u, p) => { const n = /^(\d+)(-|$)/.exec(p[1] || '')?.[1]; return n ? [p[0], n] : []; }],
];
function shared(u: URL, owner: Link['owner'], ids: Named[]): Shared | null {
  const h = u.hostname.toLowerCase(), hit = READERS.find(([re]) => re.test(h));
  if (hit) { const [who, id] = hit[2](u, partsOf(u)); return {system: hit[1], owner: who || null, id: id || null, ids: true}; }
  if (owner) return {...owner, id: ids.find(i => i.system === owner.system)?.id ?? null, ids: true};
  const system = /[^.]+\.[^.]+$/.exec(h)?.[0] || h, tenant = sharedTenant(u);
  if (tenant !== undefined || ATS_HOST.test(h) || OTHER_SHARED.test(h)) return {system, owner: tenant ?? null, id: null, ids: false};
  return null;
}

// What a query may name a posting or an employer by. One given twice (in any case or encoding, or as "x[]"), even with
// equal values, is a conflict: which one the site uses can't be known.
const OWNER_PARAM = /^(for|company|org|partnerid|cid|board|tenant|job_?board_?slug)$/;
const plainName = (k: string) => { let s = k; for (let i = 0; i < 3; i++) s = decoded(s); return s.trim().toLowerCase().replace(/(\[\w*\])+$/, ''); };
const identifies = (k: string) => /^(gh_jid|ashby_jid|token|redirect)$/.test(k) || OWNER_PARAM.test(k) || JOB_PARAM.test(k);
// Three systems whose posting page and form page carry the same id (real runs). Workable's code and Paylocity's
// number open the posting by themselves on one shared site, so they have no owner here (two different Workable accounts
// still differ, READERS); Dayforce's number belongs to its client and career site. It tells the job's page from another's;
// it is not proof for an automatic run (atsFormPage): each of these is added there in phase 8, after a supervised form.
function numbered(u: URL, p: string[]): {system: string; owner: string | null; id: string} | null {
  const h = u.hostname.toLowerCase();
  if (h === 'apply.workable.com') { const i = p[0] === 'j' ? 0 : p[1] === 'j' ? 1 : -1; return i >= 0 && /^[0-9a-f]{10}$/.test(p[i + 1] || '') ? {system: 'workable', owner: null, id: p[i + 1]} : null; }
  if (h === 'recruiting.paylocity.com') return p[0] === 'recruiting' && p[1] === 'jobs' && /^(details|apply)$/.test(p[2] || '') && /^\d{5,}$/.test(p[3] || '') ? {system: 'paylocity', owner: null, id: p[3]} : null;
  if (h === 'jobs.dayforcehcm.com') { const q = /^[a-z]{2}-[a-z]{2}$/.test(p[0] || '') ? p.slice(1) : p; return q[2] === 'jobs' && /^\d+$/.test(q[3] || '') ? {system: 'dayforce', owner: `${q[0]}/${q[1]}`, id: q[3]} : null; }
  return null;
}
// Every posting an address names. Two different ones in one address prove neither (comparePosting refuses it).
function read(link: string): Link | null {
  let u: URL; try { u = new URL(knownFormPosting(link)); } catch { return null; }
  // Read whatever case or encoding its names use; only the ones that identify something are rewritten.
  const named = [...u.searchParams].map(([k, v]) => ({k, v, name: plainName(k)})).filter(x => identifies(x.name));
  let conflict = new Set(named.map(x => x.name)).size !== named.length;
  for (const x of named) if (x.k !== x.name) { u.searchParams.delete(x.k); u.searchParams.append(x.name, x.v); }
  const owner = ownerOf(u), p = partsOf(u), ids: Named[] = [], site = u.hostname.toLowerCase().replace(/^www\./, '');
  const add = (system: string, id: string, whose: string | null = null) => ids.push({system, owner: whose, id: id.toLowerCase(), site});
  const gh = greenhouse(u), jid = u.searchParams.get('gh_jid'), ashby = u.searchParams.get('ashby_jid');
  const o = oracle(u); if (o) ids.push(o);
  if (gh) add('greenhouse', gh.id, gh.board?.toLowerCase() ?? null);
  if (jid && /^\d+$/.test(jid) && jid !== gh?.id) add('greenhouse', jid);
  const id = owner && ['ashby', 'lever'].includes(owner.system) ? UUID.exec(p[1] || '')?.[0] : null;
  if (id && id === p[1]) add(owner!.system, id, owner!.owner);
  if (ashby && UUID.exec(ashby)?.[0] === ashby && ashby.toLowerCase() !== id) add('ashby', ashby);
  if (owner?.system === 'smartrecruiters') add('smartrecruiters', SR_FORM.exec(u.pathname)?.[2] || /^\d+/.exec(p[1])![0], owner.owner);
  const more = numbered(u, p); if (more) add(more.system, more.id, more.owner);
  for (const w of [workday(u), workday(new URL(workdayRedirect(u) || u.href))]) if (w && !ids.some(x => x.whole === w.whole && x.place === w.place)) ids.push(w);
  // The path and the query of one shared system must agree (Rippling's path said one job, its ?jobId= another).
  const s = shared(u, owner, ids);
  if (s && s.system !== 'workday') for (const {name, v} of named) {
    if (s.owner && OWNER_PARAM.test(name) && v.toLowerCase() !== s.owner) conflict = true;
    if (s.id && (JOB_PARAM.test(name) || (s.system === 'greenhouse' && name === 'token')) && v.toLowerCase() !== s.id) conflict = true;
  }
  if (ids.some(x => compareIds(ids[0], x) === 'different')) conflict = true;
  return {u, owner, ids, conflict};
}

type Answer = 'same' | 'different' | 'unknown';
function compareIds(a: Named, b: Named): Answer {
  if (a.system !== b.system) return 'different';
  if (a.owner && b.owner && a.owner !== b.owner) return 'different';
  if (a.whole && b.whole && a.id !== b.id) { // Workday: "R12" and "R12-1" may be one requisition, too short to be sure
    const repeat = (x: string, y: string) => x.replace(/-\d{1,2}$/, '') === y;
    return repeat(a.whole, b.whole) || repeat(b.whole, a.whole) ? 'unknown' : 'different';
  }
  // SmartRecruiters' one-click form names its posting by a uuid until it is looked up: that can't be compared.
  if (a.id !== b.id) return UUID.test(a.id) === UUID.test(b.id) ? 'different' : 'unknown';
  if (!a.owner || !b.owner) return !a.owner && !b.owner && a.site === b.site ? 'same' : 'unknown';
  if (!a.whole) return 'same';
  // One requisition can be posted in several places, each its own posting. Where only part of the place matches
  // ("US Remote", "US CA Remote"), Studio isn't sure.
  if (!a.place || !b.place) return a.whole === b.whole ? 'same' : 'unknown';
  const x = new Set(a.place.split(' ')), y = new Set(b.place.split(' ')), [few, many] = x.size <= y.size ? [x, y] : [y, x];
  return [...few].every(w => many.has(w)) ? x.size === y.size ? 'same' : 'unknown' : 'different';
}

// What an ordinary site's address says. A folder of postings, a step of applying, and a page that lists or introduces.
const FOLDER = /^(jobs?|careers?|positions?|openings?|opportunit(y|ies)|vacanc(y|ies)|roles?|requisitions?|postings?|listings?|details?)$/;
const STEP = /^(apply([-_]?now)?|applications?|log[-_]?in|sign[-_]?(in|up|on)|register|registration|accounts?|auth|oauth2?|authorize|sso|saml2?|session|password|profile|candidates?|start|form|submit|intro|thanks|thank[-_]?you|confirmation)(\.\w{2,5})?$/;
const LIST = /^(search([-_]?results?)?|job[-_]?search|recruitment|home|index|about([-_]?us)?|company|people|team|join([-_]?us)?|work[-_]?with[-_]?us|[a-z]{2}([-_][a-z]{2})?)(\.\w{2,5})?$/;
const JOB_PARAM = /^((career_)?job(_?req)?|req(uisition)?|posting|position|opening|opportunity)([-_]?(id|no|num|number))?$|^[jp]id$/i;
const isList = (s: string) => LIST.test(s) || FOLDER.test(s.replace(/\.\w{2,5}$/, ''));
// A sign-in, sign-up or single sign-on page: never a job's page to open, save or match by its words.
export function signInPage(link: string) {
  try { const u = new URL(link);
    return /^(log-?in|sign-?in|auth|sso|accounts?|id|idp|identity|passport|oauth)\./i.test(u.hostname)
      || partsOf(u).some(s => /^(log[-_]?in|sign[-_]?(in|up|on)|register|registration|accounts?|auth|oauth2?|authorize|sso|saml2?|session|password)(\.\w{2,5})?$/.test(s));
  } catch { return false; }
}
// The whole address, as deduplication writes it, plus what that drops but may be the job: "code", "s" and "t", and an
// address after the # (a site drawn by scripts). Without the form page's …/apply or …/application.
const addressOf = (u: URL) => {
  const c = new URL(canonicalUrl(u.href)); c.pathname = c.pathname.replace(/\/$/, '');
  if (partsOf(c).length > 2) c.pathname = c.pathname.replace(/\/(apply|application)$/, '');
  for (const [k, v] of u.searchParams) if (/^(code|s|t)$/i.test(k)) c.searchParams.append(k, v);
  return c.href.replace(/\/$/, '') + (/^#!?\//.test(u.hash) ? u.hash : '');
};
function namesOne(l: Link) {
  if (l.conflict) return false;
  if (l.ids.length) return true;
  if (l.owner || signInPage(l.u.href)) return false;
  if ([...l.u.searchParams.keys()].some(k => JOB_PARAM.test(k))) return true;
  const last = partsOf(l.u).filter(s => !STEP.test(s)).at(-1);
  return !!last && !isList(last) || /^#!?\/.+\/./.test(l.u.hash);
}
// Can this address be one job's own page: it names one posting, over https, and isn't a sign-in page or a list.
export function postingPage(link: string) {
  const l = read(link);
  return !!l && l.u.protocol === 'https:' && !l.u.username && !l.u.password && !l.u.port && !signInPage(link) && namesOne(l);
}
// Is this address one posting's own application form on a system Studio knows, where loading it can only show that
// posting's form? Only these exact shapes: not a board, a description whose form opens in place, a sign-in page, or
// anything on an employer's own site. A SmartRecruiters form is one once its posting has been looked up.
export function atsFormPage(link: string) {
  let u: URL; try { u = new URL(link); } catch { return false; }
  const h = u.hostname.toLowerCase(), p = partsOf(u), id = postingId(link);
  if (u.protocol !== 'https:' || !id?.owner) return false;
  // Another posting's id in the query or after # (third review): Studio can't tell which one the page shows, so neither.
  const rest = decodeURIComponent(`${u.search} ${u.hash}`).toLowerCase(), own = id.id.toLowerCase();
  if ((rest.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b\d{6,}\b/g) || []).some(x => x !== own)) return false;
  if (GREENHOUSE_HOST.test(h)) return id.system === 'greenhouse' && (u.pathname === '/embed/job_app' || (p.length === 3 && p[1] === 'jobs'));
  if (h === 'jobs.ashbyhq.com') return id.system === 'ashby' && (p.length === 2 || (p.length === 3 && p[2] === 'application'));
  if (h === 'jobs.lever.co') return id.system === 'lever' && p.length === 3 && p[2] === 'apply';
  if (h === 'jobs.smartrecruiters.com') return id.system === 'smartrecruiters' && SR_FORM.test(u.pathname) && knownFormPosting(link) !== link;
  return id.system === 'workday' && /\/job\/.+\/apply(\/|$)/.test(u.pathname);
}
// Two postings side by side on one ordinary site: another job number in the same part of the address or the same
// parameter (5 digits or more, so a year or a form's step isn't one), or another page of one folder of postings.
function sideBySide(a: URL, b: URL) {
  if (a.hostname !== b.hostname) return false;
  for (const [k, v] of a.searchParams) if (JOB_PARAM.test(k) && b.searchParams.has(k) && b.searchParams.get(k) !== v) return true;
  const x = partsOf(a), y = partsOf(b), i = x.findIndex((s, n) => s !== y[n]);
  if (i < 0 || !y[i]) return false;
  const number = (s: string) => (UUID.exec(s) || /\d{5,}/.exec(s))?.[0], m = number(x[i]), n = number(y[i]);
  if (m || n) return !!m && !!n ? m !== n : FOLDER.test(x[i - 1] || '') && ![x[i], y[i]].some(s => STEP.test(s) || isList(s));
  return FOLDER.test(x[i - 1] || '') && ![x[i], y[i]].some(s => STEP.test(s) || isList(s));
}

// The posting an address names, or null (none, or more than one).
export function postingId(url: string): PostingId | null {
  const l = read(url), first = l?.ids[0];
  if (!first || l!.conflict || l!.ids.some(x => compareIds(first, x) === 'different')) return null;
  return {system: first.system, owner: first.owner, id: first.id};
}
// One key per posting, for claims and run records: "ashby:acme:<uuid>". Links comparePosting calls the same have the
// same key. An id with no owner is keyed by its site; anything else by its whole address. A SmartRecruiters one-click
// form has its posting's key once formPosting has looked it up, so look it up first. A query or # may carry a code or
// token, so only its hash is kept.
export function claimKey(url: string): string | null {
  const l = read(url); if (!l) return null;
  const p = postingId(url);
  if (!p) {
    const [, page, rest] = /^([^?#]*)(.*)$/s.exec(addressOf(l.u))!;
    return `url:${page}${rest ? `#${createHash('sha256').update(rest).digest('hex').slice(0, 24)}` : ''}`;
  }
  return `${p.system}:${p.owner ?? `@${l.ids[0].site}`}:${p.system === 'workday' ? p.id.toUpperCase() : p.id}`;
}
export function comparePosting(a: string, b: string): Answer {
  const x = read(a), y = read(b); if (!x || !y) return 'unknown';
  if (x.conflict || y.conflict) return 'different';
  const s = shared(x.u, x.owner, x.ids), t = shared(y.u, y.owner, y.ids);
  if (s && t && s.system === t.system && s.system !== 'workday' && s.owner && t.owner
    && (s.owner !== t.owner || (READERS.some(r => r[1] === s.system) && s.id && t.id && s.id !== t.id))) return 'different';
  if (x.owner && y.owner && x.owner.system === y.owner.system && x.owner.owner !== y.owner.owner) return 'different';
  const answers = [...x.ids.flatMap(i => [...y.ids, ...x.ids].map(j => compareIds(i, j))), ...y.ids.flatMap(i => y.ids.map(j => compareIds(i, j)))];
  if (answers.includes('different')) return 'different';
  if (x.ids.length && y.ids.length) return x.u.protocol === y.u.protocol && x.ids.some(i => y.ids.some(j => compareIds(i, j) === 'same')) ? 'same' : 'unknown';
  if (!x.owner && !y.owner && sideBySide(x.u, y.u)) return 'different';
  return namesOne(x) && namesOne(y) && addressOf(x.u) === addressOf(y.u) ? 'same' : 'unknown';
}
