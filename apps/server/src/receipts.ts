// Email receipts: was this application submitted? Three answers, never two (design: FINAL_PLAN.md, "Was it submitted?").
// A receipt is a claim about one attempt at one job: the email must name that job's employer (or carry its tenant id),
// arrive after that attempt began, and point at exactly one open attempt. Anything less is "unknown" and asks you;
// mail about an application this tool never saw is ignored. These functions are pure; mail.ts reads Gmail.

export type Kind = 'confirmation' | 'not_finished' | 'code' | 'update' | 'other' | 'rejection' | 'interview' | 'assessment' | 'offer' | 'reply';
export type Suggest = 'rejection' | 'interview' | 'assessment' | 'offer' | 'reply';
export type MailFacts = {id: string; from: string; subject: string; date: number; excerpt?: string; bulk?: boolean};
export type Attempt = {jobId: string; company: string; title: string; url: string | null; startedAt: number};
export type Verdict =
  | {verdict: 'completed'; jobId: string; reason: string}
  | {verdict: 'not_completed'; jobId: string; reason: string}
  | {verdict: 'unknown'; jobIds: string[]; reason: string; suggest?: Suggest}
  | {verdict: 'status'; jobId: string; suggest: Suggest; reason: string}
  | {verdict: 'ignored'; reason: string};

const norm = (s: string) => ` ${String(s || '').toLowerCase().replace(/&amp;/g, '&').replace(/[’']/g, '').replace(/[^a-z0-9&]+/g, ' ').trim()} `;

// ---- 1. What kind of email (first match wins). Built from your inbox's real subjects (Workday, Greenhouse, iCIMS,
// Workable, SmartRecruiters, Ashby, BambooHR, Oracle, SuccessFactors, Paradox): codes and "not finished" reminders
// mention "application" too, so they are tested first; a rejection that opens with "thank you for your interest"
// is an update, not a confirmation.
const KINDS: [Kind, RegExp][] = [
  ['code', /\b(security code|verification code|one[- ]time (pass(word|code)|code)|otp|verify your (candidate |email |e-?mail )?(account|address|email)|confirm your e-?mail|activate your account|candidate (account|profile) (has been )?(created|verification)|account (has been )?(created|deactivated)|sign[- ]in (code|link)|login code)\b/i],
  ['not_finished', /\b(application (is )?incomplete|incomplete application|(you'?ve|you have) started (your |a )?(job )?application|started your (job )?application|complete (your|the)\b.{0,80}\bapplication|finish (your |the )?application|continue (your |the )?application|continue to apply for the job\b|(application|draft) (was|is) (saved|not submitted))\b/i],
  ['other', /\b(eeo|self[- ]identification|voluntary (disclosure|survey)|survey|share your experience|tell us about your application experience|video interview|submitting your response)\b/i],
  ['rejection', /\b(unfortunately|not (to )?(move|moving) forward|decided (not )?to (move|pursue|proceed)|other candidates|no longer (being )?considered|position has been filled|not selected|no interview|regret to|will not be (moving|proceeding))\b/i],
  // Strong phrases only, so a receipt that mentions "if selected for an interview" stays a receipt.
  ['offer', /\b(offer letter|pleased to (extend|offer) you|extend(ing)? (you )?an offer|(formal|verbal|job) offer|offer of employment)\b/i],
  ['interview', /\b(invite you to (an? )?(interview|phone screen|video call|call|chat|conversation)|schedule (an? |your )?(interview|phone screen|call)|interview (invitation|request)|like to (speak|talk|chat|meet) with you|availability for (an? )?(interview|call|chat)|phone screen)\b/i],
  ['assessment', /\b(complete your (conversation|screening|questionnaire|chat)|complete (the|an|your|this) (online )?(assessments?|coding (challenge|test|exercise))|hackerrank|codesignal|codility|take[- ]home (assignment|exercise|challenge)|assessments? invitation|invit(e|ed|ing) you to\b.{0,60}\bassessments?|invited to (complete|take) (an? |the )?(assessments?|test|challenge))\b/i],
  ['confirmation', /\b(thank(s| you)( so much)? for (applying|your (recent )?(job )?application|submitting your (job )?application|your interest|your resume submission)|application (has been |was )?(successfully )?(received|submitted)|application\b.{0,100}\b(has been|was) (successfully )?(received|submitted)|(we'?ve|we have|we) (got|received) your (job )?application|received your (job )?application|has received your application|application (confirmation|received|submitted|submission|acknowledge?ment)|confirmation of (your )?application|successfully applied|reviewing your application|application is under review|application to .{1,80} - \d|your application was sent to)\b/i], // the last: LinkedIn Easy Apply
  ['update', /\b(update (on|to|regarding|from)|application (status|update|feedback|follow up)|status update|information about your application|important information|regarding your (recent )?application|next steps|interview|schedule|assessment|invitation)\b/i],
];
// What would happen if they chose you is not an invitation: one employer's and DigitalOcean's thank-yous ("we'll contact you if
// we need more information or to schedule an interview", "If selected …") were suggested as interviews.
const IF_CHOSEN = /\b(if|should|once|when) (we|you|you'?re|you are|your (application|profile|background|experience|skills|qualifications)|selected|chosen|shortlisted|there)\b[^.!?]{0,160}?\b(selected|chosen|shortlisted|match(es)?|fit|need|move forward|proceed|successful|advance)\b[^.!?]{0,200}|\bif (selected|chosen|shortlisted|successful)\b[^.!?]{0,200}/gi;
export function kindOf(m: Pick<MailFacts, 'subject' | 'excerpt'>): Kind {
  // Some ATSs put non-breaking or zero-width spaces between words ("We\u00a0Received\u00a0Your Application").
  const text = `${m.subject}\n${m.excerpt || ''}`.replace(/[\u00a0\u2000-\u200b\u202f\u2060\ufeff]/g, ' ').replace(/[ \t]+/g, ' ');
  // An employer can be a test maker itself: "Thank you for applying to one employer" is no test.
  const thanks = CONFIRMS.test(m.subject), now = text.replace(/’/g, "'").replace(IF_CHOSEN, ' ').replace(thanks ? /\b(hackerrank|codesignal|codility)\b/gi : /$^/, ' ');
  for (const [kind, re] of KINDS) if (re.test(kind === 'interview' || kind === 'assessment' ? now : text)) return kind;
  return 'other';
}
const CONFIRMS = KINDS.find(([k]) => k === 'confirmation')![1];
// Written to many people, or by a survey or event tool, whatever name it is signed with: never a person's reply. Of the
// first 7 "replies" you decided, none was one. scanMail sets `bulk` from the email's own list headers.
const BULK_HOST = /(^|\.)(starred\.com|luma-mail\.com|hackajob\.com|mail-hackajob\.com|mailsuite\.com)$/;
const SURVEY = /\b(share your (experience|feedback)|your feedback matters|(complete|take) (a|our|this) (short |brief |quick )?survey|application experience survey)\b/i;
export const massMail = (m: MailFacts) => !!m.bulk || BULK_HOST.test(mailbox(m.from)?.host || '') || SURVEY.test(`${m.subject}\n${m.excerpt || ''}`);
// A one-word employer must be written as a name, or be the sender's own domain: "the companies you apply to" isn't Apply.
export function namedAsCompany(m: MailFacts, company: string) {
  const key = companyKey(company); if (key.includes(' ') || !/^[A-Z]/.test(company)) return true;
  if (mailbox(m.from)?.host.split('.').includes(key)) return true;
  return [...`${m.subject}\n${displayName(m.from)}\n${m.excerpt || ''}`.matchAll(/[A-Za-z0-9]+/g)].some(w => w[0].toLowerCase() === key && /^[A-Z0-9]/.test(w[0]));
}
// Mail that fits none of your applications still matters when its subject says interview, test or offer: Rokt's answer
// about a video interview was dropped. Studio only tells you it came.
export const worthTelling = (m: MailFacts) => {
  if (massMail(m)) return null;
  const k = kindOf({subject: m.subject});
  return k === 'interview' || k === 'assessment' || k === 'offer' ? k : isPerson(m.from) && /\binterview\b/i.test(m.subject) ? 'interview' : null;
};
// A subject that could be a polite rejection needs the body before it counts ("Thank you for your interest in X").
// Text quoted from earlier mail ("On … wrote:", "-----Original Message-----", "> …") is dropped before classifying, so an
// old "thank you for applying" under a new rejection can't decide it.
export const stripQuoted = (t: string) => {
  const cut = t.search(/^[ \t]*(On\s.{4,200}\swrote:|-{2,}\s*Original Message\s*-{2,}|From:\s.+\n[ \t]*(Sent|Date):\s)/im);
  return (cut >= 0 ? t.slice(0, cut) : t).split('\n').filter(l => !/^\s*>/.test(l)).join('\n').trim();
};
// A person writing (a recruiter's reply), not a job system: not a platform domain and not an automated mailbox.
const PLATFORM_MAIL = /(^|\.)(myworkday\.com|workday\.com|myworkdaysite\.com|greenhouse-mail\.io|greenhouse\.io|icims\.com|lever\.co|ashbyhq\.com|smartrecruiters\.com|successfactors\.(com|eu)|taleo\.net|oracle\.com|paradox\.ai|workablemail\.com|workable\.com|bamboohr\.com|jobvite\.com|kula\.ai|linkedin\.com|indeed\.com)$/;
const AUTOMATED = /^(no-?reply|noreply|do-?not-?reply|donotreply|notifications?|notify|alerts?|system|mailer|jobs|careers|recruiting|recruitment|talent|talentacquisition|hr|hiring|apply|applications?|team|hello|info|support|admin|news)$/;
// The one address a From header really gives, and the name shown with it, or null if it isn't exactly one that can be
// read for certain. Every check of who sent an email uses this. Taking the first "@" read "a@myworkday.com" <x@evil.example>
// as Workday: a name, quoted text or a comment can say anything. Refused: several senders or a group, an address
// beside a name without <>, anything unclosed or after the <>, and an address with a space, a hidden character or a
// look-alike letter in it (only plain ASCII is read). A single dot at the end is the same domain.
export function mailbox(from: string): {name: string; local: string; host: string} | null {
  const s = String(from || '').replace(/\r?\n(?=[ \t])/g, ''); // a long header folded onto the next line
  if (/[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]/.test(s)) return null;
  let name = '', address: string | null = null, quoted = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"' && address === null) {
      for (quoted = true, i++; s[i] !== '"'; i++) { if (s[i] === '\\') i++; if (i >= s.length) return null; name += s[i]; }
    } else if (s[i] === '(') {
      for (let depth = 1; depth;) { i++; if (i >= s.length) return null; if (s[i] === '\\') i++; else if (s[i] === '(') depth++; else if (s[i] === ')') depth--; }
    } else if (s[i] === '<' && address === null) {
      const end = s.indexOf('>', i); if (end < 0) return null;
      address = s.slice(i + 1, end); i = end;
    } else if (/[<>),;:]/.test(s[i]) || address !== null && !/[ \t]/.test(s[i])) return null;
    else name += s[i];
  }
  if (address === null) { if (quoted) return null; address = name; name = ''; }
  const m = /^[ \t]*([a-z0-9.!#$&'*+/=?^_`{|}~-]+)@((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9])\.?[ \t]*$/i.exec(address);
  return m && /^[\x20-\x7e\t]*$/.test(address) ? {name: name.replace(/\s+/g, ' ').trim(), local: m[1].toLowerCase(), host: m[2].toLowerCase()} : null;
}
export function isPerson(from: string) {
  const box = mailbox(from); if (!box) return false;
  const [local, plus = ''] = box.local.split('+');
  // Assistants and schedulers aren't people either: "Sage from Western Governors University" <sagescheduling@wgu.edu>.
  if (/\b(schedul|notif|no-?reply|recruit|talent|career|hiring|candidate|alerts?|mailer|bot|assistant)/i.test(local) || /^[\w ]{1,30} from \S/i.test(box.name)) return false;
  return !PLATFORM_MAIL.test(box.host) && !AUTOMATED.test(local) && !/auto-?reply|noreply/.test(plus);
}

// ---- 2. Who is it from. Company names are compared as whole words after dropping legal suffixes ("Keyfactor, Inc."
// = "Keyfactor"); a short name like "AI Fund" never matches inside "Amazon". Strong ids: the ATS tenant in the sender
// (abbott@myworkday.com, amd+autoreply@talent.icims.com) against the tenant in the job's own posting URL.
const SUFFIX = /\b(inc|llc|l l c|ltd|limited|corp|corporation|co|company|plc|gmbh|the|holdings|group)\b/g;
export const companyKey = (name: string) => norm(name).replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();
const compact = (s: string) => companyKey(s).replace(/[^a-z0-9]/g, '');
export function tenantOfMail(from: string): string | null {
  const box = mailbox(from); if (!box) return null;
  const host = box.host, local = box.local.split('+')[0];
  if (/(^|\.)myworkday\.com$|(^|\.)workday\.com$/.test(host) || /(^|\.)icims\.com$/.test(host)) return /^(no-?reply|noreply|do-?not-?reply|notifications?|system|jobs|careers|recruiting|talent)$/.test(local) ? null : local;
  return null;
}
// Hosts many employers share, and where each shows the employer. undefined: not such a host. null: it is, but this page
// doesn't show which employer, and nothing may guess. The whole part must match: "acme" is not "acme_two".
// ponytail: the shared hosts we know of; on any other, the host alone is the account. Add one here when it turns up.
const SHARED_HOSTS: [RegExp, (u: URL) => string | undefined][] = [
  // wd5.myworkdaysite.com/[en-US/]recruiting/uw/… (acme.wd5.myworkdaysite.com is already one employer)
  [/^([a-z0-9-]+\.)?myworkdaysite\.com$|^wd\d+[a-z0-9-]*\.myworkday(jobs)?\.com$/, u => workdayPath(u)],
  [/(^|\.)successfactors\.(com|eu)$/, u => only(u, 'company')],   // career4.successfactors.com/career?company=Acme
  [/\.tbe\.taleo\.net$/, u => only(u, 'org')],
  [/(^|\.)brassring\.com$/, u => only(u, 'partnerid')],
  [/(^|\.)ultipro\.(com|ca)$/, u => /^\/([^/]+)\/jobboard\//i.exec(u.pathname)?.[1]],
  [/(^|\.)dayforcehcm\.com$/, u => /^\/(?:[a-z]{2}-[a-z]{2}\/)?([^/]+)\/candidateportal(?:\/|$)/i.exec(u.pathname)?.[1]],
  [/^login\.icims\.com$/, () => undefined],
];
const workdayPath = (u: URL) => /^\/(?:[a-z]{2}-[a-z]{2}\/)?recruiting\/([^/]+)(?:\/|$)/i.exec(u.pathname)?.[1];
// Given twice, in any case or encoding, it shows no employer.
const only = (u: URL, name: string) => { const all = [...u.searchParams].filter(([k]) => { try { k = decodeURIComponent(k); } catch {} return k.toLowerCase() === name; });
  return all.length === 1 ? all[0][1] : undefined; };
// Hosts where employers share sign-in, beyond those above, for accounts and emailed links only: their mail doesn't name
// the employer the way Workday's does. Where the shape isn't known, the employer isn't clear, so no account is used.
const NOT_AN_EMPLOYER = /^(www|app|apply|login|secure|jobs|careers|api|auth|accounts?|my|id|portal|support|signin|sign-in|register|candidates?|users?|home|search|j|all|[a-z]{2}-[a-z]{2})$/i;
const first = (u: URL, next: RegExp) => { const p = u.pathname.split('/').filter(Boolean); return next.test(p[1] || '') ? p[0] : undefined; };
const ACCOUNT_HOSTS: typeof SHARED_HOSTS = [
  [/(^|\.)adp\.com$/, u => only(u, 'cid')],                                         // …/recruitment.html?cid=…
  [/(^|\.)jobvite\.com$/, u => first(u, /^(jobs?|login|apply)$/i)],
  [/^ats\.rippling\.com$/, u => first(u, /^(jobs|login|apply)$/i)],
  [/^apply\.workable\.com$/, u => first(u, /^j$/i)], [/^careers\.kula\.ai$/, u => first(u, /^\d+(-|$)/)],
  [/(^|\.)smartrecruiters\.com$/, u => /^\/oneclick-ui\/company\/([^/]+)\//i.exec(u.pathname)?.[1] ?? (u.pathname.startsWith('/oneclick-ui') ? undefined : first(u, /^/))],
  [/^(jobs\.(eu\.)?lever\.co|jobs\.ashbyhq\.com)$/, u => first(u, /^/)],
  [/^(boards|job-boards)(\.eu)?\.greenhouse\.io$/, u => u.pathname.startsWith('/embed') ? only(u, 'for') : first(u, /^/)],
  [/(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com)$/, () => undefined],
  [/(^|\.)(paylocity\.com|paradox\.ai|ukg\.net|avature\.net|eightfold\.ai|csod\.com)$/, () => undefined],
  [/^(www|app|login|secure|my|id|auth|accounts?|portal|api|jobs|careers)\.(recruitee\.com|breezy\.hr|applytojob\.com|bamboohr\.com|teamtailor\.com|workable\.com|rippling\.com|kula\.ai|taleo\.net|icims\.com|pinpointhq\.com|personio\.(de|com)|oraclecloud\.com)$/, () => undefined],
];
export const accountTenant = (u: URL) => sharedTenant(u) ?? (SHARED_HOSTS.some(([re]) => re.test(u.hostname)) ? null : tenantIn(ACCOUNT_HOSTS, u, NOT_AN_EMPLOYER));
export const sharedTenant = (u: URL) => tenantIn(SHARED_HOSTS, u);
function tenantIn(hosts: typeof SHARED_HOSTS, u: URL, never?: RegExp): string | null | undefined {
  const hit = hosts.find(([re]) => re.test(u.hostname)); if (!hit) return undefined;
  const t = hit[1](u)?.toLowerCase() || '';
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(t) && !never?.test(t) ? t : null;
}
export function tenantOfUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url), h = u.hostname.toLowerCase();
    return /^([a-z0-9-]+)\.wd\d+\.myworkday(?:jobs|site)\.com$/.exec(h)?.[1]   // acme.wd1.myworkdayjobs.com
      // wd5.myworkdaysite.com/[en-US/]recruiting/uw/…: UW's emails come from uw@otp.workday.com and were all ignored as
      // "no open application for this employer", its name never being "UW" on the job.
      || (/(^|\.)myworkdaysite\.com$/.test(h) ? sharedTenant(u) : undefined)
      || /^(?:careers|jobs|uscareers|external)-([a-z0-9-]+)\.icims\.com$/.exec(h)?.[1]   // careers-amd.icims.com
      || /^([a-z0-9-]+)\.icims\.com$/.exec(h)?.[1] || null;
  } catch { return null; }
}
const displayName = (from: string) => mailbox(from)?.name || '';
// The words the email uses that could name the employer: subject, sender's display name, and the excerpt when fetched.
const mailText = (m: MailFacts) => norm(`${m.subject} ${displayName(m.from)} ${m.excerpt || ''}`);
export function names(m: MailFacts, a: Attempt) {
  const key = companyKey(a.company), tenant = tenantOfMail(m.from), jobTenant = tenantOfUrl(a.url);
  if (tenant && jobTenant && tenant === jobTenant) return true;
  if (tenant && compact(a.company) && tenant.replace(/[^a-z0-9]/g, '') === compact(a.company)) return true;
  return key.length >= 2 && mailText(m).includes(` ${key} `);
}
export const namesTitle = (m: MailFacts, a: Attempt) => { const t = norm(a.title).trim(); return t.length >= 6 && mailText(m).includes(` ${t} `); };

// ---- 3. The verdict for one email against the open attempts (jobs with a Fill in the last 7 days, not submitted).
export const SKEW_MS = 2 * 60000;
// known: the attempts are already this email's (a reply in a conversation tied to that job), so it needn't name them.
export function decide(m: MailFacts, attempts: Attempt[], known = false): Verdict {
  const mine = known ? attempts : attempts.filter(a => names(m, a));
  if (!mine.length) return {verdict: 'ignored', reason: 'no open application for this employer'};
  // An email about one of your open applications is decided on its text, not its subject: a rejection can be titled
  // "Thank you for your application". The reader fetches the body first; without it nothing is recorded.
  if (!m.excerpt) return {verdict: 'unknown', jobIds: mine.map(a => a.jobId), reason: 'the email text was not read'};
  let kind = kindOf(m);
  if ((kind === 'update' || kind === 'other') && isPerson(m.from) && !massMail(m) && (known || mine.some(a => namedAsCompany(m, a.company)))) kind = 'reply';
  if (kind === 'code' || kind === 'update' || kind === 'other') return {verdict: 'ignored', reason: `${kind} email`};
  const sug = (['rejection', 'interview', 'assessment', 'offer', 'reply'] as Kind[]).includes(kind) ? {suggest: kind as Suggest} : {};
  // A stage change that names the job's own title is about that job even when it came before your Fill (you applied
  // there earlier): Symbotic's "not to move forward ... for the R8496 New Grad- Robotics Software Engineer" was asked
  // as "an earlier application?" with no job. It is still a suggestion for your Yes. A confirmation from before
  // the Fill stays a question: it may be an earlier application, not this one.
  const titledEarlier = kind !== 'confirmation' ? mine.filter(a => namesTitle(m, a)) : [];
  const after = titledEarlier.length === 1 ? titledEarlier : mine.filter(a => m.date >= a.startedAt - SKEW_MS);
  if (!after.length) return {verdict: 'unknown', jobIds: mine.map(a => a.jobId), reason: 'it arrived before you pressed Fill on this job (an earlier application?)', ...sug};
  let pick = after;
  if (after.length > 1) { const titled = after.filter(a => namesTitle(m, a)); if (titled.length !== 1) return {verdict: 'unknown', jobIds: after.map(a => a.jobId), reason: `it names ${after[0].company} but not which of its ${after.length} jobs`, ...sug}; pick = titled; }
  const a = pick[0];
  // A rejection, interview, assessment, offer or a person's reply is a suggestion: it waits for your Yes in Today.
  if (kind === 'rejection' || kind === 'interview' || kind === 'assessment' || kind === 'offer' || kind === 'reply')
    return {verdict: 'status', jobId: a.jobId, suggest: kind, reason: `${kind === 'reply' ? 'a reply' : `looks like ${kind === 'offer' ? 'an offer' : kind === 'interview' ? 'an interview invitation' : kind === 'assessment' ? 'an assessment invitation' : 'a rejection'}`} from ${a.company}`};
  return kind === 'confirmation'
    ? {verdict: 'completed', jobId: a.jobId, reason: `confirmation from ${a.company} after your Fill`}
    : {verdict: 'not_completed', jobId: a.jobId, reason: `${a.company} says the application isn't finished`};
}
