// Job-alert emails (docs/JOB-COLLECTION.md phase 6; owner's OK to read them, read-only). Every 15 minutes the
// last two days of Gmail are listed for alert emails: an employer career site's "New jobs posted from …" (SAP
// SuccessFactors' jobs2web), "jobs that match your profile", and LinkedIn, Indeed, Glassdoor or Handshake alerts if you
// turn them on. Each alert is read once. Its job links whose title fits you are imported like links you paste. Links
// that only open on LinkedIn, Indeed, Glassdoor or a career site's tracking redirect can't be imported (Studio doesn't
// fetch those sites), so they're counted, not followed. Nothing is ever sent, marked read or changed in Gmail.
import type {Store} from './store.ts';
import {keychain, GMAIL_SERVICE} from './accounts.ts';
import {textOf} from './mail.ts';
import {canonicalUrl} from './importers.ts';
import {NOT_NEW_GRAD} from './lists.ts';
import {family} from './classify.ts';

type Get = (url: string, init?: RequestInit) => Promise<any>;
const http: Get = async (url, init) => { const r = await fetch(url, {...init, signal: AbortSignal.timeout(20000)}); const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error_description || d.error?.message || `Gmail returned HTTP ${r.status}.`); return d; };

export const ALERT_QUERY = 'newer_than:2d {subject:"new jobs" subject:"job alert" subject:"jobs for you" subject:"jobs matching" subject:"match your profile" subject:"recommended jobs" subject:"jobs you may" ' +
  'from:jobalerts-noreply@linkedin.com from:jobs-noreply@linkedin.com from:alert@indeed.com from:jobalert.indeed.com from:noreply@glassdoor.com from:joinhandshake.com from:jobs2web.com}';
// Sites whose links Studio can't import: they need a sign-in, block automated reads, or LinkedIn (AGENTS.md).
const CLOSED = /(^|\.)(linkedin\.com|indeed\.com|glassdoor\.com|joinhandshake\.com|eightfold\.ai|ziprecruiter\.com)$/i;
// A link to one posting rather than a list, settings or a tracking hop.
const POSTING = /\/(job|jobs|careers?\/job|positions?|opening|requisition)s?\/|[?&](gh_jid|jobid|job_id)=|myworkdayjobs\.com\/.+\/job\/|(greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com)\//i;
const STRIP = /^(from|refid|eid|source|src|utm_.*|ref|trk|clientid|lang)$/i;

// The job links in one alert: [title shown, link]. A title like "QA Test Analyst I - Santa Clara, CA" keeps its place.
export function alertLinks(html: string) {
  const out: {title: string; url: string}[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = m[2].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, ' ').trim();
    let u: URL; try { u = new URL(m[1].replace(/&amp;/g, '&')); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || title.length < 4 || /^(apply|view|see|manage|unsubscribe|email settings)\b/i.test(title)) continue;
    for (const k of [...u.searchParams.keys()]) if (STRIP.test(k)) u.searchParams.delete(k);
    out.push({title, url: u.href});
  }
  return out;
}

// What to do with each link: import it (a posting on a site Studio reads, with a title that fits), or count it.
export function sortAlert(links: {title: string; url: string}[]) {
  const take: {title: string; url: string}[] = []; let closed = 0, other = 0;
  for (const l of links) {
    const host = new URL(l.url).hostname, title = l.title.replace(/\s+-\s+[^-]*,\s*[A-Z]{2}\b.*$/, '');
    if (CLOSED.test(host)) { if (POSTING.test(l.url)) closed++; continue; }
    if (!POSTING.test(l.url)) continue;
    if (family(title) === 'other' || NOT_NEW_GRAD.test(title)) { other++; continue; }
    let url: string; try { url = canonicalUrl(l.url); } catch { continue; }
    if (!take.some(t => t.url === url)) take.push({title, url});
  }
  return {take, closed, other};
}

const KEY = 'job_alerts';
type State = {seen: string[]; at?: number; emails?: number; imported?: number; closed?: number; error?: string};
export const alertState = (store: Store): State => { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(KEY) as {v: string} | undefined; return r ? JSON.parse(r.v) : {seen: []}; };
const save = (store: Store, s: State) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(KEY, JSON.stringify(s));

export async function scanAlerts(store: Store, opts: {get?: Get; creds?: {account: string; secret: string} | null; now?: number} = {}) {
  const get = opts.get || http, now = opts.now ?? Date.now(), state = alertState(store), seen = new Set(state.seen);
  const c = opts.creds === undefined ? keychain(GMAIL_SERVICE) : opts.creds;
  if (!c) { save(store, {...state, at: now, error: 'Gmail is not connected. Run: npm run gmail:connect'}); return {emails: 0, imported: 0}; }
  try {
    const {clientId, clientSecret, refreshToken} = JSON.parse(c.secret);
    const tok = await get('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token'}).toString()});
    const auth = {headers: {authorization: `Bearer ${tok.access_token}`}};
    const list = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=50&q=${encodeURIComponent(ALERT_QUERY)}`, auth);
    let emails = 0, imported = 0, closed = 0;
    for (const {id} of (list.messages || []) as {id: string}[]) {
      if (seen.has(id)) continue;
      const m = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, auth);
      const html = htmlOf(m.payload) || textOf(m.payload).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>');
      const r = sortAlert(alertLinks(html)); emails++; closed += r.closed;
      for (const t of r.take) {
        if (store.db.prepare("SELECT 1 FROM tasks WHERE kind='import' AND input_key=?").get(t.url)) continue;
        store.enqueue('import', 'alerts', t.url, {url: t.url}); imported++;
      }
      seen.add(id);
    }
    save(store, {seen: [...seen].slice(-500), at: now, emails: (state.emails || 0) + emails, imported: (state.imported || 0) + imported, closed: (state.closed || 0) + closed});
    return {emails, imported, closed};
  } catch (e) { save(store, {...state, at: now, error: (e as Error).message}); return {emails: 0, imported: 0, error: (e as Error).message}; }
}

const htmlOf = (p: any): string => p?.mimeType === 'text/html' && p.body?.data ? Buffer.from(p.body.data, 'base64url').toString('utf8') : (p?.parts || []).map(htmlOf).join('');
