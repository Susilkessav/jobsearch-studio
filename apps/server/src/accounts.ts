// Step 10: sign-up walls. A password per employer site, kept only in macOS Keychain; a record per site of the
// accounts made; and the verification code or link the site emails you, read from Gmail with read-only access.
import {beta} from './beta.ts';
import {execFileSync} from 'node:child_process';
import {randomInt} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {postingId} from './posting-match.ts';
import {accountTenant, companyKey, mailbox, sharedTenant, tenantOfMail, tenantOfUrl} from './receipts.ts';
export {mailbox};

export const ATS_SERVICE = 'jobsearch-studio-app.ats', GMAIL_SERVICE = 'jobsearch-studio-app.gmail';
type Run = (cmd: string, args: string[]) => string;
const run: Run = (cmd, args) => execFileSync(cmd, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});

// {account, secret} for a Keychain item, or null only when `security` says there is no such item (exit status 44).
// Anything else (locked, access refused, an item it can't read) is an error: read as "none", it made a new password
// over a real one. The error is always this one: security's own can repeat its command, which holds the password.
// `security -g` prints the password on stderr, so the attributes come from one call and the password from `-w`.
const keychainFail = () => Object.assign(new Error("macOS Keychain couldn't be used (it may be locked). Nothing was changed. Unlock it, then try again."),
  {statusCode: 503, body: {code: 'keychain_error'}});
export function keychainItem(service: string, sh: Run = run) {
  let attrs: string, secret: string;
  try { attrs = sh('security', ['find-generic-password', '-s', service]); }
  catch (e) { if ((e as {status?: number})?.status === 44) return null; throw keychainFail(); }
  try { secret = sh('security', ['find-generic-password', '-s', service, '-w']).replace(/\n$/, ''); } catch { throw keychainFail(); }
  const account = /"acct"<blob>="([^"]*)"/.exec(attrs)?.[1];
  if (!account || !secret) throw keychainFail();
  return {account, secret};
}
// The same for callers that only ask "is it set up?" and never write: any error is "not set up", as before.
export function keychain(service: string, sh: Run = run) { try { return keychainItem(service, sh); } catch { return null; } }

// A new password for one site, kept only in Keychain (service jobsearch-studio-app.ats.<host>): 18 characters with upper,
// lower, digits and a symbol, which every ATS password rule we've seen accepts. One leaked site exposes no other.
// On a host employers share it ends in /employer: a "/" is never in a host, so no other site's name can equal it.
export const siteService = (key: string) => {
  if (!/^[a-z0-9.-]+(\/[a-z0-9_-]+)?$/.test(key) || /^[-.]/.test(key)) throw new Error('Not a usable account name.');
  return `${ATS_SERVICE}.${key}`;
};
// One account per host, and per employer where employers share a host (wd5.myworkdaysite.com/uw). There, with no
// address or one that doesn't show the employer, this is the bare host, which is nobody's account (see `site` below).
export const accountKey = (host: string, url?: string) => {
  const h = host.toLowerCase(), u = url && URL.canParse(url) ? new URL(url) : null;
  const tenant = u?.hostname === h ? accountTenant(u) : null;
  return tenant ? `${h}/${tenant}` : h;
};
const sharedHost = (h: string) => accountTenant(new URL(`https://${h}/`)) !== undefined;
const namedInMail = (h: string) => sharedTenant(new URL(`https://${h}/`)) !== undefined;
// rules: what the page says it takes (studioPasswordRules). Within them it stays as long as it can, up to 18 or their minimum.
export type PasswordRules = {min?: number; max?: number; symbols?: string};
const SYMBOLS = '!@#$%&*';
const symbolsFor = (r: PasswordRules) => r.symbols === undefined ? SYMBOLS : [...SYMBOLS].filter(c => r.symbols!.includes(c)).join('') || r.symbols;
export const passwordFits = (p: string, r: PasswordRules) => p.length >= (r.min ?? 0) && p.length <= (r.max ?? Infinity)
  && (r.symbols === undefined || [...p].every(c => /[a-z0-9]/i.test(c) || r.symbols!.includes(c)));
export function newPassword(rnd = (n: number) => randomInt(n), rules: PasswordRules = {}) {
  const length = Math.min(Math.max(18, rules.min ?? 0), rules.max ?? Infinity);
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', symbolsFor(rules)].filter(Boolean), all = sets.join('');
  const chars = [...sets.map(s => s[rnd(s.length)]), ...Array.from({length: length - sets.length}, () => all[rnd(all.length)])];
  for (let i = chars.length - 1; i > 0; i--) { const j = rnd(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}
// Adds only: without -U, saving over an item that is already there fails. Nothing in Studio removes or replaces a saved
// password (only the owner can, in Keychain or Terminal).
export function keychainSet(service: string, account: string, secret: string, sh: Run = run) {
  try { sh('security', ['add-generic-password', '-s', service, '-a', account, '-w', secret]); } catch { throw keychainFail(); }
}

// Your name, phone and country for a sign-up form that asks for them (any site), from profile.json: never model-written.
const names = () => { try { const p = JSON.parse(readFileSync(resolve('resume/kb/profile.json'), 'utf8')); return {firstName: String(p.name?.first || ''), lastName: String(p.name?.last || ''), phone: String(p.contact?.phone || ''), country: String(p.location?.country || '')}; } catch { return {}; } };
const applicantEmail = () => { try { return String(JSON.parse(readFileSync(resolve('resume/kb/profile.json'), 'utf8')).contact?.email || ''); } catch { return ''; } };
// Gmail ignores dots and anything after a "+".
const plainAddress = (a: string) => { const [name, at] = a.toLowerCase().split('@'); return `${(/^g(oogle)?mail\.com$/.test(at) ? name.replaceAll('.', '') : name).replace(/\+.*/, '')}@${at}`; };
// Who may send a site's codes: the ATS platform's own domains (a Workday tenant's mail comes from myworkday.com),
// else the site's registrable domain.
const PLATFORM_SENDERS: [RegExp, string[]][] = [
  [/\.myworkdayjobs\.com$|\.myworkday(site)?\.com$/, ['myworkday.com', 'myworkdayjobs.com', 'workday.com', 'myworkdaysite.com']],
  [/\.icims\.com$/, ['icims.com']], [/(^|\.)(taleo\.net|oraclecloud\.com)$/, ['taleo.net', 'oracle.com', 'oraclecloud.com']],
  [/(^|\.)successfactors\.(com|eu)$/, ['successfactors.com', 'successfactors.eu', 'sap.com']],
  // Greenhouse's application security code comes from greenhouse-mail.io (e.g. no-reply@us.greenhouse-mail.io).
  [/(^|\.)greenhouse\.io$/, ['greenhouse-mail.io', 'greenhouse.io']], [/(^|\.)lever\.co$/, ['lever.co']],
  [/(^|\.)ashbyhq\.com$/, ['ashbyhq.com']], [/(^|\.)smartrecruiters\.com$/, ['smartrecruiters.com']],
  [/(^|\.)jobvite\.com$/, ['jobvite.com']], [/(^|\.)kula\.ai$/, ['kula.ai']],
  // Every employer on these shares the domain too, so mail or a link from it doesn't show which one it is for.
  [/(^|\.)workable\.com$/, ['workable.com', 'workablemail.com']], [/(^|\.)bamboohr\.com$/, ['bamboohr.com']],
  [/(^|\.)paylocity\.com$/, ['paylocity.com']], [/(^|\.)adp\.com$/, ['adp.com']], [/(^|\.)brassring\.com$/, ['brassring.com']],
  [/(^|\.)dayforcehcm\.com$/, ['dayforcehcm.com', 'dayforce.com']], [/(^|\.)ultipro\.com$/, ['ultipro.com', 'ukg.net']],
  [/(^|\.)ultipro\.ca$/, ['ultipro.ca', 'ukg.net']], [/(^|\.)teamtailor\.com$/, ['teamtailor.com', 'teamtailor-mail.com']],
  [/(^|\.)paradox\.ai$/, ['paradox.ai']],
  // And these: each employer has its own name in front, so a sibling address is another employer.
  ...['recruitee.com', 'applytojob.com', 'breezy.hr', 'rippling.com', 'ukg.net', 'pinpointhq.com', 'avature.net', 'eightfold.ai', 'csod.com', 'comeet.com', 'freshteam.com', 'zohorecruit.com',
    'personio.com', 'personio.de', 'jazzhr.com', 'jazz.co', 'applicantstack.com', 'silkroad.com', 'phenompeople.com'].map((d): [RegExp, string[]] => [new RegExp(`(^|\\.)${d.replace('.', '\\.')}$`), [d]]),
];
// The site's own domain: the last two labels, three under a country's second level (acme.co.uk, not co.uk). On shared
// hosting (acme.github.io) anyone can own a sibling, so only the exact host counts.
// ponytail: a short suffix list, not the full public-suffix list; add a suffix here if a real site needs it.
const SECOND_LEVEL = /^(co|com|org|net|ac|gov|edu|ne|or|go|gob|nic)\.[a-z]{2}$/;
const SHARED_HOSTING = /(^|\.)(github\.io|gitlab\.io|vercel\.app|netlify\.app|herokuapp\.com|pages\.dev|web\.app|firebaseapp\.com|azurewebsites\.net|cloudfront\.net|appspot\.com|onrender\.com|wixsite\.com|squarespace\.com|webflow\.io|notion\.site)$/;
export const registrable = (host: string) => {
  const h = host.toLowerCase().replace(/\.$/, ''), labels = h.split('.');
  if (SHARED_HOSTING.test(h) || /^\d+(\.\d+){3}$/.test(h)) return h;
  return labels.slice(SECOND_LEVEL.test(labels.slice(-2).join('.')) ? -3 : -2).join('.');
};
// Akamai's Oracle site sends identity codes from its own domain, not Oracle's mail domains.
// Key by the posting reader's exact tenant and career site; a company name alone grants nothing.
const EMPLOYER_SENDERS: Record<string, string[]> = {
  'oracle:fa-extu-saasfaprod1.fa.ocs.oraclecloud.com/cx_1': ['akamai.com'],
};
export const sendersFor = (host: string, url?: string) => {
  const platform = PLATFORM_SENDERS.find(([re]) => re.test(host))?.[1] || [registrable(host)];
  const target = url && URL.canParse(url) ? new URL(url) : null;
  const posting = target?.protocol === 'https:' && target.hostname === host ? postingId(target.href) : null;
  return [...platform, ...(posting ? EMPLOYER_SENDERS[`${posting.system}:${posting.owner}`] || [] : [])];
};
// A form can sit in another site's frame (Greenhouse embedded on a company page): its mail comes from either one.
const sendersOf = (hosts: string[], url?: string) => [...new Set(hosts.flatMap(h => sendersFor(h, url)))];
const within = (h: string, domains: string[]) => domains.some(d => h === d || h.endsWith(`.${d}`));
// The employer this page or frame is for, where its address shows one (url: the page's, when known).
const siteTenant = (hosts: string[], url?: string) => [...(url ? [url] : []), ...hosts.map(h => `https://${h}/`)]
  .map(x => sharedTenant(new URL(x)) ?? tenantOfUrl(x)).find(Boolean) || null;
// Where a verification link may point: exactly this site (on a host employers share, this employer's part of it), or
// anywhere on the employer's own domain. Never elsewhere on its platform, which is other employers' sites. Anything else
// is ignored (a look-alike mail must not get a click).
// No user:password in the link and no unusual port: a real activation link has neither.
export const linkOk = (u: URL, hosts: string[], url?: string) => {
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  if (hosts.includes(u.hostname)) return !sharedHost(u.hostname) || !!accountTenant(u) && [...(url ? [url] : []), ...hosts.map(h => `https://${h}/`)].some(x => accountTenant(new URL(x)) === accountTenant(u));
  return within(u.hostname, hosts.filter(h => !PLATFORM_SENDERS.some(([re]) => re.test(h)) && !sharedHost(h)).map(registrable));
};

// States that show an account is there and its password works. Any other row only says why Studio stopped.
const WORKED = ['created', 'waiting_email', 'verified', 'signed_in'];
// When each site got its own password (0cce7f1:17 PM Pacific). Only a Workday account recorded before then
// was made with the shared password (Studio signed in to Workday only).
const OWN_PASSWORDS = Date.UTC(2026, 10, 10, 0, 17, 58), WORKDAY = /(^|\.)myworkday(jobs|site)?\.com$/;
const UNKNOWN = (where: string, saved?: string | null) => `An account exists on ${where}, but Studio has no password known to work there, so it tried none (a wrong try can lock it). ` +
  `Sign in on the page yourself (or use its "Forgot your password?"), then press Fill: it carries on from there.` +
  (saved ? ` If you pressed Create yourself after Studio filled it in, that password is in Keychain Access under "${saved}".` : '');
const BUSY = (h: string) => `Another run is creating the account on ${h}. Wait a few minutes, then press Fill.`;
const NO_EMPLOYER = (h: string) => `Several employers share ${h}, and this page doesn't show Studio which one it is, so no account is used. ` +
  'Sign in on the page yourself, then press Fill. (If the extension is old, reload it first.)';
// What account_intents keeps (032-account-intents.sql says what each is).
const NO_FACTS = {job_id: null, exists_at: null, worked_at: null, handed_at: null, requested_at: null, earlier_at: null, lease_until: null, tried_at: null, refused_at: null};
type Facts = {[k in keyof typeof NO_FACTS]?: (k extends 'job_id' ? string : number) | null};
type AccountRecord = {email: string; state: string; note: string | null; createdAt: number; updatedAt: number};
// A create takes under a minute, its outcome included. A sign-in try counts for longer than any one run's sign-in.
// A code taken and never entered (that run died) can be taken again after its claim ends.
const CREATE_LEASE = 3 * 60000, ONE_TRY = 5 * 60000, CODE_CLAIM = 5 * 60000;
const where = {host: {type: 'string', maxLength: 253}, url: {type: 'string', maxLength: 4000}};

export type Mail = {id?: string; to?: string; from: string; subject: string; text: string; html: string; date: number};
const hrefs = (m: Mail) => [...m.html.matchAll(/href=["']([^"']+)["']/gi)].map(h => h[1].replace(/&amp;/g, '&')).filter(h => URL.canParse(h)).map(h => new URL(h));
// Is this email about this application? Many employers share one platform's senders (every Workday tenant mails from
// myworkday.com, every Greenhouse employer from greenhouse-mail.io), so on those it must name this tenant or employer:
// 'no' when it names another tenant, 'unclear' when it names neither (Fill then asks you instead of guessing).
// The sender's own tenant decides, then a Workday link's; a company's name in the email never overrides either.
// Mail from the site's own domain is always about it. url: the page's address, which can be all that shows the tenant.
export function aboutSite(m: Mail, hosts: string[], company?: string, url?: string): 'yes' | 'no' | 'unclear' {
  const box = mailbox(m.from); if (!box || !within(box.host, sendersOf(hosts, url))) return 'no';
  if (!PLATFORM_SENDERS.some(([, ds]) => within(box.host, ds))) return 'yes';
  const tenant = siteTenant(hosts, url), theirs = tenantOfMail(m.from);
  if (tenant && theirs) return theirs === tenant ? 'yes' : 'no';
  if (!tenant && (theirs || hosts.some(namedInMail))) return 'unclear';
  const linked = new Set(hrefs(m).filter(u => WORKDAY.test(u.hostname)).map(u => tenantOfUrl(u.href)).filter(Boolean));
  if (tenant && linked.size) return !linked.has(tenant) ? 'no' : linked.size === 1 ? 'yes' : 'unclear';
  // Where tenants are known, the name must be in the subject or the sender's name: in the text, "visa" or "target" is
  // often only a word.
  const said = `${m.subject} ${box.name}`, key = company ? companyKey(company) : '';
  const text = ` ${companyKey(tenant ? said : `${said} ${m.text} ${m.html.replace(/<[^>]+>/g, ' ')}`)} `;
  if (key.length >= 2 && text.includes(` ${key} `)) return 'yes';
  // A long name may be shortened in the email ("Bertram Capital" for "Bertram Capital Management"): its first two words.
  const short = key.split(' ').slice(0, 2).join(' ');
  if (key.split(' ').length >= 3 && short.length >= 8 && text.includes(` ${short} `)) return 'yes';
  if (tenant && text.includes(` ${tenant} `)) return 'yes';
  return 'unclear';
}
// Password-reset mail is never a verification for a new account or sign-in.
const RESET = /\b(reset (your )?password|password reset|forgot(ten)? (your )?password|change your password)\b/i;
// Nor, whatever its subject says, is one whose text says its code or link is for that.
const RESET_TEXT = /\b(code|link)\b[^]{0,40}\b(to )?reset (your |the )?password|\breset (your |the )?password\b[^]{0,60}\bcode\b|\bpassword reset (code|link|request)\b/i;
// The code or link in one email, if it is from this site. Codes: 4–8 digits (or 6–8 letters+digits) next to the
// words code / passcode / verification / OTP. When the page says how long the code is (Greenhouse: 8 boxes), a token of
// exactly that length counts even without a digit, if it isn't an ordinary word ("security", "Password").
// Never a year ("Email verification, November 30, 2026"), or part of a date or a phone number.
// Links: verify / activate / confirm on an allowed host, never one that deactivates, deletes, unsubscribes or resets.
// want: only a code, or only a link; with neither, a code if there is one, else a link.
const KEYWORD = /(?:code|passcode|verification|one[- ]time|otp|pin)\b/gi;
const YEAR = /^(19[5-9]\d|20[0-4]\d)$/, TOKEN = /(?<![A-Za-z0-9]|\d[-/.])[A-Za-z0-9]+(?![A-Za-z0-9]|[-/.]\d)/g;
const ACTIVATES = /verif|(?<!de)activat|confirm|(?<!in)validat/i, UNDOES = /deactivat|invalidat|unsubscrib|delet|withdraw|forgot|reset.{0,3}password|password.{0,3}reset/i;
// A code sent by text message (it isn't in this email), and a number that is a length of time.
const SMS = /\b(sms|text(ed)?([- ]message)?|phone|mobile)\b[^.\n]{0,40}\b(pass)?code\b|\b(pass)?code\b[^.\n]{0,40}\b(sent|texted)\b[^.\n]{0,20}\b(phone|mobile|sms|text)\b/i;
const DURATIONS = /\b\d+\s*(ms|msecs?|milliseconds?|s|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?)\b/gi;
const codeLike = (t: string, length?: number) => !YEAR.test(t) && (length ? t.length === length && (/\d/.test(t) || /[A-Z]/.test(t.slice(1)) && /[a-z]/.test(t)) :
  /^\d{4,8}$/.test(t) || t.length >= 6 && t.length <= 8 && /\d/.test(t) && /[A-Z]/i.test(t));
// Greenhouse sends an empty text part ("\n") next to the HTML, so a blank text part falls back to the HTML.
const textOnly = (m: Mail) => m.text.trim() || m.html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
export function codeFrom(m: Mail, host: string | string[], length?: number, {url, want}: {url?: string; want?: 'code' | 'link'} = {}) {
  const hosts = Array.isArray(host) ? host : [host];
  const box = mailbox(m.from); if (!box || !within(box.host, sendersOf(hosts, url))) return null;
  const body = `${m.subject}\n${textOnly(m)}`.replace(DURATIONS, ' ');
  if (want !== 'link' && !SMS.test(body)) {
    for (const k of body.matchAll(KEYWORD)) {
      const from = k.index! + k[0].length, after = body.slice(from, from + (length ? 120 : 40));
      const hit = (after.match(TOKEN) || []).find(t => codeLike(t, length));
      if (hit) return {code: hit};
    }
    const six = /\b(\d{6})\b[^\n]{0,60}(?:code|passcode|verification)/i.exec(body)?.[1];
    if (six && (!length || length === 6)) return {code: six};
  }
  if (want !== 'code') for (const u of hrefs(m)) {
    const path = u.pathname + u.search;
    if (ACTIVATES.test(path) && !UNDOES.test(path) && linkOk(u, hosts, url)) return {link: u.href};
  }
  return null;
}

// Gmail, read-only: access token from the refresh token in Keychain (ops/gmail-auth.ts sets it up once).
type HttpGet = (url: string, init?: RequestInit) => Promise<any>;
const http: HttpGet = async (url, init) => { const r = await fetch(url, {...init, signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)}); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error_description || d.error?.message || `Gmail ${r.status}`); return d; };
const part = (p: any, type: string): string => p?.mimeType === type && p.body?.data ? Buffer.from(p.body.data, 'base64url').toString('utf8') : (p?.parts || []).map((x: any) => part(x, type)).join('\n');
// `from`: only mail from these domains is listed, so the rest of the inbox is never fetched.
export async function recentMail(sinceMs: number, opts: {get?: HttpGet; creds?: {account: string; secret: string} | null; from?: string[]} = {}): Promise<Mail[]> {
  const get = opts.get || http, c = opts.creds === undefined ? keychainItem(GMAIL_SERVICE) : opts.creds;
  if (!c) throw new Error('Gmail is not connected. Run: npm run gmail:connect');
  const {clientId, clientSecret, refreshToken} = JSON.parse(c.secret);
  const tok = await get('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token'}).toString()})
    .catch((e: Error) => { throw new Error(/expired|revoked|invalid_grant/i.test(e.message) ? 'Gmail is disconnected (Google expired or revoked access). Run: npm run gmail:connect' : e.message); });
  const auth = {headers: {authorization: `Bearer ${tok.access_token}`}};
  const q = `after:${Math.floor(sinceMs / 1000) - 60}${opts.from?.length ? ` {${opts.from.map(d => `from:${d}`).join(' ')}}` : ''}`;
  const list = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=10&q=${encodeURIComponent(q)}`, auth);
  const out: Mail[] = [];
  for (const {id} of list.messages || []) {
    const m = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, auth);
    const all = (n: string): string[] => (m.payload?.headers || []).filter((x: any) => x.name.toLowerCase() === n).map((x: any) => x.value);
    const h = (n: string) => all(n)[0] || '';
    // Two From headers are joined, so mailbox() refuses them, rather than trusting the first.
    out.push({id, to: all('to').join(', '), from: all('from').join(', '), subject: h('subject'), text: part(m.payload, 'text/plain'), html: part(m.payload, 'text/html'), date: Number(m.internalDate)});
  }
  return out.filter(m => m.date >= sinceMs - 60000).sort((a, b) => b.date - a.date);
}

export function accounts(app: FastifyInstance, store: Store, deps: {keychain?: typeof keychain; keychainSet?: typeof keychainSet; mail?: typeof recentMail; now?: () => number} = {}) {
  const db = store.db, mail = deps.mail || recentMail, clock = deps.now || Date.now;
  const kc = (service: string) => { try { return (deps.keychain || keychainItem)(service); } catch { throw keychainFail(); } };
  const kcEmail = (service: string) => { try { return kc(service)?.account || ''; } catch { return ''; } };
  const kcSet = (service: string, account: string, secret: string) => { try { (deps.keychainSet || keychainSet)(service, account, secret); } catch { throw keychainFail(); } };
  // Every stop has a code for the panel and words for the owner. Set per route: Studio's own error reply has no code.
  const stop = (statusCode: number, code: string, message: string): never => { throw Object.assign(new Error(message), {statusCode, body: {code}}); };
  const errorHandler = (e: any, _req: unknown, reply: any) => reply.code(e.validation ? 400 : e.statusCode || 400).send({error: e.message, ...e.body});
  const host = (v: unknown) => { const h = String(v || '').toLowerCase(); return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) ? h : stop(400, 'bad_host', 'A site host is required.'); };
  const fromExtension = (req: any) => { if (!String(req.headers.origin || '').startsWith('chrome-extension://')) stop(403, 'extension_only', 'Only the paired extension can use the sign-in details.'); };

  // The account a request is about: its key (null when several employers share the host and nothing says which).
  const page = (url: unknown, hosts: string[]) => { if (url === undefined) return undefined;
    const u = URL.canParse(String(url)) ? new URL(String(url)) : null;
    return u?.protocol === 'https:' && hosts.includes(u.hostname) ? u.href : stop(400, 'bad_url', "The page's address isn't an HTTPS page on that site."); };
  const site = (b: any): {h: string; key: string | null} => {
    const h = host(b.host), key = accountKey(h, page(b.url, [h]));
    return {h, key: !sharedHost(h) ? key : key === h ? null : oldTenant(h) === key.slice(h.length + 1) ? h : key};
  };
  // Before this, every employer on a shared host had one record, under the host. It stays there, with its password, and
  // is used only for the employer it was made for: the only one named by every sign-in email it used (the sender's own
  // address, kept with mail_receipts) and by every Fill on that host. No such email, or any sign of another employer or
  // of none, and it is nobody's. Only what was there when 032 was applied counts, so the answer never changes.
  const oldTenant = (h: string): string | null => {
    if (!facts(h).exists_at) return null;
    const at = db.prepare("SELECT applied_at FROM schema_migrations WHERE name='032-account-intents.sql'").pluck().get() as number;
    const mails = db.prepare('SELECT m.from_addr FROM verification_uses v LEFT JOIN mail_receipts m ON m.message_id=v.message_id WHERE v.host=? AND v.used_at<=?').pluck().all(h, at) as (string | null)[];
    const fills = db.prepare("SELECT json_extract(details_json,'$.url') FROM job_events WHERE kind IN ('autofill','fill_stopped') AND created_at<=? AND json_extract(details_json,'$.url') LIKE ?").pluck().all(at, `https://${h}/%`) as string[];
    const named = new Set([...mails.map(from => from && tenantOfMail(from)), ...fills.map(url => URL.canParse(url) ? accountTenant(new URL(url)) : null)]);
    return mails.length && named.size === 1 ? [...named][0] || null : null;
  };
  const known = (b: any) => { const {h, key} = site(b); return {h, key: key ?? stop(409, 'employer_unknown', NO_EMPLOYER(h))}; };
  const record = (key: string) => db.prepare('SELECT email,state,note,created_at createdAt,updated_at updatedAt FROM ats_accounts WHERE host=?').get(key) as AccountRecord | undefined;
  // What Studio knows about it. A row an older server wrote has no facts yet: its state gives them.
  const facts = (key: string): Facts => { const r = record(key), at = r && WORKED.includes(r.state) ? r.createdAt : null;
    const f = db.prepare('SELECT * FROM account_intents WHERE account_key=?').get(key) as Facts | undefined;
    return f ? {...f, exists_at: f.exists_at ?? at} : {exists_at: at, worked_at: at}; };
  const save = (key: string, h: string, f: Facts) => { const cols = Object.keys(NO_FACTS) as (keyof Facts)[], all = {...NO_FACTS, ...f};
    db.prepare(`INSERT OR REPLACE INTO account_intents (account_key,host,${cols}) VALUES (?,?,${cols.map(() => '?')})`).run(key, h, ...cols.map(c => all[c])); };
  // Names one create or sign-in try, so only the run that made it can report on it: never the same time twice.
  const stamp = (f: Facts) => Math.max(clock(), (f.requested_at ?? 0) + 1, (f.tried_at ?? 0) + 1);

  // What the side panel shows. account: one is known to exist there (never only that a run stopped); record: how the
  // last run ended; requestedAt: the latest create still waiting for its outcome, for finding its email.
  app.get('/api/v1/extension/account', {errorHandler}, async req => {
    if (beta()) return {off: true, configured: false, account: false, gmail: false};
    const {key} = site(req.query), c = kc(ATS_SERVICE), f: Facts = key ? facts(key) : {};
    return {configured: !!c, email: c?.account || null, gmail: !!kc(GMAIL_SERVICE), key, account: !!f.exists_at,
      refused: !!f.refused_at, requestedAt: f.requested_at ?? null, record: key && record(key) || null};
  });
  // Every site with an account: where to change the shared password if one of them leaks.
  app.get('/api/v1/accounts', async () => ({accounts: db.prepare('SELECT host,email,state,note,created_at createdAt,updated_at updatedAt FROM ats_accounts ORDER BY updated_at DESC').all()}));
  // The login itself goes only to the paired extension (token checked in api.ts), by POST, for one site.
  // create: this site's own password, made and saved the first time and never again. signIn: a password known (or, after
  // a create whose outcome was lost, likely) to work there, and one try at a time. existing: the site says the account is
  // already there. That voids the create this run just pressed (requestedAt names it), which was refused, so only an
  // older one counts.
  // With neither (the panel before want), a known account signs in and any other creates.
  app.post('/api/v1/extension/account/login', {errorHandler, schema: {body: {type: 'object', additionalProperties: false, required: ['host'], properties: {
    ...where, existing: {type: 'boolean'}, rules: {type: 'object', additionalProperties: false, properties: {min: {type: 'integer', minimum: 1, maximum: 64}, max: {type: 'integer', minimum: 8, maximum: 1000}, symbols: {type: 'string', maxLength: 40, pattern: '^[^A-Za-z0-9\\s]*$'}}}, want: {enum: ['signIn', 'create']}, requestedAt: {type: 'integer'}}}}}, async req => {
    fromExtension(req);
    const b = req.body as any, {h, key} = known(b), service = siteService(key), now = clock(), f = facts(key), creating = (f.lease_until ?? 0) > now;
    // What the site said is saved before Keychain is read: a locked Keychain must not lose that the account exists, or
    // that this create was refused (its password would be tried later).
    if (b.existing) { f.exists_at ??= now; if (creating || b.requestedAt === f.requested_at) f.requested_at = f.lease_until = null; save(key, h, f); }
    const c = kc(ATS_SERVICE);
    if (!c) return stop(409, 'not_configured', `No login saved. In Terminal: security add-generic-password -U -s ${ATS_SERVICE} -a <email> -w`);
    // No await from here on, so two requests can't both find no password, or both be given a try.
    const own = kc(service);
    if (!b.existing && (b.want || (f.exists_at ? 'signIn' : 'create')) === 'create') {
      if (f.exists_at) return stop(409, 'account_exists', `You already have an account on ${h}: sign in instead.`);
      if (creating) return stop(409, 'create_in_progress', BUSY(h));
      const rules = (b.rules || {}) as PasswordRules;
      if (rules.min && rules.max && rules.min > rules.max) return stop(409, 'password_rules', `The password rules on ${h} don't add up, so no password was made. Create the account on the page yourself, then press Fill.`);
      // A saved password is never changed to fit: it may be the real one.
      if (own && !passwordFits(own.secret, rules)) return stop(409, 'password_rules', `The password saved for ${h} doesn't fit what its page asks for now, and Studio never changes a saved one. Create the account on the page yourself, then press Fill.`);
      const password = own?.secret ?? newPassword(undefined, rules);
      if (!own) kcSet(service, c.account, password);
      save(key, h, {...f, handed_at: now});
      return {email: own?.account ?? c.account, password, ...names()}; // always the email that password was saved with
    }
    if (f.tried_at && now - f.tried_at < ONE_TRY) return stop(409, 'signin_tried', `Studio already tried to sign in to ${h} in the last few minutes, and a second try could lock the account. Sign in on the page yourself, or wait 5 minutes and press Fill.`);
    // An unattended run is going: it never retries a login the site refused. Your own pressed Fill may, once.
    if (f.refused_at && db.prepare("SELECT 1 FROM auto_apply WHERE state='running' AND lease_until>?").get(now)) return stop(409, 'login_refused', `${h} refused the saved login before, so no automatic run tries it again. Sign in on the page yourself, then press Fill.`);
    const pressed = f.earlier_at || f.requested_at && !creating;
    const password = own ? (f.worked_at || pressed) && own.secret
      : f.worked_at && f.worked_at < OWN_PASSWORDS && WORKDAY.test(h) && c.secret;
    if (!password) return stop(409, 'account_unknown', UNKNOWN(h, own && service));
    const requestedAt = stamp(f); save(key, h, {...f, handed_at: now, tried_at: requestedAt});
    return {email: own?.account ?? c.account, password, requestedAt, ...names()};
  });
  // "Create started", saved before the press, so a crash after it can't lose whose account it is. The password must be
  // saved first. Only one run at a time may create; requestedAt names this create (for its event, and to find its email).
  app.post('/api/v1/extension/account/intent', {errorHandler, schema: {body: {type: 'object', additionalProperties: false, required: ['host', 'url'], properties: {
    ...where, jobId: {type: 'string', maxLength: 64}}}}}, async req => {
    fromExtension(req);
    const b = req.body as any, {h, key} = known(b), own = kc(siteService(key)), f = facts(key), now = clock();
    if (f.exists_at) return stop(409, 'account_exists', `You already have an account on ${h}: sign in instead.`);
    if (!own) return stop(409, 'password_missing', `No password is saved for ${h} yet, so Create isn't pressed. Press Fill again.`);
    if ((f.lease_until ?? 0) > now) return stop(409, 'create_in_progress', BUSY(h));
    const requestedAt = stamp(f);
    save(key, h, {...f, requested_at: requestedAt, earlier_at: f.earlier_at ?? f.requested_at, lease_until: requestedAt + CREATE_LEASE, job_id: store.job(b.jobId || '') ? b.jobId : null});
    return {ok: true, requestedAt};
  });
  // How a run ended. requestedAt: the create (from intent) or the sign-in try (from login) this is about, which only that
  // run knows. pressed false: it stopped before pressing anything, so it wasn't a create or a try. refused: the site
  // refused the login (the panel before this flag said so in its note).
  app.post('/api/v1/extension/account/event', {errorHandler, schema: {body: {type: 'object', additionalProperties: false, required: ['host', 'state'], properties: {
    ...where, state: {enum: [...WORKED, 'needs_you', 'failed']}, note: {type: 'string', maxLength: 300},
    requestedAt: {type: 'integer'}, pressed: {type: 'boolean'}, refused: {type: 'boolean'}}}}}, async req => {
    const b = req.body as any, {h, key} = known(b), now = clock(), f = facts(key);
    // Only the email shown with the account: a Keychain that locked meanwhile must not lose how the run ended.
    let email = ''; try { email = kc(ATS_SERVICE)?.account || ''; } catch { /* shown blank */ }
    if (WORKED.includes(b.state)) {
      // It exists. The saved password worked only if this is the outcome of a create or sign-in whose press this run
      // reports: one only handed over may never have been used (you may have made the account yourself, with another).
      // Without that, an earlier create that may have been pressed is kept, for one sign-in try later.
      const pressed = b.pressed !== false && !!f.handed_at && (b.pressed === true || !!b.requestedAt && [f.requested_at, f.tried_at].includes(b.requestedAt));
      if (b.pressed === false && b.requestedAt === f.requested_at) f.requested_at = null;
      Object.assign(f, {exists_at: f.exists_at ?? now, worked_at: f.worked_at ?? (pressed ? now : null), lease_until: null, tried_at: null, refused_at: null});
      if (f.worked_at) f.earlier_at = null;
      if (f.worked_at && ['verified', 'signed_in'].includes(b.state)) f.requested_at = null;
    } else {
      if (b.requestedAt && b.requestedAt === f.requested_at) { f.lease_until = null; if (b.pressed === false) f.requested_at = null; }
      if (f.tried_at && now - f.tried_at < ONE_TRY && (b.refused || /^(Wrong password|An account already exists with a password)/.test(b.note || ''))) {
        f.refused_at = now;
        // It never worked, so the create it was based on wasn't this account's.
        if (!f.worked_at) f.earlier_at = f.requested_at = null;
      } else if (b.requestedAt && b.requestedAt === f.tried_at && b.pressed === false) f.tried_at = null;
    }
    db.transaction(() => {
      save(key, h, f);
      db.prepare(`INSERT INTO ats_accounts (host,email,state,note,created_at,updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(host) DO UPDATE SET state=excluded.state, note=excluded.note, updated_at=excluded.updated_at`).run(key, email, b.state, b.note || null, now, now);
    })();
    return {ok: true};
  });
  const used = db.prepare('INSERT OR IGNORE INTO verification_uses (message_id,host,used_at) VALUES (?,?,?)');
  // Taken in one statement, so two requests can't both get it. False: another run has it.
  const claim = (id: string, h: string, now: number) => db.prepare(`INSERT INTO verification_claims (message_id,host,until) VALUES (?,?,?)
    ON CONFLICT(message_id) DO UPDATE SET host=excluded.host, until=excluded.until WHERE until<=?`).run(id, h, now + CODE_CLAIM, now).changes > 0;
  // The newest code or link this site emailed since `since` (ms; the create's requestedAt is best). Mail is only read:
  // never sent, moved or marked.
  // url: the page's address, or the frame's. frameHost: the frame holding the code box when it isn't the page (an
  // embedded form). length: how many boxes it has. want: which of the two this page needs.
  // jobId: the application this is for, so a shared platform's mail for another employer is never used. Each email is
  // used once (its message id is kept, never the code); password-reset mail is skipped.
  // With want, the email is only taken for this run, for a few minutes: account/code/used says it was entered, right or
  // wrong, and then it's never given again. A panel without want never says so: there, given is used.
  app.post('/api/v1/extension/account/code', {errorHandler, schema: {body: {type: 'object', additionalProperties: false, required: ['host', 'since'], properties: {
    ...where, frameHost: where.host, since: {type: 'number'}, length: {type: 'integer', minimum: 4, maximum: 12},
    jobId: {type: 'string', maxLength: 64}, want: {enum: ['code', 'link']}}}}}, async req => {
    fromExtension(req);
    const b = req.body as any, hosts = [host(b.host), ...(b.frameHost && b.frameHost !== b.host ? [host(b.frameHost)] : [])];
    const url = page(b.url, hosts), company = b.jobId ? store.job(b.jobId)?.company : undefined;
    // Sent to you: the account's email, or the one your applications give. An address list that names neither is somebody
    // else's code (a forwarded or shared inbox); mail that shows no address is judged by the rest, as before.
    const mine = new Set([kcEmail(ATS_SERVICE), record(accountKey(hosts[0], url))?.email, applicantEmail()].filter(Boolean).map(e => plainAddress(e!)));
    const toMe = (m: Mail) => { const to = (m.to || '').match(/[^\s<>,;"]+@[^\s<>,;"]+/g); return !to || !mine.size || to.some(a => mine.has(plainAddress(a))); };
    let unclear = 0; const newer = new Set<string>();
    for (const m of [...await mail(b.since, {from: sendersOf(hosts, url)})].sort((x, y) => y.date - x.date)) {
      if (m.date < b.since || !toMe(m) || RESET.test(m.subject) || RESET_TEXT.test(textOnly(m))) continue;
      const hit = codeFrom(m, hosts, b.length, {url, want: b.want}); if (!hit) continue;
      const about = aboutSite(m, hosts, company, url), kind = Object.keys(hit)[0], now = clock();
      const gone = m.id && db.prepare('SELECT 1 FROM verification_uses WHERE message_id=?').get(m.id);
      if (about === 'unclear' && !gone) unclear++;
      // Once the newest one is used or another run has it, an older one was replaced by it: never tried instead.
      if (about !== 'yes' || newer.has(kind)) continue;
      if (gone || m.id && !claim(m.id, hosts[0], now)) { newer.add(kind); continue; }
      if (m.id && !b.want) used.run(m.id, hosts[0], now);
      return {...hit, id: m.id ?? null, subject: m.subject, from: m.from};
    }
    return unclear ? {ambiguous: true, count: unclear} : {none: true};
  });
  // The page took that code, or its link was opened. Say so whether or not the site accepted it.
  app.post('/api/v1/extension/account/code/used', {errorHandler, schema: {body: {type: 'object', additionalProperties: false, required: ['id'], properties: {id: {type: 'string', maxLength: 128}}}}}, async req => {
    fromExtension(req);
    const {id} = req.body as {id: string}, given = db.prepare('SELECT host FROM verification_claims WHERE message_id=?').get(id) as {host: string} | undefined;
    if (!given) return stop(404, 'code_unknown', "That email wasn't given to this extension.");
    used.run(id, given.host, clock());
    return {ok: true};
  });
  // Where an activation link ended up after its redirects: still this employer's site, over HTTPS. url: where it ended up.
  // siteUrl: the sign-in page's own address, needed where employers share the host.
  app.post('/api/v1/extension/account/link-check', {errorHandler, schema: {body: {type: 'object', additionalProperties: false, required: ['host', 'url'], properties: {...where, siteUrl: where.url}}}}, async req => {
    fromExtension(req);
    const b = req.body as any, hosts = [host(b.host)], siteUrl = page(b.siteUrl, hosts);
    return {ok: URL.canParse(b.url) && linkOk(new URL(b.url), hosts, siteUrl)};
  });
}
