// Optional email finder (Hunter). Off until you save a Hunter API key in Keychain:
//   security add-generic-password -U -s jobsearch-studio-app.hunter -a hunter -w
// For one person you added (a real name at a real company), it asks Hunter for their work email at the company's
// domain and verifies it. Only "valid" counts as confirmed; accept-all, webmail or unknown stay unverified, with where
// the address came from in the person's notes. Never used to find new people, never run in bulk.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {keychain} from './accounts.ts';
import {ROLE_MAILBOX} from './outreach.ts';
import {norm} from './answers.ts';

export const HUNTER_SERVICE = 'jobsearch-studio-app.hunter';
type Get = (url: string) => Promise<any>;
const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
const http: Get = async url => { const r = await fetch(url, {signal: AbortSignal.timeout(20000)}); const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.errors?.[0]?.details || `Hunter ${r.status}`), {statusCode: r.status === 429 ? 429 : 502}); return d; };
const ATS = /(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|myworkdayjobs\.com|myworkdaysite\.com|workday\.com|icims\.com|smartrecruiters\.com|kula\.ai|linkedin\.com|indeed\.com|jobvite\.com)$/i;

// The company's own domain: from its brief's site pages, else a non-ATS job link.
export function companyDomain(store: Store, c: any) {
  const b = store.db.prepare('SELECT sources_json FROM company_briefs WHERE company_key=?').get(c.company_key) as any;
  const target = store.db.prepare('SELECT details_json FROM targets WHERE company_key=?').get(c.company_key) as any;
  const site = JSON.parse(target?.details_json || '{}').website;
  const pages = b ? JSON.parse(b.sources_json).filter((s:any)=>s.kind==='site' && s.text).map((s:any)=>s.url) : [];
  const hosts = [site, ...pages, c.job_id && store.job(c.job_id)?.url]
    .filter(url=>url && URL.canParse(url)).map(url=>new URL(url).hostname);
  return hosts.map(h=>h.replace(/^(www|careers|jobs|job|apply)\./, ''))
    .find(h=>/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(h) && !ATS.test(h)) || null;
}

// One lookup for one person: their work email at the company's domain, verified. POST /contacts/:id/find-email and
// the overnight preparation (startup-prep.ts, within its monthly cap).
export async function findEmail(store: Store, cid: string, o: {get: Get; key: () => string | null; domain?: string; onlyValid?: boolean; now?: number}) {
  const db = store.db;
  const k = o.key() || fail(`No Hunter key saved. In Terminal: security add-generic-password -U -s ${HUNTER_SERVICE} -a hunter -w`, 409);
  const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(cid) as any || fail('Person not found.', 404);
  if (c.do_not_contact) fail(`${c.name} is marked Do not contact.`, 409);
  const domain = String(o.domain || companyDomain(store, c) || '').toLowerCase().trim();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) || ATS.test(domain)) fail(`Which domain does ${c.name}'s company use for email? Type it (e.g. acme.com).`, 422);
  // With their LinkedIn link Hunter can search by that profile; otherwise by name at the company's domain.
  const handle = /linkedin\.com\/in\/([^/?#]+)/i.exec(c.profile_url || '')?.[1], [first, ...rest] = c.name.trim().split(/\s+/);
  if (!handle && !rest.length) fail('Hunter needs a first and last name, or their LinkedIn link.', 422);
  // A saved lookup answers first: the same person at the same domain costs no credit for 6 months when found,
  // 2 months when Hunter had nothing, and doesn't count against the month's automatic lookups.
  const key = `${domain}|${handle ? `li:${handle.toLowerCase()}` : norm(c.name)}`, now = o.now ?? Date.now();
  const saved = db.prepare('SELECT * FROM hunter_lookups WHERE query_key=?').get(key) as any;
  const fresh = saved && now - saved.at < (saved.email ? 180 : 60) * 86_400_000;
  let f: any, v: any;
  if (fresh) { f = saved.email ? {email: saved.email, score: saved.score} : null; v = {status: saved.verification}; }
  else {
    f = (await o.get(`https://api.hunter.io/v2/email-finder?${new URLSearchParams({domain, ...(handle ? {linkedin_handle: handle} : {first_name: first, last_name: rest.join(' ')}), api_key: k})}`)).data;
    v = f?.email && !ROLE_MAILBOX.test(f.email) ? (await o.get(`https://api.hunter.io/v2/email-verifier?${new URLSearchParams({email: f.email, api_key: k})}`)).data || {} : {};
    db.prepare(`INSERT INTO hunter_lookups (query_key,domain,who,email,score,verification,at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(query_key) DO UPDATE SET email=excluded.email, score=excluded.score, verification=excluded.verification, at=excluded.at`)
      .run(key, domain, c.name, f?.email || null, f?.score ?? null, v.status || null, now);
  }
  const was = fresh ? ` (saved lookup from ${new Date(saved.at).toISOString().slice(0, 10)}, no credit used)` : '';
  if (!f?.email) return {found: false, domain, cached: !!fresh, ...(fresh ? {note: `Hunter found no email for ${c.name} at ${domain}${was}`} : {})};
  if (ROLE_MAILBOX.test(f.email)) return {found: false, domain, cached: !!fresh, note: `Hunter offered ${f.email}, a shared mailbox: not saved${was}`};
  const status = v.status === 'valid' ? 'confirmed' : 'unverified';
  // Studio's own lookups (overnight, owner's hybrid decision) keep only a valid address; your button keeps any.
  if (o.onlyValid && status !== 'confirmed') return {found: false, domain, cached: !!fresh, note: `Hunter offered ${f.email}, verification ${v.status || 'unknown'}: not kept${was}`};
  const note = `Email from Hunter (${new Date().toISOString().slice(0, 10)}): score ${f.score ?? '?'}, verification ${v.status || 'unknown'}${v.status === 'accept_all' ? ' (the domain accepts any address, so it may not be real)' : ''}.`;
  db.prepare('UPDATE contacts SET email=coalesce(email, ?), email_status=CASE WHEN email IS NULL THEN ? ELSE email_status END, notes=trim(coalesce(notes, \'\') || char(10) || ?) WHERE id=?').run(f.email, status, note, c.id);
  return {found: true, email: f.email, verification: v.status || 'unknown', status, kept: !c.email, domain, cached: !!fresh, ...(fresh ? {note: `Found ${f.email}${was}`} : {})};
}

export const hunterKey = () => keychain(HUNTER_SERVICE)?.secret || null;
export const hunterGet: Get = url => http(url);
export function finderRoutes(app: FastifyInstance, store: Store, deps: {get?: Get; key?: () => string | null} = {}) {
  const get = deps.get || http, key = deps.key || (() => keychain(HUNTER_SERVICE)?.secret || null);
  app.post('/api/v1/contacts/:id/find-email', {schema: {body: {type: 'object', additionalProperties: false, properties: {domain: {type: 'string', maxLength: 253}}}}}, async req =>
    findEmail(store, (req.params as any).id, {get, key, domain: (req.body as any).domain}));
}
