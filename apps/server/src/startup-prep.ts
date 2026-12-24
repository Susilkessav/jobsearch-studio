// Startups prepared before you look (docs/STARTUPS.md phases 4 and 5).
// Phase 4, addresses already in hand: a personal address written in a hiring post or a lead's signal becomes a person
// on People, linked to the company (and the post's job). Never a shared mailbox, never an address not in the text.
// Phase 5, overnight: tomorrow's startups (what's left on today's list, then the pool's best, the daily minimum plus
// two spares) each get, one at a time and behind your own model work: the addresses on their own site (home, about,
// team, contact), a company brief when there is none or it's over 60 days old, and a draft to the person the playbook
// names. Nothing is sent, and no job is Prepared: Prepare counts as your Apply (AGENTS.md), so that stays your press.
import type {Store} from './store.ts';
import {inYourPlaces} from './store.ts';
import {EMAIL} from './posts.ts';
import {ROLE_MAILBOX, addPerson, draftMessage, realHeadline, sharedInboxOk, type DraftAsk} from './outreach.ts';
import {companyKey} from './briefs.ts';
import {companyDomain, findEmail, hunterGet, hunterKey} from './finder.ts';
import {buildCompanyBrief} from './briefs.ts';
import {ycSite} from './careers.ts';
import {background} from './model-queue.ts';
import {safeFetch} from './fetch.ts';
import {dayOf, dueFollowups, perDay, portfolioSource, startups, type Startup} from './startups.ts';
import {bareUrl} from './names.ts';
import {kbJson} from './studio.ts';

const H = 3_600_000, DAY = 24 * H;
type Get = (url: string) => Promise<{body: string; url?: string}>;
type Brief = (store: Store, company: string, job: any, lead: any) => Promise<unknown>;

// "yuvraj.singh@x.com" → "Yuvraj Singh"; an address that isn't a name stays the address.
export function nameFromEmail(email: string) {
  const parts = email.split('@')[0].split(/[._-]+/);
  return parts.length <= 3 && parts.every(p => /^[a-z]{2,15}$/i.test(p)) ? parts.map(p => p[0].toUpperCase() + p.slice(1).toLowerCase()).join(' ') : email;
}
// A startup's shared inbox, when the rule allows it (outreach.ts sharedInboxOk): one person named for the team.
const tryShared = (store: Store, company: string, email: string, source: 'post' | 'site') =>
  sharedInboxOk(store, email, companyKey(company)) ? tryAdd(store, {company, name: `${company} team (${email.split('@')[0]}@)`, role: 'Shared inbox', email, relationship: 'public', source}) : 0;
const tryAdd = (store: Store, p: Parameters<typeof addPerson>[1]) => { try { return addPerson(store, p).merged ? 0 : 1; } catch { return 0; } };

// Phase 4. The post's author is the person only when the address looks like theirs ("Jane Roe" and jane@…): an address
// a recruiter gave for someone else is that someone, named from the address.
function rememberSite(store: Store, company: string, text: string) {
  const key = companyKey(company);
  if (!key || detailsOf(store, key).website) return;
  for (const link of String(text || '').match(/https?:\/\/[^\s<>"']+/gi) || []) {
    if (!URL.canParse(link)) continue;
    const u = new URL(link), host = u.hostname.replace(/^www\./, '');
    // A hiring post can also link to a recruiter, a form or an unrelated portfolio.
    if (u.username || u.password || u.port || !host.includes('.') || /workday|linkedin|greenhouse|lever\.co|ashbyhq|ycombinator|twitter|bsky|github|^x\.com$/.test(host)) continue;
    const [brand,...suffix] = host.split('.');
    if (!/^[a-z]{2,}$/i.test(suffix.at(-1) || '') || suffix.length > 2 ||
      (suffix.length === 2 && !/^(co|com|org|net)$/.test(suffix[0]))) continue;
    if (companyKey(brand).replaceAll(' ','') !== key.replaceAll(' ','')) continue;
    saveDetails(store, key, {website: u.origin});
    break;
  }
}

export function peopleInHand(store: Store) {
  const db = store.db; let added = 0;
  for (const p of db.prepare("SELECT author, headline, profile_url, text, details_json FROM hiring_posts WHERE status='hiring'").all() as any[]) {
    const d = JSON.parse(p.details_json || '{}'), email = typeof d.email === 'string' && p.text.includes(d.email) ? d.email : null;
    if (d.company && !d.noSponsorship && inYourPlaces({location:d.location,description:p.text})) rememberSite(store, d.company, p.text);
    if (!email || !d.company || d.noSponsorship || !inYourPlaces({location: d.location, description: p.text})) continue;
    if (ROLE_MAILBOX.test(email)) { added += tryShared(store, d.company, email, 'post'); continue; }
    const local = email.split('@')[0].toLowerCase(), author = String(p.author || '').trim();
    const theirs = !!author && author.toLowerCase().split(/\s+/).some((w: string) => w.length >= 3 && local.includes(w.replace(/[^a-z]/g, '')));
    const profile = theirs && /^https:\/\/(www\.)?linkedin\.com\/in\//i.test(p.profile_url || '') ? p.profile_url : null;
    added += tryAdd(store, {company: d.company, name: theirs ? author : nameFromEmail(email), role: theirs ? realHeadline(p.headline) || null : null, email, profileUrl: profile,
      relationship: 'public', jobId: d.jobId && store.job(d.jobId) ? d.jobId : null, source: 'post'});
  }
  for (const g of db.prepare("SELECT company, signal_text FROM targets WHERE status<>'skip' AND signal_text LIKE '%@%'").all() as any[])
    for (const m of String(g.signal_text).matchAll(new RegExp(EMAIL.source, 'g'))) {
      const email = m[0].replace(/\.+$/, ''); if (ROLE_MAILBOX.test(email)) { added += tryShared(store, g.company, email, 'post'); continue; }
      added += tryAdd(store, {company: g.company, name: nameFromEmail(email), email, relationship: 'public', source: 'post'});
    }
  for (const g of db.prepare("SELECT company, signal_text FROM targets WHERE status<>'skip' AND signal_text LIKE '%http%'").all() as any[])
    rememberSite(store, g.company, g.signal_text);
  return {added};
}

// Addresses on the company's own site, on its own domain: a page they publish to be contacted.
export async function siteAddresses(store: Store, company: string, site: string, get: Get) {
  const root = new URL(site), host = root.hostname.replace(/^www\./, ''); let added = 0;
  for (const path of ['/', '/about', '/team', '/contact', '/careers', '/jobs', '/founders', '/people']) {
    const page = await get(new URL(path, root).href).catch((e: Error) => { if (/429|503/.test(e.message)) throw e; return null; }); if (!page) continue;
    if (page.url && new URL(page.url, root).hostname.replace(/^www\./, '') !== host) continue;
    const decoded = page.body.replace(/&#(x[\da-f]+|\d+);/gi, (_, n) => String.fromCharCode(Number(n.replace(/^x/i, '0x'))))
      .replace(/&commat;/gi, '@').replace(/&period;/gi, '.')
      .replace(/mailto:([^"'?<>\s]+)/gi, (_, address) => {
        try { return ' ' + decodeURIComponent(address).replace(/\[(at|dot)\]/gi, (x: string) => /at/i.test(x) ? '@' : '.'); }
        catch { return ''; }
      });
    for (const m of decoded.matchAll(new RegExp(EMAIL.source, 'g'))) {
      const email = m[0].replace(/\.+$/, '').toLowerCase(), domain = email.split('@')[1];
      if (!(domain === host || domain.endsWith(`.${host}`))) continue;
      if (ROLE_MAILBOX.test(email)) { added += tryShared(store, company, email, 'site'); continue; }
      added += tryAdd(store, {company, name: nameFromEmail(email), email, relationship: 'public', source: 'site'});
    }
  }
  return added;
}

// The founders on a startup's YC page (1,216 of 1,647 leads are YC companies, and reading their own sites for
// printed addresses had found almost no one). YC's company page is public and its robots.txt allows it; it names each
// founder with their title and the LinkedIn link YC shows. Studio keeps that and opens nothing on LinkedIn: you open
// the profile yourself, and Hunter may look up a work email from the name (within the lookups you set).
export const YC_PAGE = /^https:\/\/www\.ycombinator\.com\/companies\/[a-z0-9-]+\/?$/i;
const unescape = (x: string) => x.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const profileOf = (url: unknown) => { const m = typeof url === 'string' && /linkedin\.com\/in\/([^/?#\s]+)/i.exec(url); return m ? `https://www.linkedin.com/in/${m[1]}` : null; };
export async function ycFounders(store: Store, company: string, page: string, get: Get) {
  if (!YC_PAGE.test(page)) return 0;
  const html = (await get(page)).body, m = /data-page="([^"]+)"/.exec(html); if (!m) return 0;
  let founders: any[] = [];
  try { founders = JSON.parse(unescape(m[1]))?.props?.company?.founders || []; } catch { return 0; }
  let added = 0;
  for (const f of founders.slice(0, 6)) {
    const name = typeof f?.full_name === 'string' ? f.full_name.replace(/\s+/g, ' ').trim() : '';
    if (!name || name.length > 80) continue;
    added += tryAdd(store, {company, name, role: typeof f.title === 'string' && f.title.trim() ? f.title.trim().slice(0, 80) : 'Founder', profileUrl: profileOf(f.linkedin_url), relationship: 'public', source: 'site'});
  }
  return added;
}

const detailsOf = (store: Store, key: string) => { const r = store.db.prepare('SELECT details_json d FROM targets WHERE company_key=?').get(key) as {d: string | null} | undefined;
  try { return r?.d ? JSON.parse(r.d) : {}; } catch { return {}; } };
const saveDetails = (store: Store, key: string, part: object) => store.db.prepare('UPDATE targets SET details_json=? WHERE company_key=?').run(JSON.stringify({...detailsOf(store, key), ...part}), key);

// The draft the playbook calls for: path A, a note about the role by email (a LinkedIn note about a job is ✦ Studio
// draft's, on their profile); path B, a hiring inquiry by email, else on LinkedIn.
function draftFor(store: Store, r: Startup, now: number): {draft?: string; note?: string} {
  const p = r.person; if (!p) return {note: 'No person with an address yet: use Find someone to write to.'};
  const open = store.db.prepare("SELECT id FROM messages WHERE contact_id=? AND direction='out' AND state IN ('draft','copied') ORDER BY created_at DESC").get(p.id) as {id: string} | undefined;
  if (open) return {draft: open.id};
  if (store.db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='out' AND state='sent'").get(p.id)) return {note: 'Already written to.'};
  const role = r.roles.find(x => !x.submitted);
  const ask: DraftAsk | null = r.path === 'A' ? (p.email && role ? {intent: 'posted_role', channel: 'email', jobId: role.id} : null)
    : p.email ? {intent: 'hiring_inquiry', channel: 'email'} : p.profileUrl ? {intent: 'hiring_inquiry', channel: 'linkedin'} : null;
  if (!ask) return {note: `Write to ${p.name} with ✦ Studio draft on their LinkedIn profile.`};
  try { return {draft: draftMessage(store, p.id, ask, now).id}; } catch (e) { return {note: (e as Error).message}; }
}

// Hunter on its own (owner's hybrid decision): overnight, for tomorrow's picks only, the best person's work
// email when they have a full name or LinkedIn and no address, within a monthly number of lookups you set (Settings →
// Outreach; 0 = off), keeping only a valid address. Your "Find their email" button stays as it was and doesn't count.
export const HUNTER_AUTO = 'hunter-auto', HUNTER_AUTO_DEFAULT = 15;
export function hunterAuto(store: Store, now = Date.now()) {
  const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(HUNTER_AUTO) as {v: string} | undefined;
  const s = r ? JSON.parse(r.v) : {}, month = new Date(now).toISOString().slice(0, 7);
  return {perMonth: Number.isInteger(s.perMonth) ? s.perMonth : HUNTER_AUTO_DEFAULT, used: s.month === month ? s.used || 0 : 0, month};
}
export const saveHunterAuto = (store: Store, v: {perMonth: number; used: number; month: string}) =>
  store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(HUNTER_AUTO, JSON.stringify(v));
type Hunt = (contactId: string) => Promise<{found: boolean; email?: string; note?: string; cached?: boolean}>;

export function draftDue(store: Store, now = Date.now()) {
  let created = 0;
  for (const r of dueFollowups(startups(store, now), now)) {
    const p = r.person;
    if (!p || r.followLimit || r.people.some(x => x.id === p.id && x.draft)) continue;
    const channel = r.followChannel;
    if (channel !== 'email' && channel !== 'linkedin') continue;
    try { draftMessage(store, p.id, {intent:'follow_up', channel}, now); created++; }
    catch (error) {
      // A reply, pending send or contact limit can make a due reminder ineligible.
      if (!(error as any).statusCode || (error as any).statusCode >= 500) throw error;
    }
  }
  return created;
}

export async function prepareStartups(store: Store, deps: {get?: Get; brief?: Brief; now?: number; hunt?: Hunt | null} = {}) {
  const now = deps.now ?? Date.now(), day = dayOf(now + 12 * H), get = deps.get ?? (u => safeFetch(u));
  const hunt: Hunt | null = deps.hunt !== undefined ? deps.hunt : hunterKey() ? (cid => findEmail(store, cid, {get: hunterGet, key: hunterKey, onlyValid: true})) : null;
  const brief: Brief = deps.brief ?? ((s, company, job, lead) => background(`Startup brief: ${company}`, () => buildCompanyBrief(s, company, job, lead)));
  draftDue(store, now);
  const people = peopleInHand(store).added;
  const rows = startups(store, now), n = perDay(store);
  const picks = [...rows.filter(r => r.stage === 'today'), ...rows.filter(r => r.stage === 'pool' && !r.notStartup).sort((a, b) => b.score - a.score)].slice(0, n + 2);
  for (const r of picks) {
    const g = store.db.prepare('SELECT * FROM targets WHERE company_key=?').get(r.key) as any, d = detailsOf(store, r.key), prep: any = {day, at: now};
    const site = d.website || ycSite(r.company);
    if (site && (!d.siteCheckedAt || (!r.people.some(x => x.email) && now - d.siteCheckedAt >= 14 * DAY))) {
      prep.siteFound = await siteAddresses(store, r.company, site, get).catch(() => 0);
      saveDetails(store, r.key, {siteCheckedAt: now});
    }
    // A YC company's founders, once (again after 30 days while no one there has an address).
    if (r.signal?.url && YC_PAGE.test(r.signal.url) && (!d.ycCheckedAt || (!r.people.some(x => x.email) && now - d.ycCheckedAt >= 30 * DAY))) {
      // YC answers 404 to the fetcher's default Accept (JSON first), so its page is asked for as HTML.
      prep.founders = await ycFounders(store, r.company, r.signal.url, deps.get ?? (u => safeFetch(u, undefined, undefined, {Accept: 'text/html,application/xhtml+xml'}))).catch(() => 0);
      saveDetails(store, r.key, {ycCheckedAt: now});
    }
    const b = store.db.prepare('SELECT built_at FROM company_briefs WHERE company_key=? AND brief_json IS NOT NULL').get(r.key) as {built_at: number} | undefined;
    if (b && now - b.built_at <= 60 * DAY) prep.brief = 'kept';
    else if (g.signal_text || r.roles.length) {
      try { await brief(store, r.company, r.roles[0] ? store.job(r.roles[0].id) : null, g); prep.brief = 'built'; }
      catch (e) { prep.brief = `not built: ${(e as Error).message}`; }
    }
    // The person may be new (from the site), so the playbook is read again.
    let fresh = startups(store, now).find(x => x.key === r.key) || r;
    const p = fresh.person, budget = hunterAuto(store, now);
    if (hunt && p && !p.email && !fresh.steps.find(x => x.key === 'reach')?.done
      && (/linkedin\.com\/in\/[^/?#]+/i.test(p.profileUrl || '') || p.name.trim().includes(' ')) && budget.used < budget.perMonth
      && companyDomain(store, store.db.prepare('SELECT * FROM contacts WHERE id=?').get(p.id))) {
      const h: any = await hunt(p.id).catch((e: Error) => ({found: false, note: e.message}));
      if (!h.cached) saveHunterAuto(store, {...budget, used: budget.used + 1}); // a saved lookup costs nothing
      prep.hunter = h.found ? `found ${p.name}'s email` : `no valid email for ${p.name}`;
      if (h.found) fresh = startups(store, now).find(x => x.key === r.key) || fresh;
    }
    Object.assign(prep, draftFor(store, fresh, now));
    saveDetails(store, r.key, {prep});
  }
  return {day, people, prepared: picks.length};
}

// Settings → Outreach: how many lookups a month Studio may make on its own, and how many this month so far.
// Capture from anywhere (phase 10): the page you have open becomes a startup you added, researched overnight like any.
export function captureStartup(store: Store, b: {company: string; url: string; title?: string; text?: string}, now = Date.now()) {
  const key = companyKey(b.company); if (!key) throw Object.assign(new Error('Enter the company name.'), {statusCode: 400});
  if (!/^https?:\/\//.test(b.url)) throw Object.assign(new Error('The page needs a web address.'), {statusCode: 400});
  const text = [b.title, b.text].filter(Boolean).join('. ').replace(/\s+/g, ' ').slice(0, 1000) || `${b.company}, added from ${hostOf(b.url)}.`;
  const directory = portfolioSource(b.url);
  const site = directory || /linkedin\.com|ycombinator\.com|x\.com|twitter\.com|bsky\.app|wellfound\.com|greenhouse\.io|ashbyhq\.com|lever\.co/.test(hostOf(b.url)) ? null : new URL(b.url).origin;
  const had = store.db.prepare('SELECT 1 FROM targets WHERE company_key=?').get(key);
  store.db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
    VALUES (?,?,'researching','',?,?,'hiring',?,?,?,?) ON CONFLICT(company_key) DO UPDATE SET status=CASE WHEN status='skip' THEN 'researching' ELSE status END, updated_at=excluded.updated_at,
      details_json=json_patch(coalesce(details_json,'{}'), excluded.details_json)`)
    .run(key, b.company.trim(), now, now, b.url, text, now, JSON.stringify({source: 'you', ...(site ? {website: site} : {})}));
  return {key, added: !had};
}
const setReferral = (store: Store, key: string, f: (r: any) => any) => { const g = store.db.prepare('SELECT details_json d FROM targets WHERE company_key=?').get(key) as {d: string | null} | undefined;
  if (!g) throw Object.assign(new Error('Startup not found.'), {statusCode: 404}); const d = g.d ? JSON.parse(g.d) : {};
  store.db.prepare('UPDATE targets SET details_json=? WHERE company_key=?').run(JSON.stringify({...d, referral: f(d.referral)}), key); };
export function prepRoutes(app: import('fastify').FastifyInstance, store: Store) {
  app.post('/api/v1/startups/capture', {schema: {body: {type: 'object', additionalProperties: false, required: ['company', 'url'], properties: {company: {type: 'string', minLength: 1, maxLength: 120}, url: {type: 'string', maxLength: 2000}, title: {type: 'string', maxLength: 300}, text: {type: 'string', maxLength: 2000}}}}},
    async req => captureStartup(store, req.body as any));
  // Referral: promised (by whom) → it went in → thanked.
  app.post('/api/v1/startups/:key/referral', {schema: {body: {type: 'object', additionalProperties: false, required: ['step'], properties: {step: {enum: ['promised', 'confirmed', 'thanked', 'clear']}, contactId: {type: 'string', maxLength: 64}}}}}, async req => {
    const key = (req.params as any).key, b = req.body as {step: string; contactId?: string}, t = Date.now();
    const name = b.contactId ? (store.db.prepare('SELECT name FROM contacts WHERE id=?').get(b.contactId) as {name: string} | undefined)?.name : undefined;
    setReferral(store, key, r => b.step === 'clear' ? null : b.step === 'promised' ? {contactId: b.contactId || null, name: name || 'them', at: t}
      : b.step === 'confirmed' ? {...(r || {at: t, name: 'them'}), confirmedAt: t} : {...(r || {at: t, name: 'them'}), thankedAt: t});
    return {ok: true};
  });
  app.get('/api/v1/startups/reply-kit', async () => { const p = kbJson('profile.json'), l = p.links || {};
    return {...replyKit(store), links: [['LinkedIn', l.linkedin], ['GitHub', l.github], ['Portfolio', l.website]].filter(x => x[1]).map(([label, url]) => ({label, text: url})), suggestions: suggestions(store)}; });
  app.put('/api/v1/startups/reply-kit', {schema: {body: {type: 'object', additionalProperties: false, required: ['scheduling', 'saved'], properties: {
    scheduling: {type: ['string', 'null'], maxLength: 500}, saved: {type: 'array', maxItems: 12, items: {type: 'object', additionalProperties: false, required: ['label', 'text'], properties: {label: {type: 'string', minLength: 1, maxLength: 60}, text: {type: 'string', minLength: 1, maxLength: 600}}}}}}}}, async req => {
    const b = req.body as Kit; if (b.scheduling && !/^https:\/\//.test(b.scheduling)) throw Object.assign(new Error('The scheduling link should start with https://'), {statusCode: 400});
    store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(REPLY_KIT, JSON.stringify({scheduling: b.scheduling || null, saved: b.saved}));
    return replyKit(store); });
  app.get('/api/v1/startups/:key/prep', async req => ({prep: callPrep(store, (req.params as any).key)}));
  app.get('/api/v1/startups/for-page', {schema: {querystring: {type: 'object', required: ['url'], properties: {url: {type: 'string', maxLength: 2000}}}}}, async req => ({startup: startupForPage(store, (req.query as any).url)}));
  app.get('/api/v1/startups/after-apply/:jobId', async req => ({tell: afterApply(store, (req.params as any).jobId)}));
  app.get('/api/v1/startups/hunter-auto', async () => ({...hunterAuto(store), connected: !!hunterKey()}));
  app.put('/api/v1/startups/hunter-auto', {schema: {body: {type: 'object', additionalProperties: false, required: ['perMonth'], properties: {perMonth: {type: 'integer', minimum: 0, maximum: 500}}}}}, async req => {
    const a = hunterAuto(store); saveHunterAuto(store, {...a, perMonth: (req.body as any).perMonth}); return hunterAuto(store);
  });
}

// The extension where you already are (docs/archive/STARTUP-FLOW.md phase 4). From the page's address only (Studio reads
// nothing else from it): the startup it belongs to (its website, its job board, a person's profile, its LinkedIn company
// page, the post) and the one thing to do next there.
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const boardOf = (u: string) => { const m = /^https?:\/\/(jobs\.ashbyhq\.com|jobs\.lever\.co|job-boards\.greenhouse\.io|boards\.greenhouse\.io|apply\.workable\.com)\/([^/?#]+)/i.exec(u || ''); return m ? `${m[1]}/${m[2]}`.toLowerCase() : ''; };
export function nextStepText(r: Startup) {
  const apply = r.steps.find(x => x.key === 'apply'), reach = r.steps.find(x => x.key === 'reach')!, p = r.people.find(x => !x.written) || r.people[0];
  if (apply && !apply.done) return `Apply to ${r.roles.find(x => !x.submitted)?.title || 'the role'}, then tell one person there.`;
  if (reach.done) return r.replied ? 'They replied: answer them.' : r.nextDue ? `${r.nextDue.label} due ${new Date(r.nextDue.at).toDateString().slice(4, 10)}.` : 'Done: waiting for their reply.';
  if (!p) return 'Find one person to write to: alumni first.';
  return p.draft ? `Studio's draft to ${p.name} is ready.` : `Write to ${p.name}${p.role ? ` (${p.role})` : ''}.`;
}
// The side panel asks on every tab change: the ranked list is kept 30 seconds (it takes ~0.3 s with 1,600 leads).
let kept: {db: object; at: number; rows: Startup[]} | null = null;
const recentRows = (store: Store, now: number) => { if (!kept || kept.db !== store.db || now - kept.at > 30_000 || now < kept.at) kept = {db: store.db, at: now, rows: startups(store, now)}; return kept.rows; };
export function startupForPage(store: Store, url: string, now = Date.now()) {
  const host = hostOf(url), bare = bareUrl(url), board = boardOf(url);
  const company = /linkedin\.com\/company\/([^/?#]+)/i.exec(url)?.[1]?.replace(/-/g, ' ').toLowerCase();
  if (!host) return null;
  const rows = recentRows(store, now).filter(r => r.stage !== 'closed' && (!r.notStartup || r.picked_on));
  const hit = rows.find(r => {
    if (r.website && host === hostOf(r.website)) return true;
    if (r.signal?.url && bareUrl(r.signal.url) === bare) return true;
    if (r.people.some(p => p.profileUrl && bareUrl(p.profileUrl) === bare)) return true;
    if (company && (company === r.key || company.replace(/ /g, '') === r.key.replace(/ /g, ''))) return true;
    return r.roles.some(x => { const j = store.job(x.id); return !!j?.url && (bareUrl(j.url) === bare || (!!board && boardOf(j.url) === board)); });
  });
  if (!hit) return null;
  const p = hit.people.find(x => bareUrl(x.profileUrl) === bare) || hit.people.find(x => !x.written) || null;
  return {key: hit.key, company: hit.company, stage: hit.stage, onToday: hit.stage === 'today', next: nextStepText(hit), reasons: hit.reasons.slice(0, 2),
    person: p && {id: p.id, name: p.name, role: p.role, email: p.email, profileUrl: p.profileUrl, draft: p.draft && {id: p.draft.id, channel: p.draft.channel, body: p.draft.body}}};
}
// Right after you apply to a startup's job: who to tell, with the note ready (an email draft about the role when they
// have an address; on LinkedIn the note is ✦ Studio draft's, on their profile).
export function afterApply(store: Store, jobId: string, now = Date.now()) {
  const job = store.job(jobId); if (!job) return null;
  const r = startups(store, now).find(x => x.roles.some(y => y.id === jobId) && x.stage !== 'closed' && (!x.notStartup || x.picked_on));
  if (!r || r.steps.find(x => x.key === 'reach')?.done) return null;
  const p = r.people.find(x => !x.written) || null;
  let draft = p?.draft ? {id: p.draft.id, channel: p.draft.channel, body: p.draft.body} : null;
  if (p && !draft && p.email) try { const id = draftMessage(store, p.id, {intent: 'posted_role', channel: 'email', jobId}, now).id;
    const m = store.db.prepare('SELECT body FROM messages WHERE id=?').get(id) as {body: string}; draft = {id, channel: 'email', body: m.body}; } catch { /* the card says why */ }
  return {key: r.key, company: r.company, title: job.title, person: p && {id: p.id, name: p.name, role: p.role, email: p.email, profileUrl: p.profileUrl}, draft};
}

// Replies that turn into calls (docs/archive/STARTUP-FLOW.md phase 5). The reply kit: your links and scheduling link,
// and saved replies in your own words (visa, start date, salary, availability) that fill a reply's [brackets] in one
// click. Studio never writes those sentences: it shows your approved form answers as a starting point, and only what
// you save is offered.
export const REPLY_KIT = 'reply-kit';
type Kit = {scheduling: string | null; saved: {label: string; text: string}[]};
export const replyKit = (store: Store): Kit => { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(REPLY_KIT) as {v: string} | undefined;
  const k = r ? JSON.parse(r.v) : {}; return {scheduling: typeof k.scheduling === 'string' && k.scheduling ? k.scheduling : null, saved: Array.isArray(k.saved) ? k.saved : []}; };
const SUGGEST: [string, RegExp][] = [['Visa and work authorization', /sponsor|authori[sz]ed|visa|immigration/i], ['Start date', /start|available|notice/i], ['Salary', /salary|compensation|pay/i], ['Location and relocation', /relocat|location|commute|office/i]];
function suggestions(store: Store) {
  const answers = [...store.db.prepare('SELECT question_text q, answer_text a FROM auto_answers ORDER BY approved_at DESC').all() as {q: string; a: string}[],
    ...store.db.prepare('SELECT question_text q, answer_text a FROM profile_answers WHERE confirmed=1 ORDER BY updated_at DESC').all() as {q: string; a: string}[]];
  return SUGGEST.map(([label, re]) => ({label, from: [...new Set(answers.filter(x => re.test(x.q)).map(x => `${x.q}: ${x.a}`))].slice(0, 3)}));
}
// For a call: what they do (the brief), what they posted, and the conversation so far.
export function callPrep(store: Store, key: string) {
  const db = store.db, g = db.prepare('SELECT company, signal_text, signal_url FROM targets WHERE company_key=?').get(key) as any; if (!g) return null;
  const b = db.prepare('SELECT brief_json FROM company_briefs WHERE company_key=?').get(key) as {brief_json: string | null} | undefined, brief = b?.brief_json ? JSON.parse(b.brief_json) : null;
  const facts = Object.entries(brief?.facts || {}).filter(([, f]: any) => f?.value).map(([k, f]: any) => ({fact: k, value: f.value}));
  const convo = (db.prepare(`SELECT m.direction, m.channel, m.body, coalesce(m.sent_at, m.created_at) at, c.name FROM messages m JOIN contacts c ON c.id=m.contact_id
    WHERE c.company_key=? AND (m.state='sent' OR m.direction='in') ORDER BY at DESC LIMIT 6`).all(key) as any[]).reverse();
  return {company: g.company, facts, askThem: (brief?.askThem || []).map((x: any) => x?.value ?? x).filter((x: unknown) => typeof x === 'string').slice(0, 3),
    post: g.signal_text ? String(g.signal_text).slice(0, 600) : null, postUrl: g.signal_url, convo};
}
