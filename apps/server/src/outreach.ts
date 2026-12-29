import {createHash} from 'node:crypto';
import {bareUrl} from './names.ts';
// R3 outreach (production plan F09–F11): people across jobs, drafts grounded in sourced facts, LinkedIn copy/open,
// replies, and startup targets. Nothing is ever sent from here: you copy a draft, send it yourself, then mark it sent.
// No contact is guessed or looked up; people are the ones you add. A draft must name a reason found in the company's
// brief sources or the job description and one proof point from your KB, and passes the same checks as written answers.
import {careerOf} from './classify.ts';
import {stagesOf} from './stage.ts';
import {background} from './model-queue.ts';
import type {FastifyInstance} from 'fastify';
import {jobOfPost} from './posts.ts';
import {WORDINGS} from './wording-results.ts';
import type {Store} from './store.ts';
import {id} from './db.ts';
import {factWhere, kbJson, kbText} from './studio.ts';
import {buildCompanyBrief, companyKey, startupSignalSkills} from './briefs.ts';
import {cancelOnEdit} from './sending.ts';
import {httpUrl} from './fetch.ts';
import {productIdea, siteCheck, type Get} from './proof.ts';
import {factBacked, factOwners, norm, ollamaJson, quoted, reviewDraft, skillsIn, topFacts, unlabeledMention} from './answers.ts';

const DAY = 86400000;
type Ask = (prompt: string) => Promise<any>;
const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
// Shared mailboxes are not people: an intro to careers@ or no-reply@ is never drafted.
// Mailboxes, not people. marketing@, ask@, inquiries@, manager@, recruit@ and software@ had been saved from
// sites and posts as people named "Marketing", "Ask"…, and one was sent by rule; they are mailboxes too.
export const ROLE_MAILBOX = /^(no-?reply|noreply|do-?not-?reply|donotreply|careers|jobs|recruiting|recruitment|recruit|recruiter|talent|hr|hiring|apply|applications|info|hello|contact|support|team|admin|office|press|sales|marketing|ask|inquiries|inquiry|enquiries|enquiry|manager|software|engineering|partnerships|partners|business|bd|growth|ops|operations|legal|privacy|security|billing|accounts|media|events|community|feedback|help|general|mail|email)@/i;
const busDays = (from: number, n: number) => { const d = new Date(from); while (n > 0) { d.setDate(d.getDate() + 1); if (d.getDay() % 6) n--; } return d.getTime(); };
// client_idea: freelance help offered to a company from its sourced signal, never about a posted job.
const INTENTS = ['intro', 'posted_role', 'hiring_inquiry', 'client_idea', 'follow_up'] as const;
const signalKinds = ['hiring', 'launch', 'intro', 'stealth'] as const;

// One person per company: the same email, profile link or name at the same company is the same person (merged, blanks
// filled in, nothing overwritten).
// The name to greet someone by: no title ("Dr."), no credentials after a comma ("Masumi Bhatt,PharmD"), nothing in
// brackets, and a name written all in capitals or all in lower case set right ("NIKHILESH" → "Nikhilesh").
// Shared inboxes a tiny startup's founders read (owner's decision docs/STARTUPS.md §13). Allowed only when
// written in the post or on the company's own site (never guessed), and only at a startup under 15 people or when the
// hiring post itself names that address as the way to apply. A named person always comes first.
export const SHARED_OK = /^(founders?|team|hello|hi|jobs|careers|hiring)@/i;
// "11-50 employees" → 50, "about 20 people" → 20: the largest number a brief or YC quoted.
export const teamSize = (v: unknown) => { const n = (String(v ?? '').replace(/,/g, '').match(/\d+/g) || []).map(Number).filter(x => x > 0 && x < 1e6);
  return n.length ? Math.max(...n) : null; };
export function sharedInboxOk(store: Store, email: string | null | undefined, key: string | null | undefined) {
  if (!email || !key || !SHARED_OK.test(email)) return false;
  const g = store.db.prepare("SELECT signal_text, json_extract(details_json,'$.teamSize') yc FROM targets WHERE company_key=?").get(key) as any;
  if (g?.signal_text && String(g.signal_text).toLowerCase().includes(email.toLowerCase()) && /^(jobs|careers|hiring)@/i.test(email)) return true;
  const brief = store.db.prepare("SELECT json_extract(brief_json,'$.facts.teamSize.value') v FROM company_briefs WHERE company_key=?").get(key) as any;
  const size = teamSize(brief?.v) ?? (typeof g?.yc === 'number' && g.yc > 0 ? g.yc : null);
  return size !== null && size < 15;
}
// A shared mailbox that may not be written to: every one, except the startup inboxes above.
export const mailboxBlocked = (store: Store, email: string | null | undefined, key: string | null | undefined) => !!email && ROLE_MAILBOX.test(email) && !sharedInboxOk(store, email, key);
export const isSharedInbox = (c: {email?: string | null; role?: string | null}) => c.role === 'Shared inbox' || (!!c.email && SHARED_OK.test(c.email));

export function firstName(full: string) {
  const w = String(full || '').split(',')[0].replace(/\(.*?\)/g, ' ').replace(/[^\p{L}\s'.-]/gu, ' ').trim().split(/\s+/)
    .filter(x => !/^(dr|mr|mrs|ms|mx|prof|sir)\.?$/i.test(x))[0] || '';
  return w && (w === w.toUpperCase() || w === w.toLowerCase()) ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w;
}
// A headline LinkedIn shows in place of one ("· 2,790 followers", "500+ connections") is not a headline.
export const realHeadline = (h: string | null | undefined) => { const t = String(h || '').trim(); return !t || /^[·•\s]*[\d,.+]+\s*(followers?|connections?)\b/i.test(t) || /^[·•]/.test(t) ? '' : t; };

// source: 'user' for a person you added; 'post' for a hiring post's author or an address their post gave, 'site' for an
// address on the company's own site (startup-prep.ts).
export function addPerson(store: Store, p: {company: string; name: string; role?: string | null; email?: string | null; profileUrl?: string | null; relationship: string; jobId?: string | null; source?: 'user' | 'post' | 'site'}) {
  const db = store.db, key = companyKey(p.company), email = (p.email || '').trim().toLowerCase() || null, url = bareUrl(p.profileUrl) || null;
  if (!key || !p.name.trim()) fail('Enter a company and person name.');
  if (p.profileUrl) httpUrl(p.profileUrl);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('That email address is not valid.');
  if (email && mailboxBlocked(store, email, key)) fail(`${email} is a shared mailbox, not a person. Add a person's own address, or leave it blank (a startup's founders@ or jobs@ is allowed when it has under 15 people or its post gives that address).`);
  const same = (db.prepare('SELECT * FROM contacts WHERE company_key=?').all(key) as any[]).find(c =>
    (email && (c.email || '').toLowerCase() === email) || (url && bareUrl(c.profile_url) === url) || norm(c.name) === norm(p.name));
  if (same) {
    db.prepare('UPDATE contacts SET role=coalesce(role,?), email=coalesce(email,?), profile_url=coalesce(profile_url,?), job_id=coalesce(job_id,?), company_name=coalesce(company_name,?) WHERE id=?').run(p.role || null, email, p.profileUrl || null, p.jobId || null, p.company.trim(), same.id);
    return {id: same.id as string, merged: true};
  }
  const cid = id();
  db.prepare('INSERT INTO contacts (id,job_id,company_id,company_key,name,role,email,profile_url,relationship,source,created_at,company_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(cid, p.jobId || null, p.jobId ? (db.prepare('SELECT company_id FROM jobs WHERE id=?').get(p.jobId) as any)?.company_id ?? null : null, key, p.name.trim(), p.role || null, email, p.profileUrl || null, p.relationship, p.source || 'user', Date.now(), p.company.trim());
  return {id: cid, merged: false};
}

// Everyone you are writing to at a company right now (sent or copied in 30 days, no reply), except this person.
export function overlap(store: Store, key: string, except: string, now = Date.now()) {
  return (store.db.prepare(`SELECT DISTINCT c.name FROM contacts c JOIN messages m ON m.contact_id=c.id WHERE c.company_key=? AND c.id<>? AND m.direction='out' AND m.state IN ('copied','sent') AND m.created_at>=?
    AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.contact_id=c.id AND r.direction='in')`).all(key, except, now - 30 * DAY) as {name: string}[]).map(r => r.name);
}

// Why a reminder to follow up is closed, for the person's card.
const NO_FOLLOWUP: Record<string, string> = {job_skipped: 'you skipped the job', posting_closed: 'the posting was taken down', no_answer_30d: 'no answer in 30 days',
  reply_received: 'a reply came', followed_up: 'you followed up', user: 'you marked it done', offer: 'you have an offer', bounced: 'the email bounced'};
// The next useful thing for one person, from their messages. A follow-up is asked for only while its reminder is open, as
// on Today (this counted days by itself, and asked for 188 follow-ups Studio had closed).
function nextFor(c: any, msgs: any[], now: number, reminder: {due: number | null; closed: string | null}) {
  if (c.do_not_contact) return 'Do not contact';
  // Once they've replied, only what you wrote after their last message counts: a draft, then waiting on them.
  const lastIn = msgs.findLastIndex(m => m.direction === 'in');
  if (lastIn >= 0) { const answer = msgs.slice(lastIn + 1).filter(m => m.direction === 'out').at(-1);
    if (!answer) return 'They replied: answer them';
    if (answer.state === 'draft') return 'Review the draft, then copy it';
    if (answer.state === 'copied') return 'Did you send it? Mark it sent';
    return 'Wait for their answer'; }
  const out = msgs.filter(m => m.direction === 'out'), last = out.at(-1);
  if (!last) return 'Write a first message';
  if (last.state === 'draft') return 'Review the draft, then copy it';
  if (last.state === 'copied') return 'Did you send it? Mark it sent';
  if (last.state === 'bounced') return 'The email bounced: find another way to reach them';
  if (reminder.due === null) return reminder.closed ? `No follow-up needed: ${NO_FOLLOWUP[reminder.closed] || 'the application is closed'}`
    : out.filter(m => m.state === 'sent').length >= 2 ? 'Two messages, no reply: leave it' : 'Wait for their answer';
  const today = new Date(now); today.setHours(23, 59, 59, 999); // due by the end of today, as Today counts it
  return reminder.due <= today.getTime() ? 'No reply in 5 business days: follow up once' : `Wait for a reply (follow up after ${new Date(reminder.due).toLocaleDateString('en-US', {month: 'short', day: 'numeric'})})`;
}

// Your projects and work that match what a company builds: KB facts sharing skills with its postings' stack.
export function projectMap(stack: {term: string; postings: number}[], n = 3) {
  const f = kbJson('facts.json'), weight = new Map(stack.map(s => [s.term, s.postings]));
  return (f.facts as any[]).map(x => ({x, terms: (x.skills || []).filter((k: string) => weight.has(k))})).filter(r => r.terms.length)
    .map(r => ({...r, score: r.terms.reduce((t: number, k: string) => t + weight.get(k)!, 0)})).sort((a, b) => b.score - a.score).slice(0, n)
    .map(r => ({fact: r.x.id, where: factWhere(f.roles, r.x.role), text: r.x.how, matches: r.terms}));
}

// One open LinkedIn conversation against what Studio has on record for that person. The thread is read from the first
// message Studio already has (anything before it is older conversation, not Studio's business). After that: a
// message of yours whose text differs from the record corrects it (you edited it before sending), one of yours that
// isn't on record was sent by hand (a follow-up), and one of theirs that isn't on record is a reply. A reply you
// recorded by hand with no text takes the first unrecorded one. With nothing on record visible (LinkedIn shows a
// connection note outside the thread), only a last message of theirs counts, as before.
type Said = {from: 'me' | 'them'; text: string};
const PLACEHOLDER = '(reply recorded)';
export function reconcileThread(recorded: {id: string; direction: string; body: string}[], thread: Said[]) {
  const same = (a: string, b: string) => { const x = norm(a), y = norm(b); if (!x || !y) return false;
    if (x === y || x.startsWith(y.slice(0, 80)) || y.startsWith(x.slice(0, 80))) return true;
    const A = new Set(x.split(' ')), B = new Set(y.split(' ')); let n = 0; for (const w of A) if (B.has(w)) n++;
    return n / Math.max(A.size, B.size) >= 0.6; };
  const mine = recorded.filter(r => r.direction === 'out'), theirs = recorded.filter(r => r.direction === 'in' && r.body !== PLACEHOLDER);
  const blank = recorded.filter(r => r.direction === 'in' && r.body === PLACEHOLDER), used = new Set<string>();
  // added: what isn't on record yet, in the thread's order (so the timeline reads like the conversation).
  const result = {corrected: [] as {id: string; body: string}[], sent: [] as string[], replies: [] as string[], added: [] as Said[]};
  const anchor = thread.findIndex(m => (m.from === 'me' ? mine : theirs).some(r => same(r.body, m.text)));
  if (anchor < 0) {
    const last = thread.at(-1);
    if (last?.from === 'them' && !theirs.some(r => same(r.body, last.text))) blank[0] ? result.corrected.push({id: blank[0].id, body: last.text}) : (result.replies.push(last.text), result.added.push(last));
    return result;
  }
  for (const m of thread.slice(anchor)) {
    const r = (m.from === 'me' ? mine : theirs).find(x => !used.has(x.id) && same(x.body, m.text));
    if (r) { used.add(r.id); if (m.from === 'me' && norm(r.body) !== norm(m.text)) result.corrected.push({id: r.id, body: m.text}); continue; }
    const b = m.from === 'them' && blank.find(x => !used.has(x.id));
    if (b) { used.add(b.id); result.corrected.push({id: b.id, body: m.text}); continue; }
    (m.from === 'me' ? result.sent : result.replies).push(m.text); result.added.push(m);
  }
  return result;
}

// The people helpers the routes and the overnight preparation (startups.ts) share.
const personOf = (store: Store, cid: string) => store.db.prepare('SELECT * FROM contacts WHERE id=?').get(cid) as any || fail('Person not found.', 404);
const companyOfPerson = (store: Store, c: any) => (store.db.prepare('SELECT company FROM targets WHERE company_key=?').get(c.company_key) as any)?.company || (c.job_id && store.job(c.job_id)?.company) || c.company_name || c.company_key || '';
const hiddenBefore = (store: Store) => { const r = store.db.prepare("SELECT value_json FROM app_settings WHERE key='outreach_drafts_hidden_before'").get() as any; return r ? Number(JSON.parse(r.value_json)) || 0 : 0; };
// Sending by rule (send-rule.ts): a draft written by this code, unedited, is the template you approved once. The version
// changes whenever the wording rules here change, so an approval never covers words you haven't seen.
export const RULE_VERSION = 2;
export const ruleSha = (subject: string | null, body: string) => createHash('sha256').update(`${subject || ''}\n${body}`).digest('hex');
export type DraftAsk = {intent: typeof INTENTS[number]; channel: 'email' | 'linkedin'; jobId?: string};
// One draft for one person: rule-written from their own words (the post, the posting) and one fact, never sent.
// POST /contacts/:id/draft, and the overnight preparation of tomorrow's startups.
export function draftMessage(store: Store, contactId: string, b: DraftAsk, t = Date.now()) {
  const db = store.db, now = () => t, person = (cid: string) => personOf(store, cid), companyOf = (c: any) => companyOfPerson(store, c), draftsHiddenBefore = () => hiddenBefore(store);
  const c = person(contactId);
  if (c.do_not_contact) fail('This person is marked Do not contact.', 409);
  if (b.channel === 'email' && (!c.email || c.email_status === 'bounced')) fail('This person needs a usable email address.', 409);
  if (db.prepare("SELECT 1 FROM sends WHERE contact_id=? AND state IN ('queued','held','sending','unknown')").get(c.id)) fail('Resolve the existing email before starting another draft.', 409);
  if (db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='out' AND state IN ('draft','copied') AND created_at>=?").get(c.id, draftsHiddenBefore())) fail('Review the existing draft first.', 409);
  const prior = db.prepare("SELECT * FROM messages WHERE contact_id=? AND direction='out' AND sent_at IS NOT NULL ORDER BY sent_at").all(c.id) as any[];
  if (db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='in'").get(c.id)) fail('They replied. Continue in the existing conversation.', 409);
  const first = prior[0];
  if (b.intent === 'follow_up') {
    if (prior.length !== 1 || first.state !== 'sent' || first.channel !== b.channel || busDays(first.sent_at, 5) > now()) fail('A follow-up requires one sent message on this channel, with five business days elapsed.', 409);
    if (b.jobId && b.jobId !== first.job_id) fail('Follow up about the original opportunity.', 409);
  } else if (prior.length) fail('A previous message exists. Follow up in the same conversation.', 409);
  const key = c.company_key || companyKey(companyOf(c));
  const lead = db.prepare('SELECT * FROM targets WHERE company_key=?').get(key) as any;
  const jobId = b.intent === 'follow_up' ? first.job_id : b.jobId || null;
  const job = jobId ? store.job(jobId) : null;
  const alias = ['intro', 'stealth'].includes(lead?.signal_kind);
  if (jobId && (!job || ((alias || companyKey(job.company) !== key) && lead?.linked_job_id !== jobId))) fail('Choose a job linked to this company.', 409);
  if (job?.availability === 'closed_confirmed' || job?.userState === 'dismissed') fail('This job is no longer open for outreach.', 409);
  if (b.intent === 'posted_role' && !job) fail('Choose the job you are writing about.', 422);
  if (b.intent === 'client_idea' && job) fail('A freelance pitch is about the company\'s own work: choose Company signal, not a job.', 422);
  // A LinkedIn note about a job is written on their profile by the ✦ Studio draft button; Studio drafts LinkedIn only for a lead with no job.
  if (b.channel === 'linkedin' && job) fail('For a job, write the LinkedIn note with the ✦ Studio draft button on their LinkedIn profile.', 409);
  if (b.intent === 'intro' && !['known', 'referral'].includes(c.relationship)) fail('Use an introduction request for a known contact or referral.', 422);
  const company = job?.company || companyOf(c);
  const signal = lead?.signal_text as string | undefined;
  const relevant = job?.description || signal;
  if (b.intent !== 'follow_up' && !relevant) fail('Add a sourced startup signal or select a job before writing.', 422);
  const proof = relevant ? topFacts(relevant, 1)[0] ?? (!job ? topFacts([...startupSignalSkills(relevant)].join(', '), 1)[0] : null) : null;
  if (b.intent !== 'follow_up' && !proof) fail('No candidate evidence matches this signal. Add the specific technical work or choose a better-matched opportunity.', 422);
  const kb = proof && kbJson('facts.json');
  const claim = proof && kb.facts.find((f: any) => f.id === proof.id);
  const line = claim?.bullets?.[0];
  const bullet = (typeof line === 'string' ? line : line?.text)?.replace(/\\textbf\{([^}]+)\}/g, '$1').replace(/\\%/g, '%').trim();
  const role = claim && kb.roles[claim.role], owner = role?.employer, unpaid = role?.volunteer;
  const proofLine = bullet ? `${owner ? `${unpaid ? 'As a volunteer at' : 'At'} ${owner}` : 'In a personal project'}, I ${bullet[0].toLowerCase() + bullet.slice(1).replace(/[. ]+$/, '')}.`
    : claim?.how ? `My ${unpaid ? 'volunteer ' : ''}work${owner ? ` at ${owner}` : ' on a personal project'} included ${claim.how.replace(/[. ]+$/, '')}.` : '';
  // Proof of work: what a look at their homepage found (Check their site on the target), for a note with no job.
  // And the product idea (Suggest an idea), quoting their page, which comes first: it shows more than a site fix.
  const pw = !job && b.intent !== 'follow_up' && lead?.proof_json ? JSON.parse(lead.proof_json) : {}, found: string[] = (pw.findings || []).slice(0, 2), idea = pw.idea;
  const proofOfWork = (idea ? `\n\nReading your page, I saw “${idea.quote}”. ${idea.text}` : '')
    + (found.length ? `\n\nI also took a quick look at your website and noticed that ${found.join(', and ')}. These are quick fixes I would be glad to help with.` : '');
  const shared = isSharedInbox(c);
  // A shared school or employer opens the note (STARTUP-FLOW phase 3): the one connection you may name, never a claim
  // to know them.
  const [tieKind, tieName] = !shared && typeof c.mutual === 'string' ? c.mutual.split(/:(.*)/) : [];
  const tie = tieKind === 'school' && tieName ? `I’m a fellow ${tieName} alum. ` : tieKind === 'company' && tieName ? `I also worked at ${tieName}. ` : '';
  const subject = b.intent === 'follow_up' ? first.subject : b.intent === 'client_idea' ? `An idea for ${company}` : shared && job ? `Application: ${job.title}` : job ? `${job.title} at ${company}` : `Engineering at ${company}`;
  const claimSkills = new Set<string>(claim?.skills || []);
  // From a signal, one sentence too (Pond's quoted its HN header "Pond AI | San Francisco | Onsite | https://…"):
  // the one sharing the proof's skills, else the first that isn't a "Company | Place | Onsite" line.
  const lines = (t: string, split: RegExp) => t.split(split).map(x => x.trim()).filter(x => x && !(x.split('|').length > 2));
  const said = job ? lines(job.description, /\n+/) : signal ? lines(signal, /\n+|(?<=[.!?])\s+/) : [];
  const excerpt = (said.find(x => [...skillsIn(x)].some(k => claimSkills.has(k))) ?? (job ? undefined : said[0]))?.slice(0, 240).trim();
  // Their own post on Hacker News: say so (Pond's asked "mention HN").
  const hn = !job && /news\.ycombinator\.com/.test(lead?.signal_url || '');
  const opening = hn ? `I saw your post on Hacker News about ${company}.` : b.intent === 'client_idea' ? `I came across ${company} and read about what your team is building.` : job ? (db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(job.id) ? `I just applied for the ${job.title} role at ${company}.` : `I’m interested in the ${job.title} role at ${company}.`) : lead?.signal_kind === 'intro' || lead?.signal_kind === 'stealth' ? 'I’m reaching out about the team you mentioned.' : `I’m reaching out about the work at ${company}.`;
  const quote = excerpt && `“${excerpt.replace(/[.!?]+$/, '')}”`;
  const detail = job || !quote ? '' : hn ? ` You wrote: ${quote}.` : ` The description I saw mentioned ${quote}.`;
  const asks = {intro: 'Would you be comfortable introducing me to the person leading this work?', posted_role: 'Would you be open to a brief conversation about the role?', hiring_inquiry: 'Are you planning to hire an engineer for this work in the next few months?',
    client_idea: 'Would you be open to me sharing a few ideas for how I could help with this, on a freelance or contract basis?'};
  // A shared inbox is greeted as a team and asked to pass the note on (§13 email rules).
  const name = shared ? `${company} team` : firstName(c.name);
  // The posting identifies the role; a single work link supports the proof in the first message.
  const profile = kbJson('profile.json'), me = profile.name?.preferred || profile.name?.first || '', links = profile.links || {};
  const project = claim && kb.projects?.[claim.role];
  const workLink = owner ? links.linkedin || links.website : project?.repo || links.github || links.website;
  const signoff = b.channel === 'email' ? `\n\nThanks,\n${me}${b.intent === 'follow_up' ? '' : workLink ? `\n${workLink}` : ''}`
    : b.intent === 'follow_up' || !links.website ? '' : `\n\nPortfolio: ${links.website}`;
  const posting = job?.url ? `\n\nThe posting: ${job.url}` : '';
  const previous = b.intent === 'follow_up' ? JSON.parse(first.outreach_evidence || '{}') : {};
  const firstClaim = previous.claimId, fk = firstClaim && kbJson('facts.json');
  const firstRole = fk && fk.roles[fk.facts.find((f: any) => f.id === firstClaim)?.role], firstAt = firstRole?.employer;
  const followUpAsk = shared ? 'Could you pass this along to the person leading engineering hiring?'
    : job ? asks.posted_role : previous.intent === 'client_idea' ? asks.client_idea : asks.hiring_inquiry;
  const reason = firstAt ? ` I am still interested, and I think my ${firstRole.volunteer ? 'volunteer ' : ''}work at ${firstAt} could be useful to the team.` : '';
  const body = b.intent === 'follow_up'
    ? `Hi ${name}, I wanted to follow up on my earlier note${job ? ` about the ${job.title} role` : ` about engineering at ${company}`}.${reason} ${followUpAsk}${posting}${signoff}`
    : `Hi ${name}, ${tie}${opening}${detail}\n\n${proofLine}${proofOfWork}\n\n${shared ? 'Could you pass this along to the person leading engineering hiring?' : asks[job && b.intent === 'hiring_inquiry' ? 'posted_role' : b.intent]}${posting}${signoff}`;
  const evidence = {rule: RULE_VERSION, ruleSha: ruleSha(subject, body), intent: b.intent, claimId: proof?.id || null, excerpt: excerpt || null, sourceUrl: job?.url || lead?.signal_url || null,
    sourceKind: job ? 'posting' : lead?.signal_kind || null, leadKind: lead?.signal_kind || null, sourceDate: job ? null : lead?.signal_at || null, priorMessageId: b.intent === 'follow_up' ? first.id : null, siteFindings: found.length ? found : null, idea: idea || null};
  const mid = id();
  db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at,outreach_evidence) VALUES (?,?,?,?,'out','draft',?,?,?,?)")
    .run(mid, jobId, c.id, b.channel, b.channel === 'email' ? subject : null, body, now(), JSON.stringify(evidence));
  return {id: mid, evidence};
}

export function outreach(app: FastifyInstance, store: Store, deps: {ask?: Ask; now?: () => number; get?: Get} = {}) {
  const db = store.db, now = deps.now || (() => Date.now());
  const ask: Ask = deps.ask || (p => ollamaJson(process.env.OLLAMA_URL || 'http://127.0.0.1:11434', process.env.RESUME_MODEL || 'qwen3:14b', p, 'outreach'));
  const person = (cid: string) => personOf(store, cid);
  const companyOf = (c: any) => companyOfPerson(store, c);

  const draftsHiddenBefore = () => hiddenBefore(store);
  // One name per company (phase 6: "abbvie" and "AbbVie" were two companies): every person at a company shows
  // the same name, a written-out one ("AbbVie") over a bare key ("abbvie").
  const oneName = <T extends {company: string; companyKey: string}>(people: T[]) => { const best = new Map<string, string>();
    for (const p of people) { const b = best.get(p.companyKey); if (!b || b === b.toLowerCase() && p.company !== p.company.toLowerCase()) best.set(p.companyKey, p.company); }
    return people.map(p => ({...p, company: best.get(p.companyKey) || p.company})); };
  app.get('/api/v1/people', async req => {
    const t = now(), jobs = store.jobs();
    // Jobs by company, once: each person compared every job's company before (542 × 6,700, 1 s per open).
    const byCompany = new Map<string, typeof jobs>(), order = new Map(jobs.map((j, i) => [j.id, i]));
    for (const j of jobs) { const k = companyKey(j.company); byCompany.set(k, [...byCompany.get(k) || [], j]); }
    const q = req.query as {company?: string; id?: string};
    const filter = companyKey(String(q.company || ''));
    return {people: oneName((db.prepare(q.id ? 'SELECT * FROM contacts WHERE id=?' : 'SELECT * FROM contacts ORDER BY created_at DESC').all(...(q.id ? [q.id] : [])) as any[]).filter(c => q.id || !filter || (c.company_key || companyKey(companyOf(c))) === filter).map(c => {
      const archivedDrafts = db.prepare("SELECT id, subject, body, created_at FROM messages WHERE contact_id=? AND direction='out' AND channel='linkedin' AND state='draft' AND created_at<? ORDER BY created_at DESC, rowid DESC").all(c.id, draftsHiddenBefore());
      // Archived drafts remain available separately and do not block a new conversation.
      const msgs = (db.prepare("SELECT id, job_id, channel, direction, state, subject, body, created_at, sent_at, outreach_evidence FROM messages WHERE contact_id=? AND NOT (state='draft' AND created_at<?) ORDER BY created_at, rowid").all(c.id, draftsHiddenBefore()) as any[])
        .map(({outreach_evidence, ...m}) => ({...m, evidence: outreach_evidence ? JSON.parse(outreach_evidence) : null}));
      const key = c.company_key || companyKey(companyOf(c));
      const sends = db.prepare('SELECT id, message_id, state, reason, due_at, sent_at, subject FROM sends WHERE contact_id=? ORDER BY approved_at').all(c.id);
      const target = db.prepare('SELECT linked_job_id,signal_kind FROM targets WHERE company_key=?').get(key) as {linked_job_id: string | null; signal_kind: string | null} | undefined;
      const alias = ['intro', 'stealth'].includes(target?.signal_kind || '');
      const linked = target?.linked_job_id ? jobs.filter(j => j.id === target.linked_job_id) : [];
      const roles = [...new Set([...(alias ? [] : byCompany.get(key) || []), ...linked])].sort((a, b) => order.get(a.id)! - order.get(b.id)!).filter(j => j.availability !== 'closed_confirmed' && j.userState !== 'dismissed').map(j => ({id: j.id, title: j.title}));
      const followups = db.prepare("SELECT * FROM followups WHERE contact_id=? AND state='pending' ORDER BY due_at").all(c.id);
      return {...c, company: companyOf(c), followups, messages: msgs, archivedDrafts, sends, roles, lastTouch: msgs.reduce((x, m) => Math.max(x, m.sent_at || (m.direction === 'in' ? m.created_at : 0)), 0) || null,
        next: nextFor(c, msgs, t, {due: (followups as any[]).find(f => f.kind === 'message')?.due_at ?? null,
          closed: (db.prepare("SELECT closed_reason r FROM followups WHERE contact_id=? AND kind='message' AND state!='pending' ORDER BY closed_at DESC LIMIT 1").get(c.id) as {r: string | null} | undefined)?.r ?? null}), alsoWriting: overlap(store, key, c.id, t), companyKey: key};
    }))};
  });
  // A person at a company (a target or any company), not tied to one job.
  app.post('/api/v1/people', {schema: {body: {type: 'object', additionalProperties: false, required: ['company', 'name', 'relationship'], properties: {
    company: {type: 'string', minLength: 1, maxLength: 300}, name: {type: 'string', minLength: 1, maxLength: 200}, role: {type: 'string', maxLength: 200}, email: {type: 'string', maxLength: 320}, profileUrl: {type: 'string', maxLength: 2000},
    relationship: {enum: ['known', 'referral', 'recruiter', 'hiring_manager', 'public', 'unverified']}, jobId: {type: 'string', maxLength: 64}}}}}, async req => {
    const b = req.body as any, job = b.jobId && store.job(b.jobId);
    if (b.jobId && !job) fail('Job not found.', 404);
    if (job && companyKey(job.company) !== companyKey(b.company)) fail('That job belongs to a different company.', 409);
    return addPerson(store, b);
  });
  app.patch('/api/v1/contacts/:id', {schema: {body: {type: 'object', additionalProperties: false, properties: {
    doNotContact: {type: 'boolean'}, emailStatus: {enum: ['unverified', 'confirmed', 'bounced']}, role: {type: 'string', maxLength: 200}, profileUrl: {type: 'string', maxLength: 2000},
    relationship: {enum: ['known', 'referral', 'recruiter', 'hiring_manager', 'public', 'unverified']}, notes: {type: 'string', maxLength: 2000}}}}}, async req => {
    const c = person((req.params as any).id), b = req.body as any;
    if (b.profileUrl) httpUrl(b.profileUrl);
    db.prepare('UPDATE contacts SET do_not_contact=?, email_status=?, role=?, profile_url=?, relationship=?, notes=? WHERE id=?').run(
      b.doNotContact === undefined ? c.do_not_contact : b.doNotContact ? 1 : 0, b.emailStatus ?? c.email_status, b.role ?? c.role, b.profileUrl ?? c.profile_url, b.relationship ?? c.relationship, b.notes ?? c.notes, c.id);
    return {ok: true};
  });
  app.post('/api/v1/contacts/:id/draft', {schema: {body: {type: 'object', additionalProperties: false, required: ['intent', 'channel'], properties: {
    intent: {enum: INTENTS}, channel: {enum: ['email', 'linkedin']}, jobId: {type: 'string', maxLength: 64}}}}}, async req =>
    draftMessage(store, (req.params as any).id, req.body as DraftAsk, now()));
  // Edit a draft before you copy it.
  app.put('/api/v1/messages/:id', {schema: {body: {type: 'object', additionalProperties: false, required: ['body'], properties: {body: {type: 'string', minLength: 1, maxLength: 20000}, subject: {type: 'string', maxLength: 500}}}}}, async req => {
    const m = db.prepare('SELECT * FROM messages WHERE id=?').get((req.params as any).id) as any || fail('Message not found.', 404);
    if (m.direction !== 'out' || !['draft', 'copied'].includes(m.state)) fail('Only an unsent draft can be edited.', 409);
    if (db.prepare("SELECT 1 FROM sends WHERE message_id=? AND state IN ('sending','unknown')").get(m.id)) fail('Resolve the email delivery before editing.', 409);
    const b = req.body as any; db.prepare('UPDATE messages SET body=?, subject=coalesce(?, subject) WHERE id=?').run(b.body, b.subject ?? null, m.id);
    if (b.body !== m.body || (b.subject ?? m.subject) !== m.subject) cancelOnEdit(store, m.id); // an approval covers the exact words
    return {ok: true};
  });
  // They replied (on LinkedIn, by email, in person): recorded, and every pending follow-up for them and their jobs stops.
  app.post('/api/v1/contacts/:id/reply', {schema: {body: {type: 'object', additionalProperties: false, properties: {body: {type: 'string', maxLength: 20000}, channel: {enum: ['email', 'linkedin', 'other']}, outcome: {enum: ['reply', 'qualified', 'referral_offered', 'referred', 'screen']}}}}}, async req => {
    const b = req.body as any; recordReply(person((req.params as any).id), b.body, b.channel, b.outcome);
    return {ok: true};
  });
  // ✦ Draft a reply (owner's request): the model answers what they last said, from the conversation, the job and
  // your facts, with the same fact checks as every LinkedIn draft. It lands as an ordinary draft (edit, Copy, Mark
  // sent); you send it yourself, Studio never does. What only you can say (times, links) and anything sensitive
  // (visa, sponsorship, citizenship, salary) is left in [brackets] for you, never written by the model.
  const SENSITIVE = /\b(visa|sponsor\w*|h-?1b|opt|green card|citizen\w*|authori[sz]\w*|salary|compensation|pay range|\$\s?\d)/i;
  // Your notes that got a reply (STARTUP-FLOW phase 8): the first note to a person, when they answered after it. Their
  // shape (length, opener, ask) is a hint to the rewrites below, and Insights shows them.
  const winners = () => (db.prepare(`SELECT m.id, m.channel, m.body, c.name, ifnull(c.company_name, c.company_key) company FROM messages m JOIN contacts c ON c.id=m.contact_id
    WHERE m.direction='out' AND m.state='sent' AND m.sent_at IS NOT NULL AND m.id=(SELECT id FROM messages x WHERE x.contact_id=m.contact_id AND x.direction='out' AND x.state='sent' ORDER BY x.sent_at, x.rowid LIMIT 1)
      AND EXISTS (SELECT 1 FROM messages r WHERE r.contact_id=m.contact_id AND r.direction='in' AND r.created_at>=m.sent_at) ORDER BY m.sent_at DESC LIMIT 20`).all() as any[]);
  app.get('/api/v1/outreach/winners', async () => { const w = winners(), words = (t: string) => t.split(/\s+/).filter(Boolean).length;
    return {notes: w.slice(0, 5).map(x => ({...x, words: words(x.body)})), medianWords: w.length ? w.map(x => words(x.body)).sort((a, b) => a - b)[Math.floor(w.length / 2)] : null}; });
  // Make it stronger (phase 8): Shorter, More specific to them, Add my best proof. The rewrite isn't saved: you see both
  // and keep one. It goes through every draft's checks (numbers, skills, employers, tools from your facts; no visa or pay;
  // the same links kept), and fails rather than return something unchecked.
  const HOW = {shorter: 'Make it shorter: about half the length, at most 70 words for an email or 280 characters for a LinkedIn note. Keep the greeting, the one ask, the sign-off and every link exactly.',
    specific: 'Make it more specific to them: use one concrete detail from THEIR POST or COMPANY FACTS (what they build, a line they wrote), in plain words. Keep the greeting, the ask, the sign-off and every link exactly.',
    proof: 'Make the proof stronger: use the one result from CANDIDATE FACTS that best matches THEIR POST, with its real number and where it happened. Keep everything else, including the greeting, the ask, the sign-off and every link exactly.'} as const;
  app.post('/api/v1/messages/:id/rewrite', {schema: {body: {type: 'object', additionalProperties: false, required: ['how'], properties: {how: {enum: Object.keys(HOW)}, body: {type: 'string', maxLength: 20000}}}}}, async req => {
    const m = db.prepare('SELECT * FROM messages WHERE id=?').get((req.params as any).id) as any || fail('Message not found.', 404);
    if (m.direction !== 'out' || !['draft', 'copied'].includes(m.state)) fail('Only an unsent draft can be rewritten.', 409);
    const c = person(m.contact_id), b = req.body as {how: keyof typeof HOW; body?: string}, text = b.body || m.body;
    const job = m.job_id && store.job(m.job_id), lead = db.prepare('SELECT signal_text FROM targets WHERE company_key=?').get(c.company_key || companyKey(companyOf(c))) as any;
    const {sections, issues} = draftContext(job || {company: companyOf(c), title: 'open', description: lead?.signal_text || ''});
    const links: string[] = text.match(/https?:\/\/\S+/g) || [], words = (t: string) => t.split(/\s+/).filter(Boolean).length;
    const won = winners().slice(0, 2).map(w => `- ${w.body.replace(/\s+/g, ' ').slice(0, 400)}`);
    const prompt = [`Rewrite my ${m.channel === 'email' ? 'email' : 'LinkedIn message'} to ${c.name}${c.role ? ` (${c.role})` : ''} at ${companyOf(c)}. First person ("I"), plain words, no buzzwords, no flattery, no em dashes.`,
      HOW[b.how], 'Never state anything about work authorization, visa, sponsorship, citizenship, salary or pay. Never invent numbers, employers, tools or results: only CANDIDATE FACTS.',
      ...(won.length ? [`Notes of mine that got replies, for their shape only (length, opener, ask), not their facts:\n${won.join('\n')}`] : []),
      `MY DRAFT:\n${text}`, ...(lead?.signal_text ? [`THEIR POST:\n${String(lead.signal_text).slice(0, 1500)}`] : []), 'Return JSON {"text": "..."}.', ...sections].join('\n\n');
    const problems = (t: string) => !t ? ['missing text'] : [...issues(t), ...(/\bthe candidate\b/i.test(t) ? ['says "the candidate"'] : []),
      ...(SENSITIVE.test(t) && !SENSITIVE.test(text) ? ['it states something about visa, sponsorship, citizenship or pay'] : []),
      ...links.filter(l => !t.includes(l)).map(l => `dropped the link ${l}`), ...(b.how === 'shorter' && words(t) >= words(text) ? ['not shorter'] : [])];
    const write = async (extra = '') => { const d: any = await ask(prompt + extra).catch(() => null); return String(d?.text || '').trim(); };
    let out = await write(), p = problems(out);
    if (p.length) { out = await write(`\n\nYour last rewrite had these problems; fix every one:\n${p.join('\n')}`); p = problems(out); }
    if (p.length) fail(`No rewrite passed the checks (${p.join('; ')}). Your draft is unchanged.`, 422);
    return {text: out, words: words(out), was: words(text)};
  });
  app.post('/api/v1/contacts/:id/reply-draft', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async req => {
    const c = person((req.params as any).id);
    if (c.do_not_contact) fail('This person is marked Do not contact.', 409);
    const msgs = db.prepare("SELECT * FROM messages WHERE contact_id=? AND (state='sent' OR direction='in') ORDER BY coalesce(sent_at, created_at), rowid").all(c.id) as any[];
    const lastIn = msgs.filter(m => m.direction === 'in' && m.body !== PLACEHOLDER).at(-1);
    if (!lastIn) fail('Studio has no text of their reply. Open the LinkedIn conversation (Studio reads it), or paste it with Record reply.', 409);
    if (msgs.at(-1)?.direction === 'out') fail('You already answered their last message.', 409);
    if (db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='out' AND state IN ('draft','copied') AND created_at>=?").get(c.id, draftsHiddenBefore())) fail('Review the existing draft first.', 409);
    const jid = c.job_id || [...msgs].reverse().find(m => m.job_id)?.job_id, job = jid && store.job(jid);
    const lead = db.prepare('SELECT signal_text FROM targets WHERE company_key=?').get(c.company_key || companyKey(companyOf(c))) as any;
    // A lead with no job: the company's own signal stands in for the posting.
    const {sections, issues} = draftContext(job || {company: companyOf(c), title: 'open', description: lead?.signal_text || ''});
    const first = firstName(c.name) || c.name, profile = kbJson('profile.json'), me = profile.name?.preferred || profile.name?.first || '';
    const convo = msgs.filter(m => m.body !== PLACEHOLDER).map(m => `${m.direction === 'in' ? first : 'Me'}: ${m.body}`).join('\n\n');
    const prompt = [
      `Write my reply to ${first}${c.role ? ` (${c.role})` : ''} at ${companyOf(c)}${job ? `, in our conversation about the ${job.title} role` : ''}. Their last message ends CONVERSATION. Write as me, in the first person ("I"), never "the candidate".`,
      'Answer what they actually said. If they asked for something (my resume, a call, my availability), say yes plainly; anything only I can give (times, dates, links, documents) goes in [square brackets] for me to fill in.',
      'If they said they cannot help or are not the right person, thank them briefly and warmly and ask them for nothing more. If they offered to refer me or pass my profile on, thank them and offer to send whatever they need.',
      'Never state anything about work authorization, visa, sponsorship, citizenship, salary or pay. If they asked about one, write [your answer about …] in brackets instead.',
      `Start with "Hi ${first}," and end with my name, ${me || '[your name]'}. 20 to 90 words. Plain words, no buzzwords, no flattery, no em dashes, no stock phrases ("I hope this finds you well").`,
      'Mention my experience only if it answers them, and then only from CANDIDATE FACTS with real numbers. Never invent numbers, employers, tools or results.',
      'Return JSON {"text": "..."}.', `CONVERSATION:\n${convo}`, ...sections].join('\n\n');
    const problems = (text: string) => !text ? ['missing text'] : [...issues(text), ...(/\bthe candidate\b/i.test(text) ? ['says "the candidate"'] : []),
      ...(SENSITIVE.test(text.replace(/\[[^\]]*\]/g, ' ')) ? ['it states something about visa, sponsorship, citizenship or pay: leave that in [brackets]'] : [])];
    const write = async (extra = '') => { const d: any = await ask(prompt + extra).catch(() => null); return String(d?.text || '').trim(); };
    let text = await write(), p = problems(text);
    if (p.length) { text = await write(`\n\nYour last draft had these problems; fix every one:\n${p.join('\n')}`); p = problems(text); }
    if (p.length) fail(`No reply passed the fact checks (${p.join('; ')}). Write this one yourself.`, 422);
    const channel = [...msgs].reverse().find(m => m.direction === 'out')?.channel || (lastIn.channel === 'email' ? 'email' : 'linkedin');
    const subject = channel === 'email' ? (msgs.find(m => m.subject)?.subject ? `Re: ${msgs.find(m => m.subject).subject.replace(/^re:\s*/i, '')}` : null) : null;
    const mid = id();
    db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at,outreach_evidence) VALUES (?,?,?,?,'out','draft',?,?,?,?)")
      .run(mid, job ? job.id : null, c.id, channel, subject, text, now(), JSON.stringify({intent: 'reply', priorMessageId: lastIn.id}));
    return {id: mid, text};
  });
  function recordReply(c: any, body?: string, channel = 'other', outcome = 'reply', at?: number) {
    const t = at ?? now(), jobs = (db.prepare('SELECT DISTINCT job_id FROM messages WHERE contact_id=? AND job_id IS NOT NULL').all(c.id) as any[]).map(r => r.job_id).concat(c.job_id ? [c.job_id] : []);
    db.transaction(() => {
      db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at,outreach_evidence) VALUES (?,?,?,?,'in','received',?,?,?)").run(id(), c.job_id || jobs[0] || null, c.id, channel, body || '(reply recorded)', t, JSON.stringify({outcome}));
      db.prepare("UPDATE followups SET state='cancelled', closed_reason='reply_received', closed_at=? WHERE state='pending' AND (contact_id=? OR (kind='message' AND job_id IN (SELECT value FROM json_each(?))))").run(t, c.id, JSON.stringify([...new Set(jobs)]));
    })();
  }
  // A LinkedIn conversation you have open (linkedin.js reads that one thread, never another): reconciled with the
  // record, only for someone Studio recorded you messaging. Anyone else is ignored.
  // The same person when LinkedIn's header names them a little differently from the profile you messaged: credentials
  // ("Susan Addison, PHR"), pronouns ("(She/Her)"), a nickname in parentheses or an accent (such replies were
  // dropped). First and last name must match; the profile link, when both have one, is checked first above.
  const personKey = (n: string) => { const w = norm(String(n).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\([^)]*\)/g, ' ').split(/[,|•]/)[0]).split(' ').filter(Boolean);
    return w.length >= 2 ? `${w[0]} ${w.at(-1)}` : ''; };
  // Saved by first name only ("Akshada", while the header says "Akshada Patil"): the same first name and a saved
  // profile address that holds the header's last name (/in/akshada-patil-5135861b3/).
  const samePerson = (c: {name: string; profile_url?: string | null}, b: string) => { const k = personKey(c.name), h = personKey(b);
    if (k) return k === h;
    const [first, last] = h.split(' '), slug = norm(String(c.profile_url || '').split('/in/')[1] || '');
    return !!last && norm(c.name) === first && slug.split(' ').includes(first) && slug.split(' ').includes(last); };
  app.post('/api/v1/outreach/linkedin-thread', {schema: {body: {type: 'object', additionalProperties: false, required: ['name', 'messages'], properties: {
    name: {type: 'string', minLength: 1, maxLength: 200}, profileUrl: {type: 'string', maxLength: 2000},
    messages: {type: 'array', maxItems: 60, items: {type: 'object', additionalProperties: false, required: ['from', 'text'], properties: {from: {enum: ['me', 'them']}, text: {type: 'string', minLength: 1, maxLength: 8000}}}}}}}}, async req => {
    const b = req.body as any, name = String(b.name).split('•')[0].trim();
    const known = db.prepare(`SELECT c.* FROM contacts c WHERE EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=c.id AND m.channel='linkedin' AND m.direction='out' AND m.state='sent')`).all() as any[];
    const c = known.find(x => b.profileUrl && x.profile_url && bareUrl(x.profile_url) === bareUrl(b.profileUrl)) || known.find(x => norm(x.name) === norm(name)) || known.find(x => samePerson(x, name));
    if (!c) return {ok: true, known: false};
    const recorded = db.prepare("SELECT id, direction, body FROM messages WHERE contact_id=? AND channel IN ('linkedin','other') AND (state='sent' OR direction='in') ORDER BY coalesce(sent_at, created_at), rowid").all(c.id) as any[];
    const r = reconcileThread(recorded, b.messages);
    const t = now(), job = c.job_id || (db.prepare('SELECT job_id FROM messages WHERE contact_id=? AND job_id IS NOT NULL ORDER BY created_at DESC LIMIT 1').get(c.id) as any)?.job_id || null;
    db.transaction(() => {
      for (const x of r.corrected) db.prepare("UPDATE messages SET body=?, outreach_evidence=json_set(coalesce(outreach_evidence,'{}'),'$.fromThread',1) WHERE id=?").run(x.body.slice(0, 4000), x.id);
      // Your answer sent from a ✦ reply draft: that draft becomes the sent message (with the words as sent), not a copy.
      const reply = db.prepare("SELECT id FROM messages WHERE contact_id=? AND direction='out' AND state IN ('draft','copied') AND json_extract(outreach_evidence,'$.intent')='reply' ORDER BY created_at DESC").get(c.id) as any;
      const firstMine = r.added.findIndex(m => m.from === 'me');
      if (reply && firstMine >= 0) { const [m] = r.added.splice(firstMine, 1);
        db.prepare("UPDATE messages SET state='sent', body=?, sent_at=?, outreach_evidence=json_set(outreach_evidence,'$.fromThread',1) WHERE id=?").run(m.text.slice(0, 4000), t, reply.id); }
      r.added.forEach((m, i) => { if (m.from === 'me') db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at,sent_at,outreach_evidence) VALUES (?,?,?,'linkedin','out','sent',?,?,?,'{\"fromThread\":1}')").run(id(), job, c.id, m.text.slice(0, 4000), t + i, t + i); });
      // A follow-up you sent by hand: its reminder is done.
      if (r.sent.length) db.prepare("UPDATE followups SET state='done', closed_reason='followed_up', closed_at=? WHERE contact_id=? AND state='pending'").run(t, c.id);
    })();
    r.added.forEach((m, i) => { if (m.from === 'them') recordReply(c, m.text.slice(0, 4000), 'linkedin', 'reply', t + i); });
    return {ok: true, known: true, name: c.name, company: c.company_name, replies: r.replies.length, sent: r.sent.length, corrected: r.corrected.length};
  });
  // (Older copies of the extension report only a last reply here.)
  // A LinkedIn conversation you opened whose last message is theirs (read by linkedin.js from that one thread): a reply,
  // recorded once per note you sent, and only for someone Studio recorded you messaging. Anyone else is ignored.
  app.post('/api/v1/outreach/linkedin-reply', {schema: {body: {type: 'object', additionalProperties: false, required: ['name', 'text'], properties: {
    name: {type: 'string', minLength: 1, maxLength: 200}, profileUrl: {type: 'string', maxLength: 2000}, text: {type: 'string', minLength: 1, maxLength: 8000}}}}}, async req => {
    const b = req.body as any, name = String(b.name).split('•')[0].trim();
    const sent = db.prepare(`SELECT c.*, max(m.sent_at) last FROM contacts c JOIN messages m ON m.contact_id=c.id AND m.channel='linkedin' AND m.direction='out' AND m.state='sent' GROUP BY c.id`).all() as any[];
    const c = sent.find(x => b.profileUrl && x.profile_url && bareUrl(x.profile_url) === bareUrl(b.profileUrl)) || sent.find(x => norm(x.name) === norm(name)) || sent.find(x => samePerson(x, name));
    if (!c) return {ok: true, known: false};
    if (db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='in' AND created_at>=?").get(c.id, c.last)) return {ok: true, known: true, already: true};
    recordReply(c, String(b.text).slice(0, 4000), 'linkedin');
    return {ok: true, known: true, recorded: true, name: c.name, company: c.company_name};
  });


  // ---- Message templates per job (simpler than one draft per person): four kinds of person, each with a short
  // connection note (LinkedIn's limit is 300 characters) and a longer message, with {{FirstName}} for the extension to
  // fill (the one placeholder: a shared school or employer is part of the checked text, so the template that names
  // it is picked rather than a name swapped in). Grounded and checked like any draft: a reason from the posting or brief, a proof point from your KB.
  const TEMPLATE_STYLE = 3;
  // How every LinkedIn note and message should sound ("must be human toned"). Saved ones read like a
  // resume ("I am applying for… I built an ELT pipeline on Databricks with schema-validated Parquet…").
  const HUMAN = [
    'Sound like a real person sending a quick, friendly message to someone they respect, not a cover letter or a resume.',
    'Use contractions (I\'m, I\'d, I\'ve), short sentences and everyday words. Warm and direct, never stiff, salesy or over-polite.',
    'Do not open with "I am applying"; say it the way you would out loud (e.g. "I\'m interested in the Data Engineer role at Acme and just put my application together"). $APPLIED',
    'Say the proof point the way you would to a colleague, one plain clause with its real number (e.g. "at <employer> I cut failed loads by <number>", filled only from my facts), never a list of tools or resume jargon.',
    'Do not paste a link or URL: the job posting link is added after your text.',
  ].join(' ');
  // Once you've applied, the notes say so (templates written before still said "I am applying").
  const applied = (jobId: string) => !!db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId);
  const human = (jobId: string) => HUMAN.replace('$APPLIED', applied(jobId)
    ? 'I have already applied: say so plainly (e.g. "I just applied for the Data Engineer role at Acme"), never that I am still applying or putting it together.'
    : 'Never say I already applied.');
  const TEMPLATE_KINDS = [
    {kind: 'school', label: 'Went to your school', who: `a fellow alum of ${'$SCHOOL'} you haven't met; open with the shared school, then ask whether they'd refer you or point you to the right person`},
    {kind: 'company', label: 'Worked where you worked', who: `someone who also worked at ${'$EMPLOYER'} (not at the same time unless you know so); open with the shared employer, then ask for a referral or the right person`},
    {kind: 'recruiter', label: 'Recruiter', who: 'a recruiter at the company; say you are applying for the role (or have applied, if told so above), give one proof point, then ask whether they would refer you or pass your profile to the hiring team'},
    {kind: 'engineer', label: 'Engineer or hiring manager', who: "an engineer or engineering manager on the team; one specific thing about the team's work from the posting, one proof point, then ask whether they would refer you for the role or point you to the right person"},
    {kind: 'general', label: 'Someone else at the company', who: 'someone at the company in another role (not a recruiter, not an engineer); say you are applying for the role, give one proof point, then ask whether they would refer you or point you to the right person'},
  ] as const;
  // A subject for the longer message (InMail and email have one): built from the job and the shared school or employer
  // the message itself names, so it never says more than the message does.
  const withSubjects = (ts: any[], j: any) => { const m = mine(), role = `${j.title} at ${j.company}`;
    return ts.map(t => { if (!t.message) return t; const named = (xs: string[]) => xs.find(x => t.message.includes(x)) || xs.find(x => t.message.includes(x.split(' ')[0]));
      const s = named(m.schools), e = named(m.employers);
      const subject = t.kind === 'school' && s ? `Fellow ${s.split(' ')[0]} alum: ${role}` : t.kind === 'company' && e ? `Ex-${e}: ${role}` : t.kind === 'recruiter' ? `Application: ${role}` : t.kind === 'engineer' ? `Quick question: ${role}` : role;
      return {...t, subject}; }); };
  // A job's latest templates event, and its templates that have a note (the ones that passed the checks).
  const templatesEvent = (jobId: string) => db.prepare("SELECT details_json, created_at FROM job_events WHERE job_id=? AND kind='outreach_templates' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as {details_json: string; created_at: number} | undefined;
  // Every note and message ends with the referral ask (AGENTS.md). 1,093 of 2,065 saved notes didn't ("Hi
  // {{FirstName}}, Applying for the ... role at Procore Technologies." and "Would you be open to a quick chat?"); the
  // checks never looked. Such a template doesn't count: the job's templates are written again.
  // The last sentence that isn't a closing thanks or sign-off ("... refer me? Thank you!" asks).
  const lastSentence = (s: string) => String(s).trim().split(/(?<=[.!?])\s+/).filter(Boolean)
    .filter(x => !/^(thanks|thank you|best|regards|cheers|appreciate it)\b[^.!?]*[.!?]?$/i.test(x.trim())).at(-1) || '';
  const asksReferral = (s: string) => /\b(refer|referral|referring)\b|\bright person\b/i.test(lastSentence(s));
  // A saved template without the ask keeps its fitted words and gets the ask added (dropping a closing "quick chat?"
  // question it replaces), instead of being thrown away: dropping them left 279 jobs with only the generic quick
  // note. A note the ask can't fit in 300 characters is the only one not used.
  const withAsk = (text: string, limit?: number) => {
    if (asksReferral(text)) return text;
    const parts = String(text).trim().split(/(?<=[.!?])\s+/), last = parts.at(-1) || '';
    const body = (/\?$/.test(last) && parts.length > 1 ? parts.slice(0, -1) : parts).join(' ').replace(/\s+$/, '');
    for (const ask of ['Would you be open to referring me for this role, or pointing me to the right person?', 'Would you be open to referring me?']) {
      const t = `${body} ${ask}`; if (!limit || t.length <= limit) return t; }
    return null; };
  // One calling you a former employee of where you volunteer isn't used either (3 saved ones did).
  // Templates written before the human-toned style (they read like a resume) are stale: the job's templates
  // are written again (the button's quick note meanwhile). anyStyle keeps an older one as the fallback for a kind that fails.
  // Written before you applied, they're out of date once you have: the button gives the "I just applied" note and the
  // templates are written again, for that job only, when you press it.
  const latestTemplates = (jobId: string, anyStyle = false) => { const r = templatesEvent(jobId), d0 = r && JSON.parse(r.details_json), d = d0 && (!d0.applied && applied(jobId) ? null : d0);
    const t = d && (anyStyle || d.style >= TEMPLATE_STYLE) ? d.templates.filter((x: any) => x.note && !unlabeledMention(x.note) && !unlabeledMention(String(x.message || ''))).map((x: any) => ({...x, note: withAsk(x.note, 300), message: withAsk(x.message)})).filter((x: any) => x.note && x.message) : null;
    return t?.length ? t : null; };
  function pickerJobs(all: any[]) {
    const stages = stagesOf(store);
    return all.filter(j => j.userState !== 'dismissed').map(j => {
      const closed = j.availability === 'closed_confirmed' || j.availability === 'not_listed', stage = stages.get(j.id);
      return {jobId: j.id, company: j.company, title: j.title, location: j.location, url: j.url,
        templateReady: !!latestTemplates(j.id), active: !closed && ['saved', 'preparing', 'ready'].includes(stage?.stage || ''),
        status: [stage?.label || 'Discovered', closed ? 'Closed / unavailable' : ''].filter(Boolean).join(' · ')};
    });
  }
  // Jobs that have templates (the extension's picker on a LinkedIn profile), newest first.
  app.get('/api/v1/outreach/templates', async () => ({jobs: (db.prepare("SELECT job_id, max(created_at) at FROM job_events WHERE kind='outreach_templates' GROUP BY job_id ORDER BY at DESC LIMIT 30").all() as any[])
    .map(r => { const j = store.job(r.job_id), t = latestTemplates(r.job_id);
      return j && t ? {jobId: j.id, company: j.company, title: j.title, templates: withSubjects(t, j)} : null; }).filter(Boolean)}));
  // Which job is the side panel reaching out about? The job this page is (a LinkedIn job page), else your jobs at the
  // company the person works at (read from their profile), else none: it never falls back to another company's drafts.
  // Every job with templates comes too, for the picker.
  app.get('/api/v1/outreach/for', async req => {
    const q = req.query as any;
    const all = store.jobs(), catalog = pickerJobs(all), byId = new Map(catalog.map(j => [j.jobId, j]));
    const row = (j: any) => { const t = latestTemplates(j.id); return {...byId.get(j.id), templates: t ? withSubjects(t, j) : null}; };
    const same = (a: string, b: string) => !!a && !!b && (a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `));
    const page = q.jobId ? all.find(j => j.id === q.jobId && j.userState !== 'dismissed') : null, ck = companyKey(String(q.company || ''));
    const at = page ? [page] : ck ? all.filter(j => j.userState !== 'dismissed' && same(companyKey(j.company), ck)) : [];
    const matched = at.map(row).sort((a, b) => Number(!!b.templates) - Number(!!a.templates));
    const others = all.filter(j => j.userState !== 'dismissed' && !at.includes(j)).map(row);
    return {why: page ? 'this job page' : matched.length ? `they work at ${matched[0].company}` : null, matched, others};
  });
  app.get('/api/v1/jobs/:id/outreach/templates', async req => {
    const r = templatesEvent((req.params as any).id);
    const saved = r ? JSON.parse(r.details_json) : null, j = store.job((req.params as any).id);
    // Written before you applied, they still say you're applying: not shown once you have (latestTemplates agrees).
    const d = saved && !saved.applied && applied((req.params as any).id) ? null : saved;
    const busy = writing.has((req.params as any).id); // the model is writing them now (you asked, or ahead of time)
    return r && d && j ? {...d, templates: withSubjects(d.templates, j), at: r.created_at, writing: busy} : {templates: null, writing: busy};
  });
  // One write per job at a time (the side panel, the LinkedIn button and the background pre-write share it).
  const writing = new Map<string, Promise<any>>();
  const writeTemplates = (j: any): Promise<any> => { if (!writing.has(j.id)) writing.set(j.id, doWrite(j).finally(() => writing.delete(j.id))); return writing.get(j.id)!; };
  app.post('/api/v1/jobs/:id/outreach/templates', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async req => writeTemplates(store.job((req.params as any).id) || fail('Job not found.', 404)));
  // What every LinkedIn draft for a job is written and checked from: the company's sourced facts, the posting, your
  // facts, and the checks. Shared by the job's templates and a note written for one person.
  function draftContext(j: any) {
    const key = companyKey(j.company), m = mine();
    const brief = db.prepare('SELECT brief_json, sources_json FROM company_briefs WHERE company_key=?').get(key) as any;
    const sources: any[] = brief ? JSON.parse(brief.sources_json) : [];
    const sourced = brief ? Object.entries(JSON.parse(brief.brief_json || '{}').facts || {}).filter(([, f]) => f).map(([k, f]: any) => `- ${k}: ${f.value} (quote: "${f.quote}")`) : [];
    const jd = (j.description || '').slice(0, 3000);
    const facts = topFacts(`${jd} ${sourced.join(' ')}`, 5), kbFacts = [kbText('profile.json'), facts.map(f => `- ${f.text}`).join('\n')].join('\n\n');
    const sourceText = norm([jd, ...sources.map(x => x.text || ''), ...sourced].join(' ')), kbFlat = norm(kbFacts);
    const CLAIM = /\b(I|I've|I'm|my)\b[^.!?]*\b(experience|built|build|building|used|use|using|worked|developed|designed|maintained|ran|run|shipped|know|familiar|skilled)\b/i;
// The part of a sentence about you: not the role you're applying for, nor what it says about their work.
const ownPart = (x: string) => x.replace(/\b(for|about) the [^.!?]*?role at (\p{Lu}[\p{L}\d.&'-]*\s?)+/gu, ' ').split(/\b(which|that aligns|aligns? with|relevant to|for the|on the)\b/i)[0];
    const jdText = norm(jd), coText = norm(`${j.company} ${j.title}`), kbAll = norm(['profile.json', 'facts.json'].map(f => kbText(f)).join(' '));
    const ctx = {known: new Set(norm(`${kbFacts} ${jd} ${sourced.join(' ')}`).match(/\d+/g) || []), backed: factBacked(), jdSkills: skillsIn(jd) as Set<string>, company: j.company, owners: factOwners(), kb: kbFlat};
    const kinds = TEMPLATE_KINDS.map(k => ({...k, who: k.who.replace('$SCHOOL', m.schools.join(' or ')).replace('$EMPLOYER', m.employers.join(', '))}));
    // The greeting is added when the model leaves it out (it often does on short notes). The facts are checked by the
    // same number / skill / employer / tool checks as every draft; the reason must be quoted from the posting or brief.
    const greet = (x: string) => /^Hi \{\{FirstName\}\}/.test(x.trim()) ? x.trim() : `Hi {{FirstName}}, ${x.trim().replace(/^(hi|hello|hey)\b[^,]*,\s*/i, '')}`;
    ctx.known.add('15'); ctx.known.add('20');
    // A note carries the posting's link too, inside LinkedIn's 300 characters.
    const noteMax = Math.max(150, 298 - String(j.url || '').length);
    // One text's fact checks (a template's note and message together, or one person's note): numbers, skills,
    // employers and tools from your facts, and no tool named only by the posting.
    const issues = (text: string) => { const r = reviewDraft(text.replace(/\{\{FirstName\}\}/g, 'Alex'), ctx), out = [...r.facts];
      // A name the posting uses that your facts never do ("experience in Domo" copied from the job description): the
      // skill list doesn't know every BI tool, so any capitalised word past a sentence's start is checked against both.
      // Only in a sentence where you claim the work: naming the company's own product ("Fusion") is fine.
      const jdOnly = [...new Set(text.split(/(?<=[.!?])\s+/).filter(x => CLAIM.test(x)).map(ownPart).flatMap(x => x.split(/\s+/).slice(1))
        .map(w => w.replace(/^[^\p{L}\d]+|('s)?[^\p{L}\d+#]*$/gu, '')).filter(w => /^\p{Lu}/u.test(w) && !/^(I|FirstName)$/.test(w)))]
        .filter(w => { const n = norm(w); return n && !` ${kbAll} `.includes(` ${n} `) && ` ${jdText} `.includes(` ${n} `) && !` ${coText} `.includes(` ${n} `); });
      if (jdOnly.length) out.push(`it names ${jdOnly.join(', ')} from the posting, which your facts never mention: do not mention ${jdOnly.join(', ')} at all`);
      return out; };
    const problems = (t: any) => { if (!t?.note || !t?.message) return ['missing text'];
      t.note = greet(String(t.note)); t.message = greet(String(t.message));
      if (t.reason && !quoted(t.reason, sourceText)) t.reason = null; // the text itself is fact-checked; an unquoted citation is just dropped
      // The referral ask, added where the model left it out (no second model call for it).
      t.note = withAsk(t.note, noteMax) ?? t.note; t.message = withAsk(t.message) ?? t.message;
      return [...issues(`${t.note}\n${t.message}`), ...(t.note.length > noteMax ? [`the note is over ${noteMax} characters`] : []),
        ...(!asksReferral(t.note) ? ['the note must end by asking whether they would refer me, or point me to the right person'] : [])]; };
    const sections = [`COMPANY FACTS (sourced):\n${sourced.join('\n') || '(none)'}`, `JOB DESCRIPTION:\n${jd}`, `CANDIDATE FACTS:\n${kbFacts}`];
    return {kinds, sections, problems, issues, greet, noteMax};
  }
  // One note for one person, from what their profile shows (name, headline) and who they are to you, with the job's
  // facts and the same checks. One try (a click waits on it): a note that fails a check returns null, and the job's
  // template is used instead.
  async function writeForPerson(j: any, kind: string, who: {name: string; headline?: string; school?: string; employer?: string}, box: string) {
    const {kinds, sections, issues, greet, noteMax} = draftContext(j), m = mine(), k = kinds.find(x => x.kind === kind); if (!k) return null;
    const rel = kind === 'school' && who.school ? k.who.replace(m.schools.join(' or '), who.school) : kind === 'company' && who.employer ? k.who.replace(m.employers.join(', '), who.employer) : k.who, note = box === 'note';
    const prompt = [
      `Write one LinkedIn ${note ? `connection request note, at most ${noteMax} characters` : 'message, 50 to 90 words'} from me to ${who.name}${who.headline ? ` (their LinkedIn headline: "${who.headline}")` : ''} at ${j.company}, about the ${j.title} role. Write as me, in the first person ("I"), never "the candidate".`,
      `Who they are to me: ${rel}.`,
      'The goal is a referral: end by asking whether they would refer me for this role, or point me to the right person.',
      'Personalise it a little with their headline: one short clause about their role or team in plain words (e.g. "Since you work on the Security Platform team,"). Never repeat jokes, slogans or buzzwords from it, and never guess anything else about them: their work, skills or history.',
      'No stock phrases ("excited about your mission", "passionate about", "I hope this finds you well").',
      'Start with "Hi {{FirstName}}," exactly. Plain words, no buzzwords, no flattery, no em dashes, one small clear ask.', human(j.id),
      'Never claim to know them or to have met. The shared school or employer is the only connection I may mention, and only when "Who they are to me" names it.',
      'Prefer the work result that best matches what this team needs, even if a different fact has a bigger number.',
      'The reason for writing comes from COMPANY FACTS or the JOB DESCRIPTION; the proof point from CANDIDATE FACTS with its real number. Never invent numbers, employers, tools or results. Name a tool or skill only if CANDIDATE FACTS name it.',
      'Return JSON {"text": "..."}.', ...sections].join('\n\n');
    const d: any = await ask(prompt).catch(() => null), text = d?.text ? greet(String(d.text)) : '';
    const asked = text ? withAsk(text, note ? noteMax : undefined) : null;
    return asked && !/\bthe candidate\b/i.test(asked) && !issues(asked).length ? asked : null; // else the template
  }
  async function doWrite(j: any) {
    const {kinds, sections, problems, noteMax} = draftContext(j);
    const prompt = [
      `Write LinkedIn outreach templates from me (first person, "I", never "the candidate") to people at ${j.company} about the ${j.title} role. One template per KIND below.`,
      `Each template: "note" = a connection request note, at most ${noteMax} characters; "message" = a longer message, 50 to 90 words. Start both with "Hi {{FirstName}}," exactly (that placeholder is replaced later). Plain words, first person, no buzzwords, no flattery, no em dashes, one small clear ask. Full sentences, e.g. "Hi {{FirstName}}, I'm interested in the Data Engineer role at Acme. At <employer>, I <one result from my facts>. Would you refer me?" (never fragments like "Alum of X. Looking to connect.").`,
      human(j.id),
      'Use one requirement from the posting and a proof point that shows how I have done similar work. Prefer relevant professional experience to unrelated projects or scale alone. When the short note cannot fit the relationship, role and proof point, keep the proof point in the longer message. Keep the referral ask in both.',
      'Never claim to know them or to have met. The shared school or employer is the only connection you may mention, and only in its own KIND.',
      'The reason for writing comes from COMPANY FACTS or the JOB DESCRIPTION; the proof point from CANDIDATE FACTS with its real number. Never invent numbers, employers, tools or results. Name a tool or skill only if CANDIDATE FACTS name it: a tool the job description lists that CANDIDATE FACTS never mention is left out entirely, even when describing the team.',
      `KINDS:\n${kinds.map(k => `- ${k.kind}: ${k.who}`).join('\n')}`,
      'Return JSON {"templates":[{"kind":"school","note":"...","message":"...","reason":"exact quote (5-15 words) from COMPANY FACTS or JOB DESCRIPTION","evidence":"exact quote (5-15 words) from CANDIDATE FACTS"}, …]}.',
      ...sections,
    ].join('\n\n');
    let out: any; try { out = await ask(prompt); } catch (e) { fail(`The model did not answer (${(e as Error).message}).`, 503); }
    let list: any[] = Array.isArray(out?.templates) ? out.templates : [];
    const bad = kinds.filter(k => { const t = list.find(x => x?.kind === k.kind); return !t || problems(t).length; });
    if (bad.length) try {
      const fix = bad.map(k => { const t = list.find(x => x?.kind === k.kind); return `${k.kind}: ${t ? problems(t).map(x => x.replace(/no exposure to \((.+)\)$/, 'no exposure to ($1): do not mention $1 at all')).join('; ') : 'missing'}`; }).join('\n');
      const again = await ask(`${prompt}\n\nRewrite only these kinds, fixing every point:\n${fix}`);
      for (const t of Array.isArray(again?.templates) ? again.templates : []) { const i = list.findIndex(x => x?.kind === t?.kind); if (!problems(t).length) { if (i >= 0) list[i] = t; else list.push(t); } }
    } catch {}
    const before = latestTemplates(j.id, true) || [];
    // A failed rewrite still leaves a usable referral ask, with no invented experience.
    // Keep a checked longer message when only the short note failed its limit.
    const shortTemplate = (k: typeof kinds[number], original: any) => {
      for (const role of [`the ${j.title} role`, 'this opening']) {
        const note = `Hi {{FirstName}}, I'm interested in ${role} at ${j.company}. Would you be open to referring me?`;
        for (const message of [original?.message, note].filter(Boolean)) {
          const t = {kind: k.kind, label: k.label, note, message, fallback: true};
          if (!problems(t).length && !unlabeledMention(t.note) && !unlabeledMention(t.message)) return t;
        }
      }
      return null;
    };
    const templates = kinds.map(k => {
      const t = list.find(x => x?.kind === k.kind), p = t ? problems(t) : ['missing'];
      const old = before.find((x: any) => x.kind === k.kind && !problems({...x}).length);
      return p.length ? (old || shortTemplate(k, t) || {kind: k.kind, label: k.label, problems: p})
        : {kind: k.kind, label: k.label, note: String(t.note).trim(), message: String(t.message).trim(), reason: t.reason, evidence: t.evidence};
    });
    store.event(j.id, 'outreach_templates', {templates, style: TEMPLATE_STYLE, applied: applied(j.id)});
    return {templates: withSubjects(templates, j), at: Date.now()};
  }

  // ---- People from the LinkedIn pages you open (the extension reads the visible results; nothing browses LinkedIn).
  // The searches to open: your schools and previous employers at this company, then the people the role needs.
  // ---- The LinkedIn "Studio draft" button: one call works out the job, who they are to you and the format, from what
  // the open message window and their profile show, and returns the text with their first name. Never another
  // company's job without saying so; a shared school or employer only when their profile shows it.
  // Phase 23: did this person post one of your captured hiring posts? By their profile link (LinkedIn or X), newest.
  const profileKey = (u?: string) => String(u || '').toLowerCase().split(/[?#]/)[0].replace(/\/+$/, '');
  // With a job: only a post about that job (another job's post never supplies the opener). Without: their newest post
  // whose job is in Studio.
  const theirPost = (profileUrl?: string, jobId?: string) => { const k = profileKey(profileUrl); if (!k) return null;
    // This person's posts first, then their job: working out the job of all ~550 posts on every send and draft held
    // the server 15 s once posts had job links.
    const r = (db.prepare("SELECT id, url, profile_url, details_json d FROM hiring_posts WHERE status IN ('hiring','applied','reached') AND profile_url IS NOT NULL ORDER BY captured_at DESC").all() as any[])
      .filter(x => profileKey(x.profile_url) === k).map(x => ({...x, job: jobOfPost(store, JSON.parse(x.d || '{}'))})).find(x => x.job && (!jobId || x.job === jobId));
    return r ? {...JSON.parse(r.d), id: r.id as string, url: r.url as string, jobId: r.job as string} : null; };
  // The opener for a reply to their post: only what the post itself said (its role and company), then the job's
  // checked template without its greeting.
  const postOpener = (post: any, job: any) => `I saw your post about the ${post.roles?.[0] || job.title} role at ${post.company || job.company}.`;
  const withOpener = (text: string, opener: string, limit?: number) => {
    const m = /^(Hi \{\{FirstName\}\},?\s*)/.exec(text), body = m ? text.slice(m[0].length) : text, out = `${m ? m[1] : 'Hi {{FirstName}}, '}${opener} ${body}`;
    return limit && out.length > limit ? text : out; };
  app.post('/api/v1/outreach/linkedin-draft', {schema: {body: {type: 'object', additionalProperties: false, properties: {
    name: {type: 'string', maxLength: 200}, profileUrl: {type: 'string', maxLength: 2000}, headline: {type: 'string', maxLength: 600}, company: {type: 'string', maxLength: 200}, profileText: {type: 'string', maxLength: 12000},
    box: {enum: ['note', 'inmail', 'message']}, pageJobId: {type: 'string', maxLength: 64}, jobId: {type: 'string', maxLength: 64}, kind: {enum: TEMPLATE_KINDS.map(k => k.kind)}, lastJobId: {type: 'string', maxLength: 64}, searchCompany: {type: 'string', maxLength: 200}, force: {type: 'boolean'}, premiumSeen: {type: 'boolean'}, rewrite: {type: 'boolean'}, personal: {type: 'boolean'}, searchSchool: {type: 'string', maxLength: 300}, searchKeywords: {type: 'string', maxLength: 500}}}}}, async req => {
    const b = req.body as any, all = store.jobs().filter(j => j.userState !== 'dismissed'), m = mine();
    if (b.searchCompany) b.searchCompany = b.searchCompany.replace(/["“”]/g, '').trim();
    const has = (j: any) => !!latestTemplates(j.id), byId = (id?: string) => id ? all.find(j => j.id === id) : undefined;
    const text = norm(`${b.headline || ''} ${b.profileText || ''} ${b.searchSchool || ''} ${b.searchKeywords || ''}`), words = ` ${text} `, mentions = (x: string) => !!norm(x) && words.includes(` ${norm(x)} `);
    const atCo = (co: string) => all.filter(j => sameCo(j.company, co)).sort((x, y) => Number(has(y)) - Number(has(x)));
    // Where they work now: what the page read, their headline, or LinkedIn's "Current:" line.
    const current = [b.company, ...currentCompanies(`${b.headline || ''}\n${b.profileText || ''}`)].filter(Boolean) as string[];
    // A headline with no "at"/"@" ("Staff Data Engineer | Procore.com"): a company you have a job at, named in
    // it as a whole word, is where they work; never one they left ("Ex-Google", "former", "previously").
    if (!current.length && b.headline) { const h = ` ${norm(String(b.headline).replace(/\b(ex-?|former(ly)?|previously)\s*[\w&.]+(\s+[\w&.]+)?/gi, ' ').replace(/\.(com|ai|io|co)\b/gi, ''))} `;
      const named = [...new Set(all.map(j => j.company))].filter(c => { const k = companyKey(c), w = k.split(' ')[0]; return k && (h.includes(` ${k} `) || (w.length >= 5 && h.includes(` ${w} `))); });
      if (named.length === 1) current.push(named[0]); }
    const jobs = pickerJobs(all).map(j => ({...j, reason: current.some(c => sameCo(c, j.company)) ? 'At their company' :
      b.searchCompany && sameCo(b.searchCompany, j.company) ? 'From your company search' : ''}));
    jobs.sort((a, b) => Number(!!b.reason) - Number(!!a.reason) || Number(b.active) - Number(a.active));
    // The job: the one you picked, this job page, or one at the company they work at now. Never a guess from elsewhere:
    // someone who doesn't work at a company you have a job at gets a picker, not another company's draft.
    let job: any, jobWhy = '';
    if ((job = byId(b.jobId))) jobWhy = 'you picked it';
    else if ((job = byId(b.pageJobId))) jobWhy = 'this job page';
    else if ((job = byId(theirPost(b.profileUrl)?.jobId))) jobWhy = 'their hiring post is about this job';
    else for (const c of current) {
      const matches = atCo(c).filter(j => !['closed_confirmed', 'not_listed'].includes(j.availability));
      if (matches.length === 1 && !['Submitted', 'Interviewing', 'Offer', 'Rejected', 'Withdrawn', 'Archived'].includes(jobs.find(j => j.jobId === matches[0].id)?.status || '')) { job = matches[0]; jobWhy = `they work at ${job.company}`; break; }
    }
    if (!job) return {needJob: true, current: current[0] || null, jobs,
      message: current[0] ? `Choose the role you’re reaching out about at ${current[0]}, or search all jobs.` : "Couldn't tell where they work. Pick the job you're reaching out about."};
    const atJob = current.some(c => sameCo(c, job.company));
    // What you've already sent: to this person (any job at the company) and to others there.
    const hist = outreachHistory(job.company, b.name, b.profileUrl), first0 = firstName(b.name);
    // An InMail window showed credits: that's a Premium account, so notes have no monthly limit.
    if (b.premiumSeen && getS('linkedin_premium') === null) setS('linkedin_premium', true);
    const limits = linkedInLimits(), warnings = [...hist.warnings];
    if (b.box === 'note' && limits.invitesUsed >= limits.invitesLimit) warnings.push(`${limits.invitesUsed} connection requests this week (LinkedIn allows about ${limits.invitesLimit}): it may stop you until next week.`);
    const base = {postingUrl: job.url, applied: applied(job.id), jobId: job.id, company: job.company, title: job.title, jobWhy, jobs, history: hist, warnings, limits};
    // Every note and message carries the posting's link, so they can refer you without searching. A note
    // that can't fit it in 300 characters becomes the short one: role, company, the ask, the link.
    const linked = (text: string, hi: string) => { if (!job.url || text.includes(job.url)) return text;
      const out = `${text.trimEnd()}\n\n${job.url}`; if (b.box !== 'note' || out.length <= 300) return out;
      return [`the ${job.title} role`, 'a role'].map(r => `${hi}, ${base.applied ? 'I applied for' : "I'm interested in"} ${r} at ${job.company}. Would you be open to referring me?\n\n${job.url}`)
        .find(x => x.length <= 300) || text; };
    // What goes in the box, and which wording it is: a note the link pushed out for the short one is the short one.
    const worded = (wording: string, text: string, hi: string) => { const out = linked(text, hi); return {text: out, wording: out.startsWith(text.trimEnd()) ? wording : 'short'}; };
    if (!b.force && hist.stop) return {...base, stop: hist.stop};
    if (!b.force && b.box === 'note' && limits.notesLimit !== null && limits.notesUsed >= limits.notesLimit)
      return {...base, stop: `No notes left this month (${limits.notesUsed} of ${limits.notesLimit} used). Send the request without a note; once they accept, press Studio draft in their chat for the message.`};
    if (hist.followUp && !b.kind) return {...base, kind: 'followup', label: 'Follow-up', why: hist.followUp, first: first0, subject: null, kinds: [],
      ...worded('followup', `Hi ${first0 || '{{FirstName}}'}, just following up on my note about the ${job.title} role at ${job.company}. Would you be open to referring me, or pointing me to the right person? Thanks either way!`, `Hi ${first0 || '{{FirstName}}'}`)};
    let templates = b.rewrite ? null : latestTemplates(job.id);
    // No templates yet (a job not being worked on, Procore): writing them is several local-model calls behind
    // whatever the model is doing, minutes with the button saying "Drafting…". A short note goes in at once instead,
    // naming only the role and company (no claim to check), first person and ending with the referral ask; the job's
    // templates are written in the background, so the next press has them. Write again waits for them.
    if (!templates && !b.rewrite && !b.personal) {
      void background('Writing LinkedIn templates', () => writeTemplates(job), job.id).catch(() => {});
      const first = firstName(b.name), hi = first ? `Hi ${first}` : 'Hi';
      // Once you've applied, it says so (two one employer notes said "I'm interested" 12 minutes after you applied).
      const done = applied(job.id);
      const note = (role: string) => done ? `${hi}, I just applied for ${role} at ${job.company}. If it looks like a fit, would you be open to referring me or passing my application to the team? Thanks!`
        : `${hi}, I'm interested in ${role} at ${job.company} and would be really grateful for a referral if it seems like a fit. Thanks!`;
      const text = worded('quick', b.box === 'note' ? (note(`the ${job.title} role`).length <= 300 ? note(`the ${job.title} role`) : note('a role'))
        : done ? `${hi}, I just applied for the ${job.title} role at ${job.company}. If my background looks like a fit, would you be open to referring me, or pointing me to the person hiring for it? Thanks!`
        : `${hi}, I came across the ${job.title} role at ${job.company} and I'm putting my application together. Would you be open to referring me, or pointing me to the right person? Thanks!`, hi);
      return {...base, kind: 'general', label: 'Quick note', why: "this job's templates are being written; press Studio draft again in a minute for one fitted to them", first, personal: false, post: null,
        ...text, subject: b.box === 'inmail' ? `${job.title} at ${job.company}` : null, kinds: []};
    }
    if (!templates) { await writeTemplates(job); templates = latestTemplates(job.id); }
    if (!templates) fail(`No draft for ${job.company} passed the fact checks: open the job in the dashboard to see why.`, 422);
    templates = withSubjects(templates, job);
    // Who they are to you, only from what their headline or profile shows.
    const TECHNICAL = /\b(engineer\w*|developer|programmer|swe|sde|sre|devops|architect|scientist|researcher|machine learning|ml|ai|data|software|technical|cto)\b/i;
    const school = m.schools.find(s => mentions(s));
    const employer = m.employers.find(e => mentions(e) && !sameCo(e, job.company));
    const pick = (k: string) => templates.find((t: any) => t.kind === k), named = (x: any, s: string) => `${x.note} ${x.message}`.includes(s.split(' ')[0]);
    let t: any, why = '';
    if (b.kind && (t = pick(b.kind))) why = 'you picked it';
    else if (atJob && /\b(recruit\w*|talent|sourcer|sourcing)\b/i.test(b.headline || '') && (t = pick('recruiter'))) why = 'they recruit for ' + job.company;
    // With two schools of your own, the alum template may name the other one: then it isn't theirs.
    else if (school && (t = pick('school')) && (named(t, school) || !m.schools.some(s => named(t, s)))) why = `their profile shows ${school}`;
    else if (employer && (t = pick('company')) && t.message.includes(employer)) why = `their profile shows ${employer}`;
    else if (TECHNICAL.test(b.headline || '') && (t = pick('engineer'))) why = 'their headline is an engineering role';
    else if ((t = pick('general') || pick('engineer') || pick('recruiter'))) why = 'no shared school or employer on their profile';
    else return {...base, needKind: true, kinds: templates.map((x: any) => ({kind: x.kind, label: x.label})),
      message: `Only the ${templates.map((x: any) => x.label.toLowerCase()).join(' and ')} draft passed the checks, and their profile doesn't show that. Pick it if it applies, or write the drafts again.`};
    const first = firstName(b.name);
    const fill = (x: string) => first ? x.replace(/\{\{FirstName\}\}/g, first) : x;
    const note = b.box === 'note';
    // The job's ready template with their first name, at once. Only when you ask (Personalise) does the model write
    // a note for this one person from their name and headline; a note that fails a check leaves the template.
    const own = b.personal && first ? await writeForPerson(job, t.kind, {name: String(b.name), headline: b.headline, school, employer}, b.box || 'message') : null;
    const post = theirPost(b.profileUrl, job.id), opened = !own && post ? withOpener(note ? t.note : t.message, postOpener(post, job), note ? 300 : undefined) : null;
    return {...base, kind: t.kind, label: post ? `Reply to their hiring post · ${t.label}` : t.label, why: post ? `they posted about this opening · ${why}` : why, first, proof: t.evidence || null, personal: !!own, post: post ? {url: post.url} : null,
      ...worded(own ? 'personal' : opened ? 'post' : t.fallback ? 'short' : 'template', fill(own || opened || (note ? t.note : t.message)), first ? `Hi ${first}` : 'Hi'), subject: b.box === 'inmail' ? t.subject : null,
      kinds: templates.map((x: any) => ({kind: x.kind, label: x.label}))};
  });
  // ---- LinkedIn's limits, counted from what you send through Studio (nothing is read from LinkedIn): notes on
  // connection requests per calendar month (free accounts: 5; Premium: no limit) and connection requests per rolling
  // week (about 100). Both limits are settings, since LinkedIn changes them.
  const getS = (k: string) => { const r = db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(k) as any; return r ? JSON.parse(r.value_json) : null; };
  const setS = (k: string, v: unknown) => db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(k, JSON.stringify(v));
  function linkedInLimits() {
    const t = now(), d = new Date(t), month = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const notes = (since: number) => (db.prepare("SELECT count(*) n FROM job_events WHERE kind='message_sent' AND json_extract(details_json,'$.box')='note' AND created_at>=?").get(since) as any).n as number;
    const bare = ((getS('linkedin_invites') || []) as number[]).filter(x => x >= t - 7 * DAY).length;
    const premium = !!getS('linkedin_premium'), noteLimit = getS('linkedin_note_limit') ?? 5, inviteLimit = getS('linkedin_invite_limit') ?? 100;
    return {premium, notesUsed: notes(month), notesLimit: premium ? null : noteLimit, invitesUsed: notes(t - 7 * DAY) + bare, invitesLimit: inviteLimit};
  }
  app.get('/api/v1/outreach/linkedin-limits', async () => linkedInLimits());
  // A reply to copy for a hiring post (X, where Studio has no button): the opening's job template with the opener.
  // Studio never posts or sends it.
  app.post('/api/v1/posts/:id/reply', async req => {
    const p = db.prepare('SELECT id, author, details_json d FROM hiring_posts WHERE id=?').get((req.params as any).id) as any || fail('No such post.', 404);
    const d = JSON.parse(p.d || '{}'), jid = jobOfPost(store, d), job = (jid && store.job(jid)) || fail('This post\'s job isn\'t in Studio yet: import it (or wait for its link to import), then copy a reply.', 409);
    let ts = latestTemplates(job.id); if (!ts) { await writeTemplates(job); ts = latestTemplates(job.id); }
    const t = ts?.find((x: any) => x.kind === 'engineer') || ts?.find((x: any) => x.kind === 'general') || ts?.[0] || fail(`No draft for ${job.company} passed the fact checks.`, 422);
    const first = firstName(p.author || '');
    const text = withOpener(t.message, postOpener(d, job)).replace(/\{\{FirstName\}\}/g, first || 'there');
    return {text: job.url && !text.includes(job.url) ? `${text}\n\n${job.url}` : text, jobId: job.id};
  });
  app.put('/api/v1/outreach/linkedin-limits', {schema: {body: {type: 'object', additionalProperties: false, properties: {premium: {type: 'boolean'}, notesLimit: {type: 'integer', minimum: 0, maximum: 100}, invitesLimit: {type: 'integer', minimum: 0, maximum: 500}}}}}, async req => {
    const b = req.body as any; if (b.premium !== undefined) setS('linkedin_premium', b.premium); if (b.notesLimit !== undefined) setS('linkedin_note_limit', b.notesLimit); if (b.invitesLimit !== undefined) setS('linkedin_invite_limit', b.invitesLimit);
    return linkedInLimits();
  });
  // A connection request you sent without a note (the button sees you press "Send without a note"): counted, nothing else.
  app.post('/api/v1/outreach/linkedin-invite', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async () => {
    const t = now(); setS('linkedin_invites', [...((getS('linkedin_invites') || []) as number[]).filter(x => x >= t - 8 * DAY), t]);
    return linkedInLimits();
  });
  // Before drafting: have you written to this person (at this company, about any job), is a follow-up due, are you
  // already in an unanswered conversation with someone else there, how many new people there this week.
  const WEEK_NEW = 3;
  function outreachHistory(company: string, name?: string, profileUrl?: string) {
    const key = companyKey(company), t = now(), people = db.prepare('SELECT * FROM contacts WHERE company_key=?').all(key) as any[];
    const sent = (cid: string) => db.prepare("SELECT m.sent_at, m.job_id FROM messages m WHERE m.contact_id=? AND m.direction='out' AND m.state='sent' ORDER BY m.sent_at").all(cid) as any[];
    const replied = (cid: string) => !!db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='in'").get(cid);
    const me = people.find(c => (profileUrl && c.profile_url && bareUrl(c.profile_url) === bareUrl(profileUrl)) || (name && norm(c.name) === norm(String(name).split('•')[0])));
    const day = (x: number) => new Date(x).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
    const mine = me ? sent(me.id) : [], last = mine.at(-1), about = last?.job_id ? store.job(last.job_id)?.title : null;
    const others = people.filter(c => c !== me && !replied(c.id) && sent(c.id).some(m => m.sent_at >= t - 30 * DAY)).map(c => c.name);
    const thisWeek = people.filter(c => { const s = sent(c.id); return s.length && s[0].sent_at >= t - 7 * DAY; }).length;
    let stop: string | null = null, followUp: string | null = null;
    if (me?.do_not_contact) stop = `${me.name} is marked Do not contact.`;
    else if (me && replied(me.id)) stop = `${me.name} replied: answer them in your LinkedIn messages.`;
    else if (mine.length >= 2) stop = `You've written to ${me.name} twice with no reply (last ${day(last.sent_at)}): leave it.`;
    else if (last) { const due = busDays(last.sent_at, 5);
      if (due > t) stop = `You messaged ${me.name} on ${day(last.sent_at)}${about ? ` about ${about}` : ''}. Follow up after ${day(due)}.`;
      else followUp = `you messaged them on ${day(last.sent_at)}${about ? ` about ${about}` : ''} with no reply`; }
    const warnings = [...(others.length ? [`You're already writing to ${others.slice(0, 2).join(' and ')} at ${company} (no reply yet).`] : []),
      ...(!last && thisWeek >= WEEK_NEW ? [`${thisWeek} new people at ${company} this week already (suggested: ${WEEK_NEW}).`] : [])];
    return {stop, followUp, warnings, thisWeek, weekSuggested: WEEK_NEW, lastSent: last?.sent_at || null};
  }
  // You pressed Send on LinkedIn: the person, the message as sent and a follow-up in Today 5 business days later. A
  // sent message also counts as reaching out for auto-apply. A follow-up closes the earlier reminder instead.
  app.post('/api/v1/outreach/linkedin-sent', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobId', 'name', 'text'], properties: {
    jobId: {type: 'string', maxLength: 64}, name: {type: 'string', minLength: 1, maxLength: 200}, profileUrl: {type: 'string', maxLength: 2000}, headline: {type: 'string', maxLength: 600},
    kind: {type: 'string', maxLength: 20}, box: {enum: ['note', 'inmail', 'message']}, text: {type: 'string', minLength: 1, maxLength: 8000},
    wording: {type: 'string', maxLength: 40}, draft: {type: 'string', maxLength: 8000}}}}}, async req => {
    const b = req.body as any, j = store.job(b.jobId) || fail('Job not found.', 404), t = now();
    const url = /^https:\/\/([a-z]+\.)?linkedin\.com\/in\//i.test(b.profileUrl || '') ? b.profileUrl : null;
    const headline = b.headline || '', rel = /recruit|talent/i.test(headline) ? 'recruiter' : /manager|director|head of|lead|vp|founder|cto|ceo/i.test(headline) ? 'hiring_manager' : 'public';
    const name = String(b.name).split('•')[0].replace(/\s+/g, ' ').trim();
    // A placeholder would merge different people into one: a real name is required.
    if (!name || /^(unknown|linkedin member)$/i.test(name) || /\b(status|reachable|online)\b/i.test(name)) fail("Studio couldn't tell who this was to: type their name when the button asks.", 400);
    const r = addPerson(store, {company: j.company, name, role: headline.slice(0, 200) || null, profileUrl: url, relationship: rel, jobId: j.id});
    const tied = mutualOf(headline); if (tied) db.prepare('UPDATE contacts SET mutual=coalesce(mutual, ?) WHERE id=?').run(tied, r.id);
    const sentTo = theirPost(b.profileUrl, j.id); if (sentTo) db.prepare("UPDATE hiring_posts SET status='reached' WHERE id=?").run(sentTo.id);
    // The same text to the same person within 10 minutes is one message (a second window, or a double record).
    const dup = db.prepare("SELECT id FROM messages WHERE contact_id=? AND channel='linkedin' AND direction='out' AND state='sent' AND body=? AND sent_at>?").get(r.id, String(b.text), t - 10 * 60000) as any;
    if (dup) return {ok: true, contactId: r.id, messageId: dup.id, merged: r.merged, duplicate: true};
    const mid = id(), what = b.box === 'note' ? 'connection note' : 'LinkedIn message';
    db.transaction(() => {
      db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at,sent_at) VALUES (?,?,?,'linkedin','out','sent',NULL,?,?,?)").run(mid, j.id, r.id, String(b.text), t, t);
      store.event(j.id, 'message_sent', {messageId: mid, channel: 'linkedin', kind: b.kind || null, box: b.box || null,
        // Which wording it started from and whether you changed it, to compare answers later (wording-results.ts). One this
        // version doesn't know is left out: the message is recorded either way.
        ...((WORDINGS as readonly string[]).includes(b.wording) ? {wording: b.wording, ...(b.wording === 'template' ? {style: TEMPLATE_STYLE} : {}), ...(b.draft ? {edited: norm(b.draft) !== norm(b.text)} : {})} : {})});
      if (b.kind === 'followup') db.prepare("UPDATE followups SET state='done', closed_reason='followed_up', closed_at=? WHERE contact_id=? AND state='pending'").run(t, r.id);
      else db.prepare("INSERT INTO followups (id,job_id,contact_id,message_id,kind,note,due_at,created_at) VALUES (?,?,?,?,'message',?,?,?)")
        .run(id(), j.id, r.id, mid, b.box === 'note' ? `No reply to your connection note to ${name}: if they accepted, press Studio draft in their chat for a follow-up` : `No reply yet to your ${what} to ${name}: check the thread, then follow up once`, busDays(t, 5), t);
    })();
    return {ok: true, contactId: r.id, messageId: mid, merged: r.merged};
  });
  // Drafts ready before you open LinkedIn: every minute, one job without templates gets them (one at a time, behind
  // anything you click; failed attempts wait an hour before retrying). Jobs you saved or approved a resume for go
  // first, then queued APPLY-WITH-REFERRAL and APPLY. Never a job already sent, or one that forbids AI tools.
  const tried = new Map<string, number>();
  const prewrite = async () => {
    if (writing.size) return;
    const approved = new Set((db.prepare('SELECT DISTINCT job_id FROM artifacts WHERE approved_at IS NOT NULL').all() as any[]).map(r => r.job_id));
    // Each job's latest triage (later rows replace earlier ones).
    const triage = new Map((db.prepare("SELECT job_id, json_extract(details_json,'$.verdict') verdict, json_extract(details_json,'$.aiBan') ban FROM job_events WHERE kind='triage' ORDER BY created_at, rowid").all() as any[]).map(r => [r.job_id, r]));
    // Only jobs being worked on: saved, an approved resume, or in the Auto-apply queue (every APPLY job when jobs are
    // prepared automatically; the ones you asked for otherwise).
    const queued = new Set((db.prepare("SELECT job_id FROM auto_apply WHERE state NOT IN ('removed','submitted')").all() as any[]).map(r => r.job_id));
    // Only jobs being worked on and not yet sent ("I don't want to save the drafts for everything";
    // one employer, submitted was being drafted). Any other job gets the quick note when you press the button.
    const sent = new Set((db.prepare("SELECT DISTINCT job_id FROM job_events WHERE kind IN ('submitted','status','legacy_ledger')").all() as any[]).map(r => r.job_id));
    const verdict = (x: any) => triage.get(x.id)?.verdict;
    const rank = (x: any) => sent.has(x.id) ? 9 : x.userState === 'saved' || approved.has(x.id) ? 0 : !queued.has(x.id) ? 9 : verdict(x) === 'APPLY-WITH-REFERRAL' ? 1 : verdict(x) === 'APPLY' ? 2 : 9;
    // Keep a short, stable shortlist: finishing one template must not drain the entire queue into model work.
    const shortlist = store.jobs().filter(x => x.userState !== 'dismissed' && !['closed_confirmed', 'not_listed'].includes(x.availability)
      && careerOf(x).status === 'target' && rank(x) < 9 && !triage.get(x.id)?.ban).sort((a, b) => rank(a) - rank(b) || b.firstSeenAt - a.firstSeenAt).slice(0, 3);
    const j = shortlist.find(x => !latestTemplates(x.id) && Date.now() - (tried.get(x.id) || 0) >= 3600000);
    if (j) {
      tried.set(j.id, Date.now());
      const why = j.userState === 'saved' ? 'you saved this job' : approved.has(j.id) ? 'its resume is approved' : verdict(j) === 'APPLY-WITH-REFERRAL' ? 'reaching out would help this one' : 'it is one of your next queued jobs';
      await background(`Writing LinkedIn templates: ${why}`, () => writeTemplates(j), j.id).catch(() => {});
    }
    return j?.id || null;
  };
  if (!deps.ask) { const timer = setInterval(() => void prewrite(), 60000); timer.unref(); app.addHook('onClose', async () => clearInterval(timer)); }
  // A volunteer role isn't a former employer ("Ex-Mapleroot" would read as a paid job).
  const mine = () => { const p = kbJson('profile.json'), f = kbJson('facts.json');
    return {schools: [...new Set([p.education?.latest?.school, p.education?.previous?.school].filter(Boolean))] as string[],
      employers: [...new Set((Object.values(f.roles) as any[]).filter(r => !r.volunteer).map(r => r.employer).filter(Boolean))] as string[]}; };
  app.get('/api/v1/people/links', async req => {
    const company = String((req.query as any).company || '').trim() || fail('company is required');
    // Always people who work at the company now (LinkedIn's Company filter), narrowed by your school (School filter), by
    // having worked where you worked (the employer as an exact phrase in their profile) or by their title.
    const q = (f: Record<string, string>) => `https://www.linkedin.com/search/results/people/?${new URLSearchParams({company, ...f, origin: 'FACETED_SEARCH'})}`, m = mine();
    // schoolFreetext / titleFreeText are what LinkedIn's own All filters form writes (school= and title= were ignored).
    return {links: [...m.schools.map(s => ({group: `At ${company}, from your school`, label: s, url: q({schoolFreetext: s})})),
      ...m.employers.map(e => ({group: `At ${company}, used to work where you did`, label: e, url: q({keywords: `"${e}"`})})),
      ...['engineering manager', 'data engineer', 'recruiter'].map(r => ({group: `At ${company}, by title`, label: r, url: q({titleFreeText: r})}))]};
  });
  // Where someone works now, from their headline ("… at X", "… @ X") or LinkedIn's "Current: … at X" line.
  // Only the headline (first line) and "Current:" lines count: "Software Engineer at one employer from 2018" elsewhere is past.
  const currentCompanies = (text: string) => { const lines = String(text).split('\n'); return [lines[0], ...lines.slice(1).filter(l => /^\s*current:/i.test(l))]
    .map(l => (/(?:\bat\b|@)\s+([^|,·•]+)/i.exec(l || '') || [])[1]?.split(/\s+(?:from|since)\b/i)[0].trim()).filter(Boolean) as string[]; };
  const sameCo = (a: string, c: string) => { const x = companyKey(a), y = companyKey(c); return !!x && !!y && (x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `)); };
  // How you're connected: a school or employer of yours that their own card or headline names.
  const mutualOf = (text: string) => { const m = mine(), t = norm(text);
    const s = m.schools.find(x => ` ${t} `.includes(` ${norm(x)} `)); if (s) return `school:${s}`;
    const e = m.employers.find(x => norm(x).length >= 4 && t.includes(norm(x))); return e ? `company:${e}` : null; };
  // The top people for one job, by how you're connected: a shared school or employer (referral ask), then managers
  // and engineers (intro), then the recruiter (follow-up). A draft for each of up to three, skipping anyone already
  // written to or marked Do not contact.

  // ---- Startup targets
  app.put('/api/v1/targets', {schema: {body: {type: 'object', additionalProperties: false, required: ['company'], properties: {company: {type: 'string', minLength: 1, maxLength: 300}, status: {enum: ['researching', 'reach_out', 'applied', 'skip']}, note: {type: 'string', maxLength: 4000},
    signal: {type: 'object', additionalProperties: false, required: ['kind', 'text', 'observedAt'], properties: {
      kind: {enum: signalKinds}, text: {type: 'string', minLength: 1, maxLength: 1000}, url: {type: 'string', maxLength: 2000},
      observedAt: {type: 'integer', minimum: 1}, intermediary: {type: 'string', maxLength: 200}}},
    jobLink: {type: 'object', additionalProperties: false, required: ['id', 'evidence'], properties: {
      id: {type: 'string', maxLength: 64}, evidence: {type: 'string', maxLength: 2000}}}}}}}, async req => {
    const b = req.body as any, key = companyKey(b.company), t = now();
    if (!key) fail('Enter a company name or a distinct public alias.');
    const s = b.signal, url = s?.url?.trim() ? httpUrl(s.url.trim()).href : null, l = b.jobLink;
    if (s && (!s.text.trim() || s.observedAt > t || (['hiring', 'launch'].includes(s.kind) && !url)
      || (['intro', 'stealth'].includes(s.kind) && !s.intermediary?.trim()))) fail('Enter a dated signal, with a public URL or a named intermediary as appropriate.');
    if (l?.id && (!store.job(l.id) || !l.evidence.trim())) fail('Select an imported job and record how you verified the employer identity.');
    db.transaction(() => {
      db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(company_key) DO UPDATE SET status=coalesce(?, status), note=coalesce(?, note), updated_at=excluded.updated_at`).run(key, b.company.trim(), b.status || 'researching', b.note || '', t, t, b.status ?? null, b.note ?? null);
      if (s) db.prepare('UPDATE targets SET signal_kind=?,signal_url=?,signal_text=?,signal_at=?,intermediary=? WHERE company_key=?')
        .run(s.kind, url, s.text.trim(), s.observedAt, s.intermediary?.trim() || null, key);
      if (l) db.prepare('UPDATE targets SET linked_job_id=?,link_evidence=? WHERE company_key=?').run(l.id || null, l.evidence.trim() || null, key);
    })();
    return {companyKey: key};
  });
  app.post('/api/v1/targets/:key/brief', async req => {
    const g = db.prepare('SELECT * FROM targets WHERE company_key=?').get((req.params as {key: string}).key) as any || fail('Startup target not found.', 404);
    const job = g.linked_job_id ? store.job(g.linked_job_id) : null;
    if (!g.signal_text && !job && !store.jobs().some(j => companyKey(j.company) === g.company_key)) fail('Add a public signal or introduction first.', 422);
    return buildCompanyBrief(store, g.company, job, g);
  });
  // The site check and the product idea share targets.proof_json; each keeps the other's part.
  const siteUrl = (raw: string) => { try { return httpUrl(/^https?:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`).href; } catch (e) { return fail((e as Error).message, 422); } };
  const saveProof = (key: string, part: object) => { const was = (db.prepare('SELECT proof_json FROM targets WHERE company_key=?').get(key) as any)?.proof_json;
    const proof = {...(was ? JSON.parse(was) : {}), ...part}; db.prepare('UPDATE targets SET proof_json=? WHERE company_key=?').run(JSON.stringify(proof), key); return proof; };
  app.post('/api/v1/targets/:key/proof', {schema: {body: {type: 'object', additionalProperties: false, required: ['url'], properties: {url: {type: 'string', minLength: 1, maxLength: 2000}}}}}, async req => {
    const key = (req.params as {key: string}).key;
    if (!db.prepare('SELECT 1 FROM targets WHERE company_key=?').get(key)) fail('Startup target not found.', 404);
    const proof = await siteCheck(siteUrl((req.body as any).url), deps.get, now()).catch((e: Error) => fail(`Couldn't open their site: ${e.message}`, 502));
    return saveProof(key, proof);
  });
  // One small idea from their product or docs page, written by the model and checked (proof.ts productIdea).
  app.post('/api/v1/targets/:key/idea', {schema: {body: {type: 'object', additionalProperties: false, required: ['url'], properties: {url: {type: 'string', minLength: 1, maxLength: 2000}}}}}, async req => {
    const key = (req.params as {key: string}).key, g = db.prepare('SELECT company FROM targets WHERE company_key=?').get(key) as any || fail('Startup target not found.', 404);
    const idea = await productIdea(g.company, siteUrl((req.body as any).url), deps.ask && (p => deps.ask!(p)), deps.get, now()).catch((e: any) => fail(e.statusCode ? e.message : `Couldn't open that page: ${e.message}`, e.statusCode || 502));
    return saveProof(key, {idea});
  });
  app.get('/api/v1/targets', async () => {
    const t = now(), jobs = store.jobs();
    // Jobs grouped by company once (with YC's 1,200 startups, scanning every job per lead took 3 s).
    const byKey = new Map<string, typeof jobs>(); for (const j of jobs) { const k = companyKey(j.company); byKey.set(k, [...(byKey.get(k) || []), j]); }
    const byId = new Map(jobs.map(j => [j.id, j]));
    return {targets: (db.prepare('SELECT * FROM targets ORDER BY updated_at DESC').all() as any[]).map(g => {
      const b = db.prepare('SELECT brief_json, sources_json, built_at, error FROM company_briefs WHERE company_key=?').get(g.company_key) as any, brief = b?.brief_json ? JSON.parse(b.brief_json) : null;
      const srcs: any[] = b ? JSON.parse(b.sources_json) : [];
      const facts = brief ? Object.fromEntries(Object.entries(brief.facts || {}).filter(([, f]) => f).map(([k, f]: any) => [k, {...f, url: srcs.find(s => s.id === f.source)?.url || null}])) : {};
      const alias = ['intro', 'stealth'].includes(g.signal_kind);
      const mine = [...new Set([...(alias ? [] : byKey.get(g.company_key) || []), ...(g.linked_job_id && byId.get(g.linked_job_id) ? [byId.get(g.linked_job_id)!] : [])])];
      const roles = mine.filter(j => j.userState !== 'dismissed' && j.availability !== 'closed_confirmed').map(j => {
        const ev = (k: string) => !!db.prepare('SELECT 1 FROM job_events WHERE job_id=? AND kind=?').get(j.id, k);
        return {id: j.id, title: j.title, url: j.url, verified: j.availability === 'open', submitted: ev('submitted'), linked: ev('resume_linked')};
      });
      const people = (db.prepare('SELECT id, name, role, relationship, do_not_contact FROM contacts WHERE company_key=?').all(g.company_key) as any[]);
      const stale = !b?.built_at || t - b.built_at > 60 * DAY;
      const signalTerms = new Set<string>(brief?.signalStack || []);
      if (g.signal_text) for (const term of startupSignalSkills(g.signal_text)) signalTerms.add(term);
      const stack = brief?.stack?.length ? brief.stack : [...signalTerms].map(term => ({term, postings: 1}));
      const map = projectMap(stack);
      const known = people.find(p => !p.do_not_contact && ['known', 'referral'].includes(p.relationship) && !db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='out' AND state<>'draft'").get(p.id));
      const ready = roles.find(r => r.linked && !r.submitted), open = roles.find(r => !r.submitted);
      // One next step, from what is true now.
      const next = g.status === 'skip' ? 'Skipped' : known ? `Ask ${known.name} for an intro` : ready ? `Apply now: ${ready.title}` : open ? `Prepare the resume for ${open.title}`
        : !brief || stale ? 'Build or refresh the company brief' : people.some(p => !p.do_not_contact) && map.length ? 'Draft a project-backed note'
        : map.length ? 'Find one person on the team to write to' : 'Check whether the signal names relevant technical work';
      const timely = g.signal_at && t - g.signal_at <= 60 * DAY;
      const priority = g.status === 'skip' ? 0 : roles.some(r => r.verified && !r.submitted) ? 4 : timely && ['hiring', 'stealth'].includes(g.signal_kind) ? 3 : known || map.length ? 2 : 1;
      return {...g, proof: g.proof_json ? JSON.parse(g.proof_json) : null, brief: brief ? {facts, builtAt: b.built_at, stale, sources: srcs, error: b.error} : null, roles, people, projectMap: map, next, priority};
    }).sort((a, b) => b.priority - a.priority || (b.signal_at || 0) - (a.signal_at || 0)),
    jobs: jobs.filter(j => j.availability !== 'closed_confirmed' && j.userState !== 'dismissed').map(j => ({id: j.id, title: j.title, company: j.company}))};
  });
  return {prewrite};
}
