// Startups (docs/STARTUPS.md phases 1–3): a daily list of startups to work, a fixed playbook for each, and
// where every startup you've touched stands. A startup's stage is worked out from what Studio already records
// (applications submitted, messages sent and received, status events), so it can't drift; only the day it was picked
// and why you skipped it are stored. Nothing here drafts, sends or applies: the steps link to the places that do.
import type {FastifyInstance} from 'fastify';
import {relevantJob, type Store} from './store.ts';
import {companyKey} from './briefs.ts';
import {CONSULTING} from './leads.ts';
import {teamSize} from './outreach.ts';
import {personHref} from '../../../packages/contracts/src/studio-links.ts';
import type {Job} from '../../../packages/contracts/src/index.ts';
import {tableRevision} from './db-revision.ts';
import {BANK, BANK_FAMILIES, bankChoices, resumeBank} from './sending.ts';
import {formdAmounts, formdSetting, money, saveFormd} from './formd.ts';
import {ycSite} from './careers.ts';
import {apifyStopped} from './apify.ts';

const H = 3_600_000, DAY = 24 * H;
// The list turns over at 6 AM local time: work done at 1 AM still counts for the day before.
const TURNOVER = 6;
export const dayOf = (t: number) => { const d = new Date(t - TURNOVER * H);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const startOf = (day: string) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, TURNOVER).getTime(); };
const dayBefore = (day: string) => dayOf(startOf(day) - 12 * H);

export const SKIP_REASONS = {not_fit: 'Not a fit', not_startup: 'Not a startup', no_us_role: 'No US role', not_hiring: 'Not hiring', know_them: 'Already know them', other: 'Other'} as const;
type SkipReason = keyof typeof SKIP_REASONS;
// Reasons that say something about similar companies; "already know them" and "other" don't.
const LEARNED: SkipReason[] = ['not_fit', 'no_us_role', 'not_hiring'];

const PER_DAY = 'startups-per-day', DEFAULT_PER_DAY = 5;
export function perDay(store: Store) {
  const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(PER_DAY) as {v: string} | undefined;
  const n = r ? Number(JSON.parse(r.v)) : DEFAULT_PER_DAY;
  return Number.isInteger(n) ? Math.min(15, Math.max(3, n)) : DEFAULT_PER_DAY;
}

// Who to write to, by team size (§6): founders at the smallest, the engineering lead in the middle, the recruiter at
// the largest. Whoever wrote the hiring post comes first at any size.
const FOUNDER = /\b(co-?founder|founder|ceo|cto|chief)\b/i;
const ENG = /\b(cto|head of (engineering|data|ai|ml|machine learning)|vp,? (of )?engineering|engineering (manager|lead|director)|tech(nical)? lead|hiring manager)\b/i;
const RECRUIT = /\b(recruit\w*|talent|people ops|hr)\b/i;
// Who someone is, for Insights' "by who you wrote to" (startup-insights.ts).
export const ROLE_TESTS = {founder: FOUNDER, eng: ENG, recruit: RECRUIT};
// The ranking's points (§4), in one place: the score uses these, and Insights shows them beside the reply rates.
export const WEIGHTS = [
  {key: 'role', points: 40, what: 'an open role that fits you'},
  {key: 'hiring', points: 20, what: 'says they are hiring (when no role fits yet)'},
  {key: 'fresh48', points: 25, what: 'new in the last 48 hours'},
  {key: 'fresh14', points: 15, what: 'new in the last 2 weeks'},
  {key: 'visa', points: 15, what: 'has filed visa applications'},
  {key: 'email', points: 15, what: 'a person with an email address'},
  {key: 'person', points: 10, what: 'a person to write to (LinkedIn only)'},
  {key: 'raised', points: 10, what: 'raised money in the last 90 days (SEC Form D)'},
  {key: 'small', points: 5, what: 'under 50 people'},
  {key: 'marked', points: 5, what: 'you marked it to reach out'},
  {key: 'news', points: 30, what: 'news since Studio started watching it: a fitting role, a raise or a launch (7 days)'},
  {key: 'skips', points: -10, what: 'you skipped 3 or more like it for one reason (same source; YC per industry)'},
] as const;
const W = Object.fromEntries(WEIGHTS.map(w => [w.key, w.points])) as Record<typeof WEIGHTS[number]['key'], number>;
// Your roles are engineering, so among founders the CTO comes first.
const CTO = /\b(cto|chief technology officer)\b/i;
const order = (size: number | null) => size === null ? [CTO, FOUNDER, ENG, RECRUIT] : size < 15 ? [CTO, FOUNDER, ENG] : size <= 50 ? [ENG, FOUNDER, RECRUIT] : [RECRUIT, ENG];
type Contact = {id: string; name: string; role: string | null; email: string | null; profile_url: string | null; relationship: string; source: string; do_not_contact: number; email_status: string; company_key: string; mutual?: string | null};
export function whoFirst(contacts: Contact[], size: number | null) {
  const tests = order(size);
  // Warm first (STARTUP-FLOW phase 3): someone from your school, then someone who worked where you did, then the post's
  // author, then by team size.
  const rank = (c: Contact) => { if (c.role === 'Shared inbox') return 99; if (c.mutual?.startsWith('school:')) return -3; if (c.mutual?.startsWith('company:')) return -2; if (c.source === 'post') return -1;
    const said = `${c.role || ''} ${c.relationship === 'recruiter' ? 'recruiter' : c.relationship === 'hiring_manager' ? 'hiring manager' : ''}`;
    const i = tests.findIndex(re => re.test(said)); return i < 0 ? tests.length : i; };
  return contacts.filter(c => !c.do_not_contact && c.email_status !== 'bounced' && (c.email || c.profile_url))
    .sort((a, b) => rank(a) - rank(b) || Number(!!b.email) - Number(!!a.email))[0] || null;
}
export {teamSize};
// Coaching programs and recruiting agencies that post like employers ("The Job Offer Accelerator" was a
// paid coaching sales page with an empty vacancies table). Never applied to YC or Form D leads, which are companies.
const AGENCY_NAME = /\b(career|careers|coach\w*|academy|campus|bootcamp|staffing|recruit(ing|ment|ers)?|placements?|job offer)\b/i;
const AGENCY_WORDS = /\b(coaching (program|programme|services)|career coach\w*|job offer accelerator|resume writing|(help|helped|helping) (over )?[\d,+]* ?job seekers|our clients?\b|on behalf of (a|our) client|confidential client|exclusive recruiting|recruiting agency|recruitment agency|staffing agency|placement (agency|services)|comment ["“]?interested|drop your (cv|resume)|send (me )?your (cv|resume) for)/i;
// Words a startup's own hiring post uses about itself.
const STARTUP_WORDS = /\b(start-?up|pre-?seed|seed[- ](stage|round|funded)|series [a-d]\b|y ?combinator|yc [swfx]\d{2}|\(yc|founding (engineer|team|member)|early[- ]stage|stealth|backed by)/i;
const host = (url: string | null) => { try { return url ? new URL(url).hostname.replace(/^www\./, '') : ''; } catch { return ''; } };
const detailsOf = (g: any) => { try { return g.details_json ? JSON.parse(g.details_json) : {}; } catch { return {}; } };
const PORTFOLIO_SOURCES = new Map([
  ['speedrun-talent-network.com', 'a16z Speedrun'],
  ['jobs.eclipse.capital', 'Eclipse'],
  ['jobs.luxcapital.com', 'Lux Capital'],
]);
export const portfolioSource = (url: string | null) => PORTFOLIO_SOURCES.get(host(url));
// Where a lead came from, in words (the cards' source chip and Insights' rows).
export function sourceLabel(g: {signal_url: string | null; signal_kind: string | null; details_json: string | null}) {
  const d = detailsOf(g), h = host(g.signal_url);
  return d.source === 'yc' || h === 'ycombinator.com' ? 'YC' : h === 'news.ycombinator.com' ? 'HN Who is hiring' : d.source === 'formd' ? 'SEC Form D'
    : /linkedin\.com$/.test(h) ? 'LinkedIn posts' : /^(x|twitter)\.com$/.test(h) ? 'X posts' : h === 'bsky.app' ? 'Bluesky posts'
    : portfolioSource(g.signal_url) ?? (g.signal_kind === 'launch' ? 'Launches' : g.signal_kind ? 'Introductions' : 'Added by you');
}
// What your skips are counted against: the signal's site, and for YC its industry too (every YC lead shares a site,
// so three healthcare skips shouldn't lower the B2B ones).
const sourceOf = (g: any) => { const h = host(g.signal_url), d = detailsOf(g); return h && d.source === 'yc' && d.industry ? `${h} (${d.industry})` : h; };

export type Step = {key: string; label: string; done: boolean; at: number | null; href?: string; required: boolean};
export type Stage = 'pool' | 'today' | 'touched' | 'waiting' | 'replied' | 'interviewing' | 'closed';
const CLOSING = new Set(['rejected', 'withdrawn', 'archived', 'offer']);

// Every lead with its stage, playbook, score and next follow-up. A few bulk reads, then one pass.
export function startups(store: Store, now = Date.now()) {
  const db = store.db, all = store.jobs();
  const byKey = new Map<string, Job[]>(), byId = new Map(all.map(j => [j.id, j]));
  for (const j of all) { const k = companyKey(j.company || ''); if (k) byKey.set(k, [...(byKey.get(k) || []), j]); }
  const firstOf = (sql: string) => new Map((db.prepare(sql).all() as {job_id: string; at: number}[]).map(r => [r.job_id, r.at]));
  const submitted = firstOf("SELECT job_id, min(created_at) at FROM job_events WHERE kind='submitted' GROUP BY job_id");
  const replyEvents = firstOf("SELECT job_id, min(created_at) at FROM job_events WHERE kind='reply_received' GROUP BY job_id");
  // A job's latest status ("interviewing", "rejected"); SQLite takes the bare column from the max(created_at) row.
  const status = new Map((db.prepare("SELECT job_id, json_extract(details_json,'$.status') s, max(created_at) at FROM job_events WHERE kind='status' GROUP BY job_id").all() as any[]).map(r => [r.job_id, {s: r.s as string, at: r.at as number}]));
  const contacts = new Map<string, Contact[]>();
  for (const c of db.prepare('SELECT id, name, role, email, profile_url, relationship, source, do_not_contact, email_status, company_key, mutual FROM contacts WHERE company_key IS NOT NULL').all() as Contact[])
    contacts.set(c.company_key, [...(contacts.get(c.company_key) || []), c]);
  // A message belongs to a startup through its person, or else through its job.
  type Msg = {contact_id: string | null; job_id: string | null; direction: string; at: number; ck: string | null; body: string; channel: string};
  const msgs = new Map<string, Msg[]>();
  for (const m of db.prepare(`SELECT m.contact_id, m.job_id, m.direction, m.body, m.channel, coalesce(m.sent_at, m.created_at) at, c.company_key ck FROM messages m LEFT JOIN contacts c ON c.id=m.contact_id
      WHERE (m.direction='out' AND m.state='sent') OR (m.direction='in' AND m.state='received') ORDER BY at`).all() as Msg[]) {
    const k = m.ck || (m.job_id && byId.get(m.job_id) ? companyKey(byId.get(m.job_id)!.company || '') : ''); if (k) msgs.set(k, [...(msgs.get(k) || []), m]);
  }
  // Matched without spaces: a post's "JPMorganChase" is the visa records' "jpmorgan chase".
  const bare = (k: string) => k.replace(/\s+/g, '');
  const sponsors = new Map((db.prepare("SELECT replace(employer_key,' ','') k, sum(filings) n FROM sponsor_history GROUP BY 1").all() as {k: string; n: number}[]).map(r => [r.k, r.n]));
  const briefs = new Map((db.prepare("SELECT company_key k, json_extract(brief_json,'$.facts.teamSize.value') v, json_extract(brief_json,'$.facts.stage.value') st FROM company_briefs WHERE brief_json IS NOT NULL").all() as {k: string; v: unknown; st: string | null}[]).map(r => [r.k, {size: teamSize(r.v), stage: r.st}]));
  // Each person's unsent draft and an email waiting in the send window: the card shows them where you act.
  const drafts = new Map((db.prepare("SELECT id, contact_id, channel, subject, body, state FROM messages WHERE direction='out' AND state IN ('draft','copied') AND contact_id IS NOT NULL ORDER BY created_at").all() as any[]).map(m => [m.contact_id, m]));
  const sending = new Map((db.prepare("SELECT s.id, s.message_id, s.state, s.due_at, s.reason FROM sends s WHERE s.state IN ('queued','held','sending','unknown')").all() as any[]).map(x => [x.message_id, x]));
  const targets = db.prepare('SELECT * FROM targets').all() as any[];
  // Your Monday tune-up's answers (STARTUP-FLOW phase 9): points per source, changed only by your Yes.
  const overrides: Record<string, number> = (() => { const r = db.prepare("SELECT value_json v FROM app_settings WHERE key='weight-overrides'").get() as {v: string} | undefined; return r ? JSON.parse(r.v) : {}; })();
  // Your skips teach the ranking: 3 or more for one reason from one source lower that source's other leads.
  const skipsBy = new Map<string, Map<SkipReason, number>>();
  for (const g of targets) if (g.status === 'skip' && LEARNED.includes(g.skip_reason)) {
    const h = sourceOf(g); if (!h) continue; const m = skipsBy.get(h) || new Map(); m.set(g.skip_reason, (m.get(g.skip_reason) || 0) + 1); skipsBy.set(h, m); }

  return targets.map(g => {
    const key: string = g.company_key, alias = ['intro', 'stealth'].includes(g.signal_kind);
    const own = [...new Set([...(alias ? [] : byKey.get(key) || []), ...(g.linked_job_id && byId.get(g.linked_job_id) ? [byId.get(g.linked_job_id)!] : [])])];
    const roles = own.filter(j => submitted.has(j.id) || relevantJob(j)).map(j => ({id: j.id, title: j.title, submitted: submitted.get(j.id) ?? null, firstSeenAt: j.firstSeenAt}));
    const open = roles.filter(r => !r.submitted);
    const appliedAt = Math.min(...own.map(j => submitted.get(j.id) ?? Infinity)), applied = Number.isFinite(appliedAt) ? appliedAt : null;
    const m = msgs.get(key) || [], outs = m.filter(x => x.direction === 'out');
    const replyAt = Math.min(...m.filter(x => x.direction === 'in').map(x => x.at), ...own.map(j => replyEvents.get(j.id) ?? Infinity));
    const latest = own.map(j => status.get(j.id)).filter(Boolean).sort((a, b) => b!.at - a!.at)[0]?.s ?? null;
    const details = detailsOf(g);
    const size = briefs.get(key)?.size ?? (typeof details.teamSize === 'number' && details.teamSize > 0 ? details.teamSize : null), people = contacts.get(key) || [];
    const writtenTo = people.find(c => outs.some(o => o.contact_id === c.id));
    const person = writtenTo || whoFirst(people, size);
    const proof = g.proof_json ? JSON.parse(g.proof_json) : null;

    // The playbook (§6): path A when there is a role to apply to (or you applied), else path B.
    const path: 'A' | 'B' = applied || open.length ? 'A' : 'B';
    const personStep = (label: string, since: number) => { const o = outs.find(x => x.at >= since);
      return {key: 'reach', label, done: !!o, at: o?.at ?? null, required: true,
        href: person ? personHref(person.id) : `#people/${encodeURIComponent(g.company)}`}; };
    const who = person ? `${person.name}${person.role ? ` (${person.role})` : ''}` : null;
    const steps: Step[] = path === 'A'
      ? [{key: 'apply', label: applied ? 'Applied' : `Apply: ${open[0].title}`, done: !!applied, at: applied, required: true, href: `#application/${encodeURIComponent((open[0] || roles[0]).id)}`},
        personStep(who ? `Tell ${who} you applied, by ${person!.email ? 'email' : 'LinkedIn note'}` : 'Find one person there to tell you applied', applied ?? Infinity)]
      : [personStep(who ? (person!.email ? `Email ${who}` : `LinkedIn note to ${who}`) : 'Find one person there to write to', 0)];
    steps.push({key: 'idea', label: 'Optional: a small idea from their product, for your note', done: !!proof?.idea, at: null, required: false, href: `#startups/${encodeURIComponent(key)}`});
    const required = steps.filter(s => s.required), doneAt = required.every(s => s.done) ? Math.max(...required.map(s => s.at!)) : null;

    // Follow-ups on day 5 and day 12 after the first note; a reply stops them; a week after the second, it's closed.
    const touch = steps.find(s => s.key === 'reach')!.at, later = touch ? outs.filter(o => o.at >= touch) : [];
    const replied = Number.isFinite(replyAt) ? replyAt : null;
    // A shared inbox gets one follow-up, a week after the note (§13 email rules); a person gets two.
    const viaShared = !!writtenTo && writtenTo.role === 'Shared inbox', last = viaShared ? 2 : 3;
    const nextDue = touch && !replied && later.length === 1 ? {label: viaShared ? 'Last follow-up' : 'First follow-up', at: touch + (viaShared ? 7 : 5) * DAY}
      : touch && !replied && later.length === 2 && !viaShared ? {label: 'Last follow-up', at: touch + 12 * DAY} : null;
    const gaveUp = !!touch && !replied && later.length >= last && now - later.at(-1)!.at > 7 * DAY;

    const picked = !!g.picked_on && g.status !== 'skip';
    const [stage, closedReason]: [Stage, string | null] = g.status === 'skip' ? ['closed', SKIP_REASONS[g.skip_reason as SkipReason] || 'Skipped']
      : latest && CLOSING.has(latest) ? ['closed', latest] : gaveUp ? ['closed', 'No reply after two follow-ups']
      : latest === 'interviewing' ? ['interviewing', null] : replied ? ['replied', null] : doneAt ? ['waiting', null]
      : picked ? ['today', null] : applied || outs.length || g.status === 'applied' ? ['touched', null] : ['pool', null];

    // The score (§4), with its reasons in words.
    let score = 0; const reasons: string[] = []; const add = (n: number, why: string) => { score += n; reasons.push(why); };
    if (open.length) add(W.role, `${open.length} open ${open.length === 1 ? 'role' : 'roles'} that fit you`);
    else if (g.signal_kind === 'hiring') add(W.hiring, 'says they are hiring');
    const seen = Math.max(g.signal_at || 0, ...open.map(r => r.firstSeenAt || 0));
    if (seen && now - seen <= 2 * DAY) add(W.fresh48, 'new in the last 48 hours'); else if (seen && now - seen <= 14 * DAY) add(W.fresh14, 'new in the last 2 weeks');
    const filings = sponsors.get(bare(key)) || 0;
    if (filings) add(W.visa, `filed ${filings} visa ${filings === 1 ? 'application' : 'applications'}`);
    const reachable = people.filter(c => !c.do_not_contact && c.email_status !== 'bounced');
    if (reachable.some(c => c.email)) add(W.email, 'a person with an email address'); else if (reachable.some(c => c.profile_url)) add(W.person, 'a person to write to');
    if (size !== null && size < 50) add(W.small, `about ${size} people`);
    const funding = details.raised;
    const raisedAmount = funding?.filing ? funding.sold : funding?.amount;
    if (raisedAmount && now - (funding.at || 0) <= 90 * DAY) add(W.raised, `raised ${money(raisedAmount)} in the last 90 days`);
    if (g.status === 'reach_out') add(W.marked, 'you marked it to reach out');
    const tuned = overrides[sourceLabel(g)]; if (tuned) add(tuned, `your tune-up: ${sourceLabel(g)} ${tuned > 0 ? '+' : ''}${tuned}`);
    const h = sourceOf(g), learned = [...(skipsBy.get(h) || [])].find(([, n]) => n >= 3);
    if (learned) add(W.skips, `you skipped ${learned[1]} from ${h} as "${SKIP_REASONS[learned[0]].toLowerCase()}"`);

    // Hiring posts bring every kind of employer (Adobe, JPMorgan, a recruiter's 250 reposts), so a lead counts as a
    // startup only on evidence: where it came from, the post's own words, or its brief. The rest stay leads, set aside.
    // ponytail: word and count tests; a headcount source if these misjudge many.
    const stageSaid = briefs.get(key)?.stage || '';
    if (funding && ('sold' in funding || 'offered' in funding)) {
      reasons.push(`SEC Form D · ${formdAmounts({sold: funding.sold ?? null, offered: funding.offered ?? null})}`);
    }
    const evidence = details.source === 'you' ? 'you added it' : details.source === 'yc' || /ycombinator\.com\/companies/.test(g.signal_url || '') ? `YC${details.batch ? ` ${details.batch}` : ''}`
      : /news\.ycombinator\.com/.test(g.signal_url || '') ? 'HN Who is hiring'
      : funding?.filing ? 'SEC Form D filing'
      : g.signal_kind === 'launch' ? 'a launch' : STARTUP_WORDS.exec(g.signal_text || '')?.[0]?.toLowerCase()
      ?? (/^(pre-?seed|seed|series [a-d])$/i.test(stageSaid) ? stageSaid : size !== null && size <= 500 ? `about ${size} people` : null);
    const notStartup = filings >= 50 ? `a large employer: ${filings} visa applications filed` : open.length >= 10 ? `a large employer: ${open.length} open roles that fit you`
      : CONSULTING.test(g.company) ? 'a consulting or staffing firm'
      : details.source !== 'yc' && details.source !== 'formd' && (AGENCY_NAME.test(g.company) || AGENCY_WORDS.test(g.signal_text || '')) ? 'a coaching program or recruiting agency, not the employer' : /^(public|acquired)$/i.test(stageSaid) ? `${stageSaid.toLowerCase()}, not a startup`
      : size !== null && size > 1000 ? `about ${size} people` : !evidence ? 'nothing says it is a startup' : null;
    if (evidence && !notStartup) reasons.unshift(`startup: ${evidence}`);

    const lastTouch = Math.max(0, ...outs.map(o => o.at), applied || 0) || null;
    // Watch the pool (STARTUP-FLOW phase 6): something new since Studio started watching it (a day after the lead came
    // in, so the first sighting isn't "news"), within 7 days. A startup you're working gets told about a new role.
    const ago = (t: number) => { const d = Math.floor((now - t) / DAY); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
    const watched = (t: number | null | undefined) => !!t && t > (g.created_at || 0) + DAY && now - t <= 7 * DAY && t <= now;
    const newRole = open.filter(r => watched(r.firstSeenAt)).sort((a, b) => b.firstSeenAt - a.firstSeenAt)[0];
    const news = newRole ? `${g.company} just posted ${newRole.title} (${ago(newRole.firstSeenAt)})`
      : raisedAmount && watched(funding.at) ? `${g.company} just raised ${money(raisedAmount)} (${ago(funding.at)})`
      : !funding && g.signal_kind === 'launch' && watched(g.signal_at) ? `${g.company} just launched (${ago(g.signal_at)})` : null;
    if (news) { add(W.news, news); reasons.unshift(reasons.pop()!); }
    // Spacing (STARTUP-FLOW phase 7): one note a company a day, and at a startup under 50 people a week between people,
    // so the first one has time to answer. Follow-ups and replies aren't held.
    const lastOut = outs.at(-1)?.at, small = size === null || size < 50, firstTo = people.find(x => x.id === outs.at(-1)?.contact_id)?.name;
    const hold = !lastOut || replied ? null : now - lastOut < DAY ? {until: lastOut + DAY, why: `one note a day at ${g.company}: you wrote ${firstTo ? `to ${firstTo} ` : ''}today`}
      : small && now - lastOut < 7 * DAY ? {until: lastOut + 7 * DAY, why: `${g.company} is small: give ${firstTo || 'them'} a week to answer first`} : null;
    const roleNews = newRole && lastTouch && newRole.firstSeenAt > lastTouch ? {id: newRole.id, title: newRole.title, at: newRole.firstSeenAt} : null;
    return {key, company: g.company as string, signal: g.signal_kind ? {kind: g.signal_kind, text: g.signal_text, url: g.signal_url, at: g.signal_at} : null,
      picked_on: g.picked_on as string | null, skipped_at: g.skipped_at as number | null, stage, closedReason, path, steps, doneAt, replied,
      person: person ? {id: person.id, name: person.name, role: person.role, email: !!person.email, profileUrl: person.profile_url} : null,
      // Everyone there you could write to, the playbook's choice first, with what Studio has ready for each.
      people: [...(person ? [person] : []), ...people.filter(c => c.id !== person?.id)].filter(c => !c.do_not_contact && c.email_status !== 'bounced').slice(0, 6).map(c => {
        const m = drafts.get(c.id), q = m && sending.get(m.id);
        return {id: c.id, name: c.name, role: c.role, email: !!c.email, profileUrl: c.profile_url, source: c.source, mutual: c.mutual || null, written: outs.some(o => o.contact_id === c.id),
          draft: m ? {id: m.id, channel: m.channel, subject: m.subject, body: m.body, state: m.state, send: q ? {id: q.id, state: q.state, dueAt: q.due_at, reason:q.reason} : null} : null}; }),
      website: (details.website as string | undefined) || ycSite(g.company) || null,
      // Their last message, when it's the last word (STARTUP-FLOW phase 5): your answer is what's waiting.
      // Referral tracker (STARTUP-FLOW phase 10): promised → check it went in (3 days) → thank them → done.
      referral: (() => { const f = details.referral; if (!f) return null;
        const due = f.thankedAt ? null : f.confirmedAt ? {kind: 'thank', at: f.confirmedAt} : f.at + 3 * DAY <= now ? {kind: 'check', at: f.at + 3 * DAY} : null;
        return {...f, due}; })(),
      // Their own channel first (phase 10): an HN comment or post that asks for replies or DMs there.
      replyOnPost: !!g.signal_url && /news\.ycombinator\.com|linkedin\.com\/(posts|feed)|x\.com|twitter\.com|bsky\.app/.test(g.signal_url)
        && /\b(reply (here|below|to this)|comment (below|here|"?interested)|dm me|message me|drop (me )?a (dm|message)|reach out (here|to me))\b/i.test(g.signal_text || ''),
      awaiting: (() => { const last = m.at(-1); if (!last || last.direction !== 'in' || !last.contact_id) return null;
        const c = people.find(x => x.id === last.contact_id);
        return {contactId: last.contact_id, name: c?.name || 'them', role: c?.role || null, channel: last.channel, at: last.at, body: last.body === '(reply recorded)' ? null : last.body}; })(),
      // The day an unworked pick went back to the pool (computeDay), so it isn't picked again at once.
      returned: (details.returned as string | undefined) ?? null,
      roles: roles.map(({firstSeenAt, ...r}) => r), news, roleNews, hold, size, source: sourceLabel(g), notStartup, prep: (details.prep ?? null) as null | {day: string; at: number; brief?: string; siteFound?: number; founders?: number; draft?: string; note?: string; hunter?: string}, score, reasons, lastTouch, nextDue,
      followChannel: later[0]?.channel, followLimit: later.length >= 2 && later[0]?.channel === 'email'};
  });
}
export type Startup = ReturnType<typeof startups>[number];

// A picked startup is worked when its playbook is done or they replied first. A skip isn't work: it brings the next.
const workedAt = (r: Startup) => r.doneAt ?? r.replied ?? null;

// With YC's list there are about 1,600 leads and a read takes ~400 ms; Today asks on every refresh. The answer is kept
// until something it reads changes, or the 10 minutes its freshness and due dates are counted in pass.
const revision = tableRevision('startups_revision', ['targets', 'messages', 'job_events', 'contacts', 'company_briefs', 'jobs', 'job_versions', 'job_user_state', 'app_settings', 'sends']);
const kept = new WeakMap<object, {key: string; day: ReturnType<typeof computeDay>}>();
export function startupDay(store: Store, now = Date.now()) {
  const key = `${revision(store.db)}|${Math.floor(now / 600_000)}`, hit = kept.get(store.db);
  if (hit?.key === key) return hit.day;
  const day = computeDay(store, now);
  kept.set(store.db, {key: `${revision(store.db)}|${Math.floor(now / 600_000)}`, day}); // after its own picks
  return day;
}

// A big employer you picked yourself stays with the startups; the rest belong to Jobs and Pipeline.
const ours = (r: Startup) => !r.notStartup || !!r.picked_on;
export const dueFollowups = (rows:Startup[], now:number) =>
  rows.filter(r => ours(r) && r.nextDue && r.nextDue.at <= now && r.stage !== 'closed').sort((a, b) => a.nextDue!.at - b.nextDue!.at);

// Lead sources that have stopped bringing startups in, said on Startups itself (SEC Form D had refused every
// read and Apify every search for a week, and only Settings → Sources said so, in small print).
export function sourceProblems(store: Store, now = Date.now()) {
  const out: {source: string; why: string}[] = [], f = formdSetting(store);
  if (f.email && f.last?.error) out.push({source: 'SEC Form D', why: `the last read failed (${f.last.error.replace(/\.$/, '')})${f.pausedUntil && f.pausedUntil > now ? `; paused until ${new Date(f.pausedUntil).toLocaleDateString()}` : ''}`});
  const apify = apifyStopped(store); if (apify) out.push({source: 'Apify (LinkedIn and X posts)', why: apify.split('. ')[0].replace(/\.$/, '')});
  return out;
}

// A pick not worked in this many days goes back to the pool, and isn't picked by rule again for REST days (owner's
// decision before, it rolled over forever and the list stopped turning over). Today names what went back.
const STALE = 3, REST = 14;
// Days between two list days; hours of slack for a daylight-saving change.
const daysBetween = (a: string, b: string) => Math.floor((startOf(b) - startOf(a) + 2 * H) / DAY);

// The day's list (§3): what's left from earlier days first, topped up from the pool's best to the daily minimum.
function computeDay(store: Store, now: number) {
  const day = dayOf(now), from = startOf(day), n = perDay(store);
  let rows = startups(store, now);
  const stale = rows.filter(r => r.stage === 'today' && r.picked_on && daysBetween(r.picked_on, day) >= STALE);
  if (stale.length) {
    const back = store.db.prepare("UPDATE targets SET picked_on=NULL, details_json=json_set(coalesce(details_json,'{}'),'$.returned',?), updated_at=? WHERE company_key=? AND picked_on=?");
    store.db.transaction(() => { for (const r of stale) back.run(day, now, r.key, r.picked_on); })();
    rows = startups(store, now); // their stage is now pool, or in motion when you'd applied
  }
  const resting = (r: Startup) => !!r.returned && daysBetween(r.returned, day) < REST;
  const counts = (r: Startup) => !!r.picked_on && (r.stage === 'today' || (workedAt(r) ?? 0) >= from);
  const listed = (r: Startup) => counts(r) || (!!r.picked_on && (r.skipped_at ?? 0) >= from);
  const need = n - rows.filter(counts).length;
  if (need > 0) {
    const pick = store.db.prepare("UPDATE targets SET picked_on=? WHERE company_key=? AND picked_on IS NULL AND status<>'skip'");
    const best = rows.filter(r => r.stage === 'pool' && !r.notStartup && !resting(r)).sort((a, b) => b.score - a.score || (b.signal?.at || 0) - (a.signal?.at || 0)).slice(0, need);
    store.db.transaction(() => { for (const r of best) if (pick.run(day, r.key).changes) Object.assign(r, {picked_on: day, stage: 'today'}); })();
  }
  const rank = (r: Startup) => r.stage === 'today' ? 0 : r.stage === 'closed' ? 2 : 1;
  const today = rows.filter(listed).sort((a, b) => rank(a) - rank(b) || a.picked_on!.localeCompare(b.picked_on!) || b.score - a.score);
  const done = today.filter(r => (workedAt(r) ?? 0) >= from).length;
  // The streak: days in a row, back from today (if today's is met) or yesterday, with the minimum worked.
  const perDayDone = new Map<string, number>();
  for (const r of rows) { const t = r.picked_on && workedAt(r); if (t) perDayDone.set(dayOf(t), (perDayDone.get(dayOf(t)) || 0) + 1); }
  let streak = 0, d = (perDayDone.get(day) || 0) >= n ? day : dayBefore(day);
  while ((perDayDone.get(d) || 0) >= n && streak < 400) { streak++; d = dayBefore(d); }
  const moving: Stage[] = ['touched', 'waiting', 'replied', 'interviewing'];
  const pool = rows.filter(r => r.stage === 'pool' && !r.notStartup).sort((a, b) => b.score - a.score);
  // The week (STARTUP-FLOW phase 9): startups reached since Monday against a weekly goal (5 days of the daily minimum
  // unless you set one), and on Fridays what the week brought.
  const monday = (() => { const d = new Date(startOf(day)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); })();
  const firstTouch = (r: Startup) => { const t = r.steps.filter(x => x.done && x.at && x.key !== 'idea').map(x => x.at!); return t.length ? Math.min(...t) : null; };
  const goalSet = store.db.prepare("SELECT value_json v FROM app_settings WHERE key='week-goal'").get() as {v: string} | undefined;
  const week = {goal: goalSet ? Number(JSON.parse(goalSet.v)) : n * 5, reached: rows.filter(r => (firstTouch(r) ?? 0) >= monday).length,
    replies: rows.filter(r => (r.replied ?? 0) >= monday).length, applied: rows.filter(r => r.roles.some(x => (x.submitted ?? 0) >= monday)).length,
    friday: new Date(now).getDay() === 5};
  return {day, perDay: n, done, listed: today.length, streak, week, today,
    problems: sourceProblems(store, now),
    returned: rows.filter(r => r.returned === day && !r.picked_on).map(r => ({key: r.key, company: r.company})),
    followups: dueFollowups(rows, now),
    inMotion: rows.filter(r => ours(r) && moving.includes(r.stage)).sort((a, b) => (b.lastTouch || 0) - (a.lastTouch || 0)),
    pool: pool.slice(0, 100), poolCount: pool.length,
    setAside: rows.filter(r => r.stage === 'pool' && r.notStartup).map(r => ({key: r.key, company: r.company, why: r.notStartup}))};
}

export function startupRoutes(app: FastifyInstance, store: Store) {
  const db = store.db;
  app.get('/api/v1/startups', async () => startupDay(store));
  // Today's one line: the same count, without the lists.
  app.get('/api/v1/startups/summary', async () => { const d = startupDay(store); return {perDay: d.perDay, done: d.done, listed: d.listed, streak: d.streak, followups: d.followups.length}; });
  app.put('/api/v1/startups/settings', {schema: {body: {type: 'object', additionalProperties: false, properties: {perDay: {type: 'integer', minimum: 3, maximum: 15}, weekGoal: {type: 'integer', minimum: 5, maximum: 100}}}}}, async req => {
    const b = req.body as {perDay?: number; weekGoal?: number}, set = db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json');
    if (b.perDay !== undefined) set.run(PER_DAY, JSON.stringify(b.perDay)); if (b.weekGoal !== undefined) set.run('week-goal', JSON.stringify(b.weekGoal));
    return {perDay: perDay(store)};
  });
  const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
  const lead = (key: string) => db.prepare('SELECT * FROM targets WHERE company_key=?').get(key) as any || fail('Startup not found.', 404);
  app.post('/api/v1/startups/:key/skip', {schema: {body: {type: 'object', additionalProperties: false, required: ['reason'], properties: {reason: {enum: Object.keys(SKIP_REASONS)}}}}}, async req => {
    const g = lead((req.params as {key: string}).key), t = Date.now();
    db.prepare("UPDATE targets SET status='skip', skip_reason=?, skipped_at=?, updated_at=? WHERE company_key=?").run((req.body as any).reason, t, t, g.company_key);
    return {ok: true};
  });
  // Tomorrow's startups are prepared overnight (startup-prep.ts); this runs it now, e.g. after Studio restarts at noon.
  app.post('/api/v1/startups/prepare', {schema: {body: {type: 'object', additionalProperties: false}}}, async () => ({taskId: store.enqueue('startups-prep', 'now', `now:${Date.now()}`)}));
  // The resume bank (§7): for each role family, one of your approved resumes, attached to a no-job email (sending.ts).
  app.get('/api/v1/startups/resume-bank', async () => {
    return {families: BANK_FAMILIES, bank: resumeBank(store), choices: bankChoices(store)};
  });
  app.put('/api/v1/startups/resume-bank', {schema: {body: {type: 'object', additionalProperties: false, required: ['family', 'sha'], properties: {family: {enum: [...BANK_FAMILIES]}, sha: {type: ['string', 'null'], maxLength: 64}}}}}, async req => {
    const {family, sha} = req.body as {family: string; sha: string | null};
    if (sha && !db.prepare('SELECT 1 FROM artifacts WHERE pdf_sha256=? AND approved_at IS NOT NULL').get(sha)) fail('Choose one of your approved resumes.', 422);
    const next = {...resumeBank(store), [family]: sha}; if (!sha) delete (next as any)[family];
    db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(BANK, JSON.stringify(next));
    return {bank: resumeBank(store)};
  });
  // SEC Form D (formd.ts): off until you give the contact address SEC asks automated clients for; sent to sec.gov only.
  app.get('/api/v1/startups/formd', async () => { const {email, last, pausedUntil} = formdSetting(store); return {email: email || null, last: last || null, pausedUntil: pausedUntil || null}; });
  app.put('/api/v1/startups/formd', {schema: {body: {type: 'object', additionalProperties: false, required: ['email'], properties: {email: {type: ['string', 'null'], maxLength: 200}}}}}, async req => {
    const email = (req.body as {email: string | null}).email?.trim() || null;
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('That email address is not valid.');
    const s = formdSetting(store); if (email) s.email = email; else delete s.email; saveFormd(store, s);
    if (email) store.enqueue('formd', 'sec', `now:${Date.now()}`);
    return {email};
  });
  // Pick one from the pool for today yourself; it counts toward the day's minimum.
  app.post('/api/v1/startups/:key/pick', {schema: {body: {type: 'object', additionalProperties: false}}}, async req => {
    const g = lead((req.params as {key: string}).key); if (g.status === 'skip') fail('That startup was skipped.', 409);
    db.prepare('UPDATE targets SET picked_on=?, updated_at=? WHERE company_key=?').run(dayOf(Date.now()), Date.now(), g.company_key);
    return {ok: true};
  });
}
