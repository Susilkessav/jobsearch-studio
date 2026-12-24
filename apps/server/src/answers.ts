// Step 6: answer any application-form field from the knowledge base, and ask only what it can't answer.
// Order per field: (1) an answer you confirmed before, matched by meaning (slot) or wording; (2) the KB
// (resume/kb/profile.json + facts.json); (3) the local model, choosing an option or drafting a short answer
// only from KB text it can quote (needs your OK); (4) ask you. Sensitive questions (work authorization,
// sponsorship, EEO, salary, start date, relocation, on-site, legal age) never fill until you've confirmed
// them once; a KB value is offered as the suggestion.
import {CACHE_BREAK, modelChat, ollamaBody, unmarked, type Task} from './models.ts';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {approvalsSince} from './posting-change.ts';
import type {Store} from './store.ts';
import {hash} from './db.ts';
import {asksNothing, legalForm, namesOtherCountry, plainWording, signs, usOnly, type Legal, type When} from './wordings.ts';
import {CHECKS, RULES, factWhere, kbJson, kbText, roleTitle} from './studio.ts';
import {norm} from './names.ts';
export {norm} from './names.ts';

// Page IDs can contain a whole question or joined option IDs; preserve them across every API.
export const FIELD_ID_MAX = 4000;
// Employer labels can contain instructions needed to identify the exact question.
export const FIELD_LABEL_MAX = 4000;

export type Field = {id: string; label: string; type: string; options?: string[]; required?: boolean; maxLength?: number};
export type Resolved = {id: string; label: string; slot: string | null; value: string | null; source: 'answer' | 'kb' | 'model' | null;
  status: 'fill' | 'confirm' | 'ask' | 'skip'; sensitive: boolean; eeo: boolean; note?: string; evidence?: string; claimIds?: string[]; options?: string[]; required?: boolean; type?: string; written?: boolean; drafted?: boolean; maxLength?: number; held?: string; approved?: boolean};

export function answerLimit(field: Pick<Field,'label'|'maxLength'>) {
  const named = /\b(?:max(?:imum)?\.?|limit(?:ed to)?|up to|at most|no more than)\s*:?\s*(\d{1,5})\s*characters?\b|\b(\d{1,5})\s*[- ]?\s*characters?\s*(?:max(?:imum)?|limit|or fewer)\b/i.exec(field.label);
  const length = Math.min(field.maxLength ?? Infinity, named ? Number(named[1] || named[2]) : Infinity);
  return Number.isSafeInteger(length) && length >= 0 ? length : undefined;
}

// The same question as worded on two copies of a form (read ahead, and the page you fill): equal once a trailing
// "(Optional)" / "Required" is dropped. An id alone isn't enough on sites that number fields as they draw them
// (SmartRecruiters' spl-form-element_10, Rippling's field-8): the same id can be another question on the other copy.
const bare = (s: string) => norm(s).replace(/( (optional|required))+$/, '');
export const sameQuestion = (a: string, b: string) => !!bare(a) && bare(a) === bare(b) && signs(a) === signs(b); // "salary (€)" isn't "salary ($)"
// A saved row for this field: by id when its wording agrees too (most words in common), else by wording alone.
export function sameField<T extends {label: string}>(saved: T[], idOf: (x: T) => string, field: {id: string; label: string}) {
  const words = (s: string) => new Set(bare(s).split(' ').filter(w => w.length > 2));
  const agree = (x: T) => { const a = words(x.label), b = words(field.label); if (!a.size || !b.size) return true;
    return [...a].filter(w => b.has(w)).length >= Math.min(a.size, b.size) / 2; };
  return saved.find(x => idOf(x) === field.id && agree(x)) || saved.find(x => sameQuestion(x.label, field.label));
}
export const profile = () => kbJson('profile.json');
export const {skillsIn, withImplied} = createRequire(import.meta.url)(join(RULES, 'skill_dict.js'));
const {rankTerms} = createRequire(import.meta.url)(join(CHECKS, 'jd_terms.js'));
// On forms, a skill counts when a job or project fact backs it or you confirmed real exposure to it (facts.json
// skills_only: Kubernetes, Go, Snowflake…). Skills you have no exposure to (skills_only.not_used) never get a model "Yes".
// (The resume keeps its stricter rule, T-05/T-12: skills_only never appear in a bullet.)
// listed = false: only skills a job or project fact shows (not the ones you list without a fact).
export const factBacked = (listed = true) => { const f = kbJson('facts.json'); return withImplied([...f.facts.flatMap((x: any) => x.skills), ...(listed ? f.skills_only?.terms || [] : [])]) as Set<string>; };

// Question meaning, by wording. Order matters: specific patterns before general ones.
// confirm: not sensitive, but a KB guess you should see once (preferred name defaults to your first name).
// wordsOnly: matched on the question's words alone, not with the field id (an anchored pattern can't see past an id).
type Slot = {slot: string; re: RegExp; wordsOnly?: boolean; sensitive?: boolean; eeo?: boolean; confirm?: boolean; perJob?: boolean; kb?: (p: any, job: {company?: string}, label?: string) => string | null};
// Your latest job, as on your resume: the profile's last employer and title, with that role's dates and place from your
// facts (a volunteer role is never it). For a work-history entry on a form (SmartRecruiters' Experience).
const monthYear = (s?: string) => { const m = /([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/.exec(s || ''); const i = m ? MONTHS.findIndex(x => x.startsWith(m[1].toLowerCase())) : -1; return i >= 0 ? `${String(i + 1).padStart(2, '0')}/${m![2]}` : null; };
// The job a form's entry is for. It names its company and start when the page already holds them ("Experience at Acme
// (01/2025): Title"): then only the one job of yours that fits, never another's title or dates; no single fit is yours.
const entryRole = (p: any, label = '') => {
  const m = /^experience(?: at (.+?))?(?: \((.+?)\))?: /i.exec(label), at = norm(m?.[1] || ''), start = m?.[2];
  if (!at && !start) return latestRole(p);
  const fits = (Object.values(kbJson('facts.json').roles || {}) as any[]).filter(r => (!at || norm(r.employer) === at)
    && (!start || monthYear(String(r.dates).split(/\s+--?\s+|–/)[0]) === start));
  return fits.length === 1 ? fits[0] : null; };
const latestRole = (p: any) => { const roles = Object.values(kbJson('facts.json').roles || {}) as any[];
  return roles.find(r => !r.volunteer && r.employer === p.experience?.lastEmployer && r.title === p.experience?.lastTitle) || roles.find(r => !r.volunteer) || null; };
// Your status, not whether you need sponsorship: yours only, never from the profile or a model (21 of 29 such
// wordings could reach a model). Some words count only when the question isn't about sponsorship, since a sponsorship
// question often lists them as examples ("sponsorship for visa status, such as OPT").
const STATUS = new RegExp([
  /(?<!corporate |good |global |digital )\bcitizens?(hip)?\b(?! (bank|developer|scien))/, /permanent residen(ts?|cy)\b|\bgreen ?card/,
  /\basyl(ee|um)|\brefugees?\b|\bprotected individual/, /\b(u s|us|united states) persons?\b/, /\bnationalit(y|ies)\b|\bnational origin\b|\bnationals? of\b/,
  /\b(u s|us|united states|foreign|dual|third country) nationals?\b(?! (sales|team|account|market|security))/,
  /\b(country|place|city|state) of (birth|origin)\b|\bbirth ?(place|country)\b|\byou (were )?born\b/,
  /\bexport (control|compliance|administration|licen[sc]|law|regulat)|\bitar\b|\bear (controlled|regulat|licen|compliance)|\b(the|under|to) ear\b/,
  /\b(held|had)\b.{0,40}\bh ?1b\b|\bh ?1b (status|petition)|petition (was )?approved/,
  /\bpassports?\b|\bnaturali[sz]ed\b|\b(you|i am) (an? )?american\b(?! \w)|\blpr\b|\bi ?(20|94)\b|\b(hold|on|have) (a |an )?tn\b|\bstem extension\b|\b(cuba|iran|north korea|syria)\b/,
  /\b(f|j|m) ?1\b (student|status|visa|or|opt)|^(f|j|l|o|h) ?1b?( \w)?$/,
].map(r => r.source).join('|') + `|^(?!.*sponsor).*(${[
  /\bopt\b(?! (in|out|into|to|for)\b)|\bopt to h ?1b/, /\bcpt\b(?! cod)/, /\bead\b|(optional|curricular) practical training|employment authori[sz]ation (document|card)/,
  /\b(visa|immigration|residency) (status|type|category|class|history|document)/,
  /\b(on|hold|holding|have|under|current|currently|what|which) (?:(?!require|need|request)\w+ ){0,3}visa\b/,
  /(work|employment) authori[sz]ation (status|type|category|expir)|\b(status|type|basis|category|what (is|s)|when does) .{0,30}(work|employment) authori[sz]ation/,
].map(r => r.source).join('|')})`);
// "Have you worked here before?": No only for this job's employer, named or meant ("us", "here"), and only when
// your facts link you to nothing like it. They list every job, but a place you volunteered or studied isn't a plain No,
// and neither is another employer named in the question.
const nameOf = (org: string) => norm(org).split(' ').find(w => !['the', 'a', 'an'].includes(w)) || '';
const linkedTo = (p: any, text: string) => [...Object.values(kbJson('facts.json').roles as Record<string, {employer: string}>).map(r => r.employer), p.education?.latest?.school, p.education?.previous?.school]
  .some(org => org && nameOf(org) && norm(text).replace(/ /g, '').includes(nameOf(org)));
const workedHere = (p: any, job: {company?: string}, label = '') => !job.company || linkedTo(p, `${job.company} ${label}`) ? null
  : ` ${norm(label)} `.includes(` ${nameOf(job.company)} `) || /\b([Hh]ere|us|[Tt]his (company|organi[sz]ation|employer|firm)|[Oo]ur (company|organi[sz]ation|firm|group))\b/.test(label) ? 'No' : null;
// About you, and never from the profile or a model (safety review).
const PRIVATE = new RegExp([/\b(date|year|month) of birth\b|\bdob\b|\bbirth ?(date|day|year)\b|\byour (current )?age\b|\bhow old are you\b|\bage (range|group|bracket)\b/,
  /\bsocial security\b|\bssn\b|\bnational insurance\b|\b(driver s? ?|national |government |tax|taxpayer )(licen[sc]e|id|identification|identity)( card)? ?(number|no)\b/,
  /\bfelon(y|ies)?\b|\bmisdemeanou?rs?\b|\bconvicted\b|\barrested\b|\bcriminal (record|history|convict|offen[sc]e|charge|background)/,
  /\breligio(n|us (belief|affiliation))|\bmarital\b|\bare you (single|married|divorced)\b|\bpregnan/,
  /\bneurodiver|\b(health|medical) (condition|status|history|issue|problem)|\bimpairments?\b|\bmental (illness|disorder)|\bchronic\b/,
  /\b(military|armed forces|national guard|reserves)\b.{0,20}\b(status|service|branch|spouse|member)|\b(served?|serving) in\b.{0,20}\b(military|armed forces|army|navy)/,
  /\b(person|people) of colou?r\b|\bfirst generation\b/].map(r => r.source).join('|'));
// Everyday phrases that share a word with a sensitive question. Only the phrase is set aside, so "Do you need
// sponsorship to work for Visa?" is still about sponsorship.
// The same families in any wording (second review). Too broad only asks; EVERYDAY and the near words keep ordinary
// engineering questions out ("package manager", "parent classes", "40+ hours").
const any = (...list: RegExp[]) => new RegExp(list.map(r => r.source).join('|'));
const WORK_RIGHTS = any(/\b(can|could|are|do|may|will|would|is) (you|your)\b.{0,60}\b(work|working|employment)\b.{0,15}\b(in|to) (the )?(u ?s|usa|united states|america)\b/,
  /\bwork(ing)? (papers|rights)\b|\bemployment rights\b|\bright to (live|remain|reside)\b|\be verify\b|\b(residency|legal|lawful) status\b|\b(live|living|reside|stay|remain)\b.{0,25}\b(legally|lawfully)\b/,
  /\b(accept|take up) employment\b|\bwork for (any|another|multiple) (company|employer)/);
const WORK_HELP = any(/\bpetition(s|ed|ing)?\b.{0,40}\b(you|your|status|visa|work)\b|\bfil(e|ed|ing)\b.{0,25}\bpetition|\bi (129|130|140|485|765)\b|\blabor certification\b|\bstart perm\b|\bperm (filing|process|sponsorship)/,
  /\b(support|assistance|help|paperwork|involvement|lawyers?)\b.{0,50}\bto (legally |lawfully )?(work|be employed|stay|remain)\b.{0,20}\b(u ?s|usa|united states|america|country|legally|lawfully)\b|\bassistance\b.{0,30}\b(remain|stay)\b/);
const PAY = any(/\b(desired|expected|target|ideal|minimum|current|total) (\w+ )?(package|comp|hourly|income|bonus|equity|stipend|ctc|remuneration|ote)\b/,
  /\b(comp|package|financial|monetary|income|money|bonus|equity|earning|stipend) (expectation|requirement|range|target)|\bhow much\b.{0,30}\b(earn|make|paid)\b|\b(be|get|being) paid\b|\b(hourly|daily|day) rate\b|\bexpect to (earn|make)\b/);
const AGE = any(/\bare you (currently |now |already |at least |over |under |above |below |older than |younger than |more than |less than |aged |between |age |the age of )*(?!18)\d\d\b(?! (plus )?(hours?|percent|minutes|miles|days|weeks|wpm|pounds|lbs))/,
  /\bbetween 18 and \d\d\b|\bage (of )?(?!18)\d\d\b|\b(turned|reached) (?!18)\d\d\b|\b(?!18)\d\d years? (old|of age)\b|\blegal (working )?age\b|\bborn (before|after|in|on)\b|\bmillennial|\bboomer|\bgen z\b/);
const TRAIT = any(/\bskin (colou?r|tone)\b|\bcomplexion\b|\bancest(ry|ral)\b|\bheritage\b|\bcaste\b|\bindigenous\b|\b(a|any|which|your) tribe\b|\btribal\b|\bnative american\b|\b(racial|ethnic|a) minority\b(?! class)|\bminority (group|status)|\bunder ?represented\b/,
  /\bcaregiver\b|\b(have|your) (any )?(children|kids|dependents)\b|\bare you a (parent|mother|father)\b|\bfamily (status|plans)\b|\byour faith\b|\b(church|mosque|temple|synagogue)\b/,
  /\bare you (\w+ )?disabled\b|\bgenetic (condition|information|test)|\bdiagnosed with\b|\byour (height|weight)\b|\bmother tongue\b|\bnative (language|speaker)\b|\bmedications?\b/,
  /\bpolitical (view|belief|affiliation|part)|\bunion member|\bpled\b|\bguilty\b|\ba crime\b|\bhave you served$|\bpell grant\b|\blow income\b|\bsocioeconomic\b|\bdomestic violence\b|\bdrug (test|use|screen)|\bbankrupt|\bcredit (history|score)\b/,
  /\b(need|require|request)\w* (\w+ ){0,4}accommodations?\b/);
const EVERYDAY = /\bpackage managers?\b|\bexecutive sponsors?\b|\bsponsoring executives\b|\bvisa (payments?|network|inc|cards?)\b|\b(work|worked|working|employed) (at|for|by) visa\b|\b(teaching|taught|teach|tutoring|supporting) (disabled (students|children|people)|(students|children|people) with disabilities)\b|\b(hiring|recruiting) veterans\b|\bpay attention\b|\bpay per click\b/g;
const SLOTS: Slot[] = [
  {slot: 'immigration_history', re: STATUS, sensitive: true, kb: () => null},
  {slot: 'clearance', re: /(?<!customs |medical |import )\bclearance\b(?! (sale|item|price))|\bts sci\b|\btop secret\b|\bpublic trust\b|\bpolygraph\b|\bactive secret\b|\bsecret or ts\b/, sensitive: true, kb: () => null},
  {slot: 'private', re: PRIVATE, sensitive: true, kb: () => null},
  {slot: 'private', re: TRAIT, sensitive: true, kb: () => null},
  {slot: 'private', re: AGE, sensitive: true, kb: () => null},
  {slot: 'private', re: /^age( required)?$/, wordsOnly: true, sensitive: true, kb: () => null},
  // A signed name or date, such as a disability form's: you sign each form yourself. "Name" and "Date" are told
  // from yours by the form's words or id, and a bare "Date" is nothing else. Never saved, reused or approved.
  {slot: 'signature', re: /\bsignature\b|\be ?sign\b|\bsigned (name|date|by|on)\b|\bdate signed\b|\b(today s|todays|current) date\b|\b(type|enter|print|typing|entering) (your|my) (full |legal )*name\b.{0,40}\b(sign|certif|acknowledg|agree|confirm|attest)|^(your |full |employee )*(name|date)\b.*(disabilit|self ?identif)/, sensitive: true, perJob: true, kb: () => null},
  {slot: 'signature', re: /^date( (required|optional|mm|dd|yyyy))*$|(disabilit|self ?identif).{0,60}\b(name|date)$/, wordsOnly: true, sensitive: true, perJob: true, kb: () => null},
  // Yours each time: no record is complete enough to answer these.
  {slot: 'relatives', re: /\brelatives?\b|\bfamily members?\b|\b(are|is) (\w+ ){1,3}related to\b|\b(spouse|sibling|parent|immediate family)\b.{0,60}\b(work|employ)/, perJob: true, kb: () => null},
  {slot: 'applied_before', re: /\b(previously|ever|already) (\w+ ){0,3}(applied|interviewed) (for|to|with|at|here)\b|\b(applied|interviewed) (for|to|with|at|here)\b.{0,60}\b(before|previously|in the past|(past|last) \w+ (month|year))/, perJob: true, kb: () => null},
  // A work or education entry the filler names by its section ("Experience: Title", "Education: From").
  // perJob: one entry's title or dates saved once must never answer another's, so these come only from your facts.
  {slot: 'experience_title', re: /^experience (at .+ )?(\d\d \d{4} |start not read )?(job )?title$/, wordsOnly: true, perJob: true,
    kb: (p, _j, label) => { const r = entryRole(p, label); return r ? `${r.title}${r.volunteer ? ' (Volunteer)' : ''}` : null; }},
  {slot: 'experience_company', re: /^experience (at .+ )?(\d\d \d{4} |start not read )?(company|employer)$/, wordsOnly: true, perJob: true, kb: (p, _j, label) => entryRole(p, label)?.employer || null},
  {slot: 'experience_location', re: /^experience (at .+ )?(\d\d \d{4} |start not read )?(office )?location$/, wordsOnly: true, perJob: true, kb: (p, _j, label) => entryRole(p, label)?.location || null},
  {slot: 'experience_from', re: /^experience (at .+ )?(\d\d \d{4} |start not read )?(from|start)( date)?$/, wordsOnly: true, perJob: true, kb: (p, _j, label) => monthYear(String(entryRole(p, label)?.dates || '').split(/\s+--?\s+|–/)[0])},
  {slot: 'experience_to', re: /^experience (at .+ )?(\d\d \d{4} |start not read )?(to|end)( date)?$/, wordsOnly: true, perJob: true, kb: (p, _j, label) => { const end = String(entryRole(p, label)?.dates || '').split(/\s+--?\s+|–/)[1]; return /present/i.test(end || '') ? null : monthYear(end); }},
  {slot: 'education_from', re: /^education (from|start)/, wordsOnly: true, kb: p => monthYear(p.education?.latest?.start)},
  {slot: 'education_to', re: /^education (to|end)/, wordsOnly: true, kb: p => monthYear(p.education?.latest?.end)},
  // "School location" (SmartRecruiters) is where the school is, not its name (it got "Example State University").
  {slot: 'school_location', re: /\b(school|institution|university|college) (location|city)\b/, kb: p => p.education?.latest?.location || null},
  // Ashby's Education History (_systemfield_education_history, required on 26 forms) is a repeatable widget, not a
  // box: the filler enters each degree from your facts (studioFillProfile). This value is what the answer sheet shows.
  {slot: 'education_history', re: /^education history\b/, wordsOnly: true, kb: p => (['latest', 'previous'] as const).map(k => p.education[k]).filter(Boolean)
    .map((e: any) => `${e.degree}, ${e.major}, ${e.school} (${e.start} – ${e.end})`).join('; ') || null},
  // Education blocks (Greenhouse ids school--0, degree--0, discipline--0, start-year--0, end-month--0 …); --0 is your latest degree.
  // These come first so "Start date year" means when your degree started, not when you can start the job.
  {slot: 'edu_start_year', re: /start ?year|start date year/, kb: p => p.education.latest.start.match(/\d{4}/)?.[0] || null},
  {slot: 'edu_start_month', re: /start ?month|start date month/, kb: p => p.education.latest.start.split(' ')[0]},
  {slot: 'edu_end_year', re: /end ?year|end date year/, kb: p => p.education.latest.end.match(/\d{4}/)?.[0] || null},
  {slot: 'edu_end_month', re: /end ?month|end date month/, kb: p => p.education.latest.end.split(' ')[0]},
  // "Preferred First & Last Name" (one employer's Ashby form) wants both: your preferred first name and your last name.
  {slot: 'preferred_name', re: /preferred (first )?(and )?(last )?name|nick ?name/, confirm: true, kb: (p, _j, label) => { const first = p.name.preferred || p.name.first;
    return /last name/i.test(label || '') ? `${first} ${p.name.last}` : first; }},
  {slot: 'first_name', re: /^(legal )?first name|given name/, kb: p => p.name.first},
  {slot: 'last_name', re: /^(legal )?last name|surname|family name/, kb: p => p.name.last},
  {slot: 'full_name', re: /^((full|legal|your) )*name( (systemfield )?name)?$|^legal name( first( name)?,? last( name)?)?$/, kb: p => p.name.full}, // Lever's field is named "name" ("Full name name"), Ashby's "_systemfield_name"
  {slot: 'full_name', re: /^(your )?first (and )?last name$/, wordsOnly: true, kb: p => p.name.full}, // n8n's "First and last name"
  // "Please list legal first and last name", "First and Last Legal Name", "What is your full legal name, as presented on your ID?"
  {slot: 'full_name', re: /^(please (list|enter|provide|share) )?(what is )?(your )?((full )?legal (first (and )?last )?name|first (and )?last legal name)( as (presented|shown|it appears) on your id)?$/, wordsOnly: true, kb: p => p.name.full},
  // "Have you ever been issued an Acme Employee ID or Acme email address?" is a worked-here-before
  // question, not an email field; "Phone Extension" and "Phone Device Type" are not your phone number.
  // "Have you worked for NetBrain previously?": No, when it names this employer ("worked with Python before" is a
  // skill question, and "at a startup before" isn't about this employer, so neither is answered here).
  {slot: 'previously_employed', re: /ever been issued .{0,60}(employee id|e ?mail)|(employee id|badge) .{0,40}(ever|before|previously)|\b(worked|been employed) (for|at) .{1,40}\b(previously|before)\b/, perJob: true, kb: workedHere},
  // Facts every role shows: only internships and a co-op, none for a government.
  {slot: 'fulltime_before', re: /full.?time .{0,60}(excluding|not including|other than) internships?/, confirm: true, kb: p => /intern|co-?op/i.test(p.experience.lastTitle) && p.experience.currentlyEmployed === 'No' ? 'No' : null},
  {slot: 'government_employee', re: /(employed by|worked (for|at)) (any |a )?government|government (body|agency|entity|employee)/, confirm: true, kb: () => 'No'},
  {slot: 'email', re: /e ?mail/, kb: p => p.contact.email},
  {slot: 'phone_extension', re: /(phone )?extension|\bext\b/, kb: () => null},
  {slot: 'phone_type', re: /phone (device )?type|type of phone|phone device/, kb: () => 'Mobile'},
  // Not "mobile development", an iPhone app, or a phone screen (each got the phone number).
  // Workday's "Country Phone Code" asks the country's code, not the number (Litera got "(555) 010-0100" there).
  {slot: 'phone_country', re: /\b(country )?(phone|dial(l)?ing|calling) (country )?code\b|\bphone country\b/, kb: p => /^(united states|usa?)$/i.test(String(p.location?.country || '').trim()) ? 'United States of America (+1)' : null},
  {slot: 'phone_extension', re: /\bphone ext(ension)?\b|^ext(ension)?$/, kb: () => null}, // you have none: never a code or number
  {slot: 'phone', re: /(?<!\bi)(?<!smart)(?<!head)(?<!micro)phone(?! (screen|interview|call|support|app|sales))|\b(mobile|cell|contact) (number|no|contact)\b/, kb: p => p.contact.phone},
  {slot: 'phone', re: /^(your |primary )?(mobile|cell)( (required|optional))*$/, wordsOnly: true, kb: p => p.contact.phone},
  {slot: 'linkedin', re: /linked ?in/, kb: p => p.links.linkedin},
  {slot: 'github', re: /git ?hub(?! (actions?|copilot|enterprise|workflows?|pages|packages|codespaces|apps?|api|flow)\b)/, kb: p => p.links.github},
  {slot: 'website', re: /website|portfolio|personal (site|url)|other (link|url)/, kb: p => p.links.website},
  {slot: 'hispanic', re: /hispanic|latin[oax]/, eeo: true, kb: p => p.eeo?.hispanicLatino ?? null},
  {slot: 'race', re: /\brace\b|ethnic/, eeo: true, kb: p => p.eeo?.race ?? null},
  // Not "Name pronounciation" (one employer's spelling): that asks how to say your name.
  {slot: 'pronouns', re: /\bpronouns?\b|\bhe (him|she)\b|\bshe (her|they)\b|\bthey them\b/, eeo: true, kb: p => p.eeo?.pronouns ?? null},
  // "Do you identify as transgender?" has "gender" in it and got the gender answer. Both come before gender.
  {slot: 'orientation', re: /transgender|cisgender|sexual (orientation|identity)|\bsexuality\b|\blgbt\w*|\bqueer\b|\bgay\b|\blesbian\b|\b(bi|a|pan|homo|hetero)sexual\b|\bintersex\b|\bnon ?binary\b|\bgender ?(queer|fluid)\b|\btwo spirit\b|\b(you|as) straight\b|\bsame sex\b/, eeo: true, kb: () => null},
  {slot: 'gender', re: /gender|\bsex\b/, eeo: true, kb: p => p.eeo?.gender ?? null},
  {slot: 'veteran', re: /veteran/, eeo: true, kb: p => p.eeo?.veteran ?? null},
  // Workday puts these ordinary fields under selfIdentifiedDisabilityData; that container is not their question.
  {slot: 'employee_id', re: /^(employee|worker|staff) (id|number)( if applicable)?$/, wordsOnly: true, perJob: true, kb: () => null},
  {slot: 'form_language', re: /^language( english)?$/, wordsOnly: true, perJob: true, kb: () => null},
  {slot: 'disability', re: /disabilit/, eeo: true, kb: p => p.eeo?.disability ?? null},
  // Your immigration history and citizenship aren't "do you need sponsorship": "Have you held H-1B status…?" and
  // "…permanent resident… (not student visas)" got your sponsorship Yes (one employer). STATUS, at the top, has them.
  {slot: 'sponsorship', re: /sponsor|\bh ?1 ?b\b|h1b|\bvisas?\b|\bpetition for (me|you)\b/, sensitive: true, kb: p => p.workAuthorization.sponsorshipNowOrFuture},
  {slot: 'work_auth_now', re: /\b(legally|lawfully|legal (right|status)|eligib\w+|entitled|authori[sz]ed|permitted|allowed|right to)\b.{0,30}\b(work|employed|employment)\b|\b(work|employment) eligibility\b|\b(work|able) .{0,20}\bany (us |u s )?employer\b|authori[sz]ed to (work|be employed)|authori[sz]ation to work|eligible to work|eligible to (begin|start|commence) (employment|work)|right to work|legally (able|permitted)|permitted to work|work permit|\b(have|unrestricted) (\w+ ){0,4}(work|employment) authori[sz]ation/, sensitive: true, kb: p => p.workAuthorization.authorizedNow},
  {slot: 'immigration_history', re: /(work|employment) authori[sz]ation|\bimmigra(tion|nt)/, sensitive: true, kb: () => null}, // what's left is about your status
  {slot: 'immigration_history', re: WORK_HELP, sensitive: true, kb: () => null},
  {slot: 'immigration_history', re: WORK_RIGHTS, sensitive: true, kb: () => null},
  {slot: 'salary', re: /salary|compensation|pay (range|band|rate|expectation)|\b(hourly|expected|desired) (rate|pay|wage)|remuneration|\bctc\b|\bpay\b|\bwages?\b|\bearnings\b|\bote\b|\brate expectations?\b/, sensitive: true, kb: p => p.preferences.salaryExpectation},
  {slot: 'salary', re: PAY, sensitive: true, kb: () => null}, // pay asked another way
  // "Are you able to start working within 30-60 days of applying? (If you are close to completing your degree…)" was read
  // as a degree question. Yes when your start date is sooner than the shortest number; sensitive like a start date.
  {slot: 'start_within', re: /\b(start|begin|join)( working| work)? within \d+/, sensitive: true, kb: (p, _j, label = '') => {
    const days = Number(/within (\d+)/i.exec(label)?.[1]), start = String(p.preferences.startDate || '');
    // "Immediately" (or ASAP, now) is zero days: sooner than any number asked about.
    const m = /^\s*(immediate(ly)?|asap|as soon as possible|now|right away)\b/i.test(start) ? ['0 days', '0', 'day'] : /(\d+)\s*(day|week|month)/i.exec(start);
    if (!days || !m) return null; const n = Number(m[1]) * ({day: 1, week: 7, month: 30} as Record<string, number>)[m[2].toLowerCase()];
    return n <= days ? 'Yes' : null; }},
  {slot: 'start_date', re: /start date|earliest.{0,20}start|\b(when|how soon) (can|could|would|are) you .{0,20}\b(start|begin|join)\b|available to (begin|start) (employment|work)|when can you start|how soon (are you able to|can you|could you) (start|begin|join)|available to start|notice period|how much notice (would|do|will) you|\bearliest (you|date) (could|can|to) (join|start)/, sensitive: true, kb: p => startOn(p.preferences.startDate)},
  {slot: 'relocate', re: /relocat/, sensitive: true, kb: p => p.preferences.willingToRelocate},
  // "Do you reside in CST or EST?": from your address, never the model (it misreads the "or"). Offered for your OK.
  {slot: 'timezone', re: /\b(reside|located|live|living|based)\b.{0,40}\b(est|cst|mst|pst|edt|cdt|mdt|pdt|eastern|central|mountain|pacific)\b|\btime ?zone\b/, confirm: true, kb: (p, _job, label = '') => timeZoneAnswer(p.location?.stateCode || p.location?.state, label)},
  // "Do you live within 50 miles of our San Francisco hub?": Yes only when your city is the place named, else No.
  // Offered for your OK (a suburb can be within the miles), after relocate, which owns "if you don't live within…".
  // Where you live and how far you'd travel are about one city, never willingness to work on site (a Yes for
  // Austin filled Billerica). Both are answered job by job. "Near" without the miles is never a No from the profile.
  {slot: 'commute', re: /\bcommut(e|es|ing|able)\b/, sensitive: true, perJob: true, kb: () => null},
  {slot: 'near_office', re: /\b(live|reside|located|based)\b.{0,20}\bwithin \d+ ?(miles|mi|km|kilometers)\b|\b(live|living|reside|residing|located|based) (\w+ )?(near|nearby|close to)\b|\blocal to\b/, confirm: true, perJob: true,
    kb: (p, _job, label = '') => !p.location?.city ? null : norm(label).includes(norm(p.location.city)) ? 'Yes' : /within \d/i.test(label) ? 'No' : null},
  // "Do you currently reside in Houston, TX?", "Are you located in the US?": a fact, from your address. Only a
  // plain question about one place Studio can place for sure; a choice of cities, a condition or a nearby town still asks.
  {slot: 'lives_in', re: /^(are|do) you (currently )?(located|based|reside|residing|live|living) (with)?in (?!.*\b(and|if|willing|open|able|near|outside|office|countr(y|ies)|states? (where|that))\b)(?!.*\bor\b(?! canada$))/, perJob: true,
    kb: (p, _job, label = '') => livesIn(p.location, label)},
  {slot: 'onsite', re: /on ?site|in (the )?office|in person|days (a|per) week|\b(willing|able|comfortable|open) to work(ing)? (from|in) (the|our|one of our|an) office/, sensitive: true, kb: () => null},
  // After onsite: "Can you work onsite in a hybrid model?" is a yes/no about the office, not your preference.
  {slot: 'remote_pref', re: /remote|hybrid|work (arrangement|model|setting)/, sensitive: true, kb: p => p.preferences.remotePreference},
  {slot: 'age_18', re: /18 years|at least 18|over 18|\b18 (or|and) (over|older|above)\b|\bare you (\w+ )?18\b|\b(turned|age of|reached) 18\b/, sensitive: true, kb: () => 'Yes'},
  // "…in the past in a Full-time, Part-time, contractor or Intern capacity?" (Snowflake) and "a previous employee of"
  // (Crest) stopped Fill until you answered; your work history answers them.
  {slot: 'previously_employed', re: /previously (been )?(employed|worked)|worked (for|at) .{0,40}(before|in the past)|(former|previous) employee|ever been employed|ever worked (for|at)|worked here before/, perJob: true, kb: workedHere},
  {slot: 'currently_employed', re: /(are you )?currently employed|employment status/, kb: p => p.experience.currentlyEmployed},
  {slot: 'years_experience', re: /years of (professional |relevant |work |industry )?experience|how many years/, confirm: true, kb: p => p.experience.yearsProfessional},
  // "Do you know anyone who works here?": per company, never remembered for other forms; "No" is offered for your OK.
  {slot: 'referral', re: /know (anyone|someone|any (current )?employees?)|referred by|employee referral|were you referred/, confirm: true, perJob: true,
    kb: (_p, _j, label) => /\bN\/A\b/i.test(label || '') ? 'N/A' : 'No'}, // "please list their name … If not applicable, list N/A
  // "Are you currently an Acme employee?" (13 of 89 forms read): No while your profile says you are not employed.
  // After referral, so "Do you know any current employees?" stays a referral question.
  {slot: 'current_employee_here', re: /\bcurrent(ly)? (an? )?([a-z0-9&.]+ ){0,4}employee\b|\bcurrent employee\b/, perJob: true,
    kb: (p, job, label = '') => p.experience.currentlyEmployed === 'No' && !linkedTo(p, `${job.company || ''} ${label}`) ? 'No' : null},
  // Asked once, then reused on every form by meaning (Needs you shows them until you answer).
  {slot: 'noncompete', re: /non ?compet|non ?solicit|(nondisclosure|confidentiality) agreement/, kb: p => p.experience.noncompete ?? null},
  {slot: 'future_opportunities', re: /future (opportunit|roles|positions|openings)|talent (community|pool|network)/, kb: p => p.preferences.futureOpportunities ?? null},
  {slot: 'english', re: /proficien\w* in (spoken and written )?english|english proficiency|(speak|fluent in) english/, kb: p => p.languages?.english ?? null},
  // Ranked choices ("What is your first location preference?", "Second engineering preference"): your answer to each
  // rank is reused wherever that list offers it; a list without it asks you.
  {slot: 'location_pref_2', re: /\b(second|2nd)\b.{0,25}\b(location|office)\b/, kb: p => p.preferences?.locationPreference ?? null},
  {slot: 'location_pref_3', re: /\b(third|3rd)\b.{0,25}\b(location|office)\b/, kb: p => p.preferences?.locationPreference ?? null},
  // Open to relocating anywhere in the US (your KB): an "open to any office" option, else the listed US offices in order.
  {slot: 'location_pref_1', re: /\b(first|1st|top)\b.{0,25}\b(location|office)\b.{0,15}\bpreference|^(office |work )?location preference/, kb: p => p.preferences?.locationPreference ?? null},
  {slot: 'team_pref_2', re: /\b(second|2nd)\b.{0,20}\b(engineering|team|area)\b.{0,10}\bpreference/, kb: () => null},
  {slot: 'team_pref_3', re: /\b(third|3rd)\b.{0,20}\b(engineering|team|area)\b.{0,10}\bpreference/, kb: () => null},
  {slot: 'team_pref_1', re: /\b(top|first|1st)\b.{0,30}\b(engineer\w*|team)\b.{0,30}\b(types?|preference|areas?)\b/, kb: () => null},
  {slot: 'how_heard', re: /how did you (first )?(hear|find|learn|come across|connect with us)|^(please )?(tell us|let us know|share|indicate) how you (first )?(heard|found out|learned) (about|of)\b|where did you (first )?(hear|find|learn)|source of (your )?application/, kb: p => p.preferences.howHeard ?? null}, // default LinkedIn; an option list without it asks you
  // "Internship Term", "Which season are you applying for?": asked once, then the same answer on every form.
  {slot: 'internship_term', re: /internship (term|season|period|session|dates?)|(which|what) (term|season|semester|session) (are you|would you|do you)/, kb: () => null},
  // \bgraduat: "undergraduate" is not a graduation-date question (Bertram: "Where did you complete your undergraduate degree?").
  {slot: 'grad_date', re: /\bgraduat|completion date|expected (to )?complete/, kb: p => { const e = p.education.latest; return e.graduationMonth ? `${e.graduationMonth} ${e.graduationYear}` : e.end || e.graduationYear || null; }},
  {slot: 'gpa', re: /\bgpa\b|grade point/, kb: p => p.education.latest.gpa},
  // "Current Professional Experience": a graduate whose every role is an internship or co-op (facts.json roles).
  {slot: 'career_stage', wordsOnly: true, re: /^(current )?(professional )?experience( level)?$|^career (stage|level)$|^(current )?level of (professional )?experience$/, kb: () => careerStage()},
  // "Didn't see your school listed? Tell us here" is only for schools missing from the list: never answered from the KB.
  // one employer's names its own "School Not Listed" choice in the question: it still asks which school.
  {slot: 'school', re: /^(which|what) (school|university|college|institution) (are|did|do) you (currently |last |most recently )?attend/, wordsOnly: true, kb: p => p.education.latest.school},
  {slot: 'school_not_listed', re: /(did not|didn t|don t) see your (school|university)|not (been )?listed|isn t listed/, kb: () => null},
  {slot: 'school', re: /school|university|college|institution|^where (did|do|will) you (complete|completed|earn|get|receive|obtain|study|attend|go)/, kb: p => p.education.latest.school},
  {slot: 'major', re: /discipline|major|field of study|area of study/, kb: p => p.education.latest.major},
  // As text, the level: Greenhouse's degree box searches as you type and lists "Master's Degree". Into a list read
  // ahead, your degree's own name first, then its other names (resolve, degreeNames).
  {slot: 'degree', re: /degree|highest (level of )?education/, kb: p => { const l = p.education.latest.degreeLevel; return !l ? p.education.latest.degree || null : l === 'High School' ? 'High School Diploma' : `${l} Degree`; }},
  // "current or previous" / "most recent" employer is in the KB (Copperfern); "current employer" alone isn't (you're not employed there now).
  // A why question about it ("Why are you leaving your previous company?", OKX) is written, not the name.
  {slot: 'last_employer', re: /^(?!.*\b(why|reasons?)\b).*((previous|most recent|last) (company|employer)|current or previous employer|where (have|did) you (most recently|last) work)/, kb: p => p.experience.lastEmployer},
  {slot: 'last_title', re: /^(?!.*\b(why|reasons?)\b).*((previous|most recent|last) (job )?title|current or previous (job )?title)/, kb: p => p.experience.lastTitle},
  {slot: 'current_company', re: /current (company|employer)/, kb: () => null},
  {slot: 'current_title', re: /current (job )?title/, kb: () => null},
  {slot: 'country', re: /^country|country (where|in which) you (currently )?(reside|live)|country of residence/, kb: p => p.location.country},
  // "Please select your current state of residence" is your state, not your location: read as a location its
  // answer "MA" went into Ashby's Location box, which picked "Malaysia".
  {slot: 'state', re: /^state\b|province|^(what is )?(your )?current location state$|state (that |where |in which )?you (permanently |currently )?(reside|live)|\bstate of (residence|reside)/, kb: p => p.location.state},
  // A street address isn't in your profile: Address Line 1 is asked, never "Boston, MA"; line 2, postal code and county too.
  {slot: 'address_line_2', re: /address line 2|^address 2\b|apartment|suite|^unit\b|^apt\b/, kb: p => p.location.street2 || null},
  {slot: 'address_line', re: /^(street )?address( line)? ?1?\b(?!.{0,12}(email|e mail))|^street|address line 1/, kb: p => p.location.street ?? null},
  {slot: 'postal_code', re: /postal|zip/, kb: p => p.location.postalCode ?? null},
  {slot: 'county', re: /^county\b/, kb: () => null},
  {slot: 'city', re: /^(current )?(city|town)\b(?!.{0,12}\b(and|or) state)(?! state)/, kb: p => p.location.city},
  // Where you would work from is a choice of offices, not your address: its own meaning, so an answer like "Open to
  // Either" is never reused for a Location question.
  {slot: 'work_location', re: /where (do|will) you (intend|plan) to work|where will you (be )?work(ing)? from/, kb: p => p.location.display},
  {slot: 'location', wordsOnly: true, re: /^what city are you (currently )?based in$/, kb: p => p.location.display},
  {slot: 'location', re: /^(current )?(location|city)|where are you (currently )?(located|based)|^address|city and state|(city|state).{0,20}(reside|live)/, kb: p => p.location.display},
];
// ---- Work authorization and sponsorship. A question can be about today, later, either, or not say; it can be
// put in reverse ("without sponsorship"); it can ask two things at once; and it can be about another country. Each of
// those is a different question, so an answer is never carried between them, and never flipped.
const US_NAMED = /\bU\.?\s?S\.?(\s?A\.?)?(?![A-Za-z])|\bin (the )?u\.?s\.?(?![a-z])/; // "US" as written: "us" is also a word
// 'us' when the US is named, or nothing is and the job isn't abroad; 'job' for "that country" or "the location you
// are applying for", which is never taken to be the US.
export function legalCountry(label: string, location = ''): 'us' | 'other' | 'job' {
  // Naming the US makes it about the US: a visa example ("TN for Canada") or an employer's name isn't another country.
  if (US_NAMED.test(label) || /united states/i.test(label)) return 'us';
  if (namesOtherCountry(label)) return 'other';
  if (/\bcountr(y|ies)\b|\b(the|this|that|which|your|job s|role s|position s) (\w+ )?(location|region|jurisdiction)s?\b/.test(norm(label))) return usOnly(location) ? 'us' : 'job';
  return namesOtherCountry(location) && !usOffice(location) ? 'job' : 'us';
}
function whenOf(t: string): When {
  const now = /\b(now|current|currently|presently|today|at this time|at present)\b/.test(t), later = /\b(future|any point|eventually|later)\b/.test(t);
  return now && later || /now or|currently or|now and|either now|(need|require) or will you (need|require)/.test(t) ? 'any' : later ? 'future' : now ? 'now' : 'unsaid';
}
// What your profile says an understood question's answer is: "unclear" when it can mean two things that differ for
// you, null when the profile doesn't say. It is only compared with an answer, never used as one.
function legalAnswer(q: Legal, p: any): 'Yes' | 'No' | 'unclear' | null {
  const yn = (v: unknown) => v === 'Yes' || v === 'No' ? v : null, flip = (v: 'Yes' | 'No' | null) => v && (v === 'Yes' ? 'No' : 'Yes');
  const today = yn(p.workAuthorization?.authorizedNow), need = yn(p.workAuthorization?.sponsorshipNowOrFuture);
  if (q.kind === 'auth') return today;
  if (q.kind === 'notAuth') return flip(today);
  if (q.kind === 'free' || q.kind === 'freeLater') return today === 'No' ? 'No' : need === 'Yes' ? (q.kind === 'freeLater' ? 'No' : 'unclear') : today && need ? 'Yes' : null;
  // "Do you not require…?" answered "No" can mean "no, I don't" or "no, that's wrong".
  if (q.kind === 'notNeed') return need === 'Yes' ? 'unclear' : flip(need);
  return need === 'Yes' && q.when === 'now' ? null : need; // needing it now or later doesn't say about today
}
// What an answer in words says about needing sponsorship ("No, I do not require sponsorship", "U.S. citizen").
function saysNeed(answer: string): 'Yes' | 'No' | 'mixed' | null {
  const t = norm(answer.replace(/^\s*(yes|no)\s*[,.:;–—-]+\s*/i, '')), neg = /\b(not|no|never|without|don t|won t|doesn t)\b/.test(t);
  if (/sponsor|\b(need|require)\w*\b.*\bvisa\b/.test(t)) return neg && /\b(but|however|although|unless|until)\b/.test(t) ? 'mixed' : neg ? 'No' : 'Yes';
  return !neg && /\b(u ?s|united states|american) (citizen|national|person)\b|\b(permanent resident|green card|unrestricted|any employer)\b/.test(t) || /\bwithout restriction/.test(t) ? 'No' : null;
}
const UNCLEAR = 'This wording can be read two ways (authorized today, or sponsorship later). Check what it asks.';
const DISAGREES = "This doesn't match the work authorization answers in your profile. Check it.";
// A wording that isn't understood is never "no conflict": only your own OK for that question and answer clears it. So
// does an answer that can't be read as yes or no ("N", "0", "I won't require it").
function legalConflict(label: string, answer: string, p: any, job: {company?: string; location?: string} = {}): string | null {
  const q = legalForm(label, job.company); if (!q) return UNCLEAR;
  const abroad = !!job.location && namesOtherCountry(job.location) && !usOffice(job.location);
  const v = norm(answer), said = saysNeed(answer), need = p.workAuthorization?.sponsorshipNowOrFuture;
  const lead = /^(yes|true)\b/.test(v) ? 'Yes' : /^(no|false)\b|^(n a|none|not applicable)$/.test(v) ? 'No' : /\b(not|never)\b/.test(v) ? 'No' : null;
  if (!lead && !said) return UNCLEAR;
  if (q.place === 'abroad' || (q.place === 'none' || q.place === 'job') && abroad) return null; // your profile speaks only for the US
  if (q.place === 'job' && !usOffice(job.location || '') && !usOnly(job.location)) return UNCLEAR;
  if (said && (need === 'Yes' || need === 'No')) {
    if (said === 'mixed') return UNCLEAR;
    const when = q.when === 'unsaid' ? whenOf(v) : q.when;
    if (said === 'Yes' ? need === 'No' : need === 'Yes' && (when !== 'now' || q.kind === 'auth')) return DISAGREES;
    // "No, I will require sponsorship" to "Will you require it?" contradicts itself.
    if (q.kind === 'need' && /^(yes|no)\b/.test(v) && lead !== said) return UNCLEAR;
    if (q.kind !== 'auth' && q.kind !== 'notAuth') return null;
  }
  if (!lead) return UNCLEAR;
  const want = legalAnswer(q, p);
  return want === 'unclear' ? UNCLEAR : want && want !== lead ? DISAGREES : null;
}

// What a question means when its COMPLETE wording is a reviewed plain one for its slot (wordings.ts), else null. A
// saved answer, a profile value and a standing approval reach another wording only through this. A standing approval
// (forever) keeps sponsorship's "now" and no time given apart.
const FAMILY: Record<string, string[]> = {start_date: ['start:date', 'start:notice'], salary: ['pay'], ...Object.fromEntries(['hispanic', 'race', 'gender', 'pronouns', 'veteran', 'disability'].map(s => [s, [`slot:${s}`]]))};
const PLAIN_ONLY = new Set(['sponsorship', 'work_auth_now', 'age_18', 'onsite', 'relocate', 'remote_pref', 'start_within', ...Object.keys(FAMILY)]);
const ONSITE_ASK = /^\s*(are you (able|willing|comfortable|available)|can you|could you|would you be (able|willing|comfortable)|will you be (able|willing))\b.{0,60}\b(office|on ?site|in person|days (a|per) week)\b/i;
// The rest of that decision (any yes/no wording of office days or relocation is the one answer), built from
// 144 real questions that still asked. Only the sentence that asks is read, without its "if you're not already here":
// it must ask whether you can or will, never where you live, what you'd need, or anything beside the office or the move.
// Your answer is about the US, so a place abroad asks.
const askedPart = (text: string) => { const said = text.match(/[^.?!]*\?/g) || [text];
  return said.map(s => norm(s.replace(/^\s*if\b[^,?]*,/i, ' ').replace(/\bif (you|not)\b[^,?]*/gi, ' ')).trim()).filter(Boolean).join(' '); };
const CAN = /\b(are|will|would) you (also )?(currently )?(be )?(both )?(able|willing|comfortable|available|open|ok|okay|ready|prepared|committed)\b|\b(can|could) you\b|\b(does|will|would) (this|that|the)\b.{0,40}\bwork (for|with) you\b|\bis (this|that) (ok|okay|fine|alright)\b|\bconfirm (that )?you( are| re) (able|willing)\b/;
const MOVE = /\b(willing|able|open|ready|prepared|committed) to (quickly )?(relocate|relocating|relocation)\b|\b(will|would|can|could) you (be (willing|able|open) to )?(quickly )?relocate\b|\bcan quickly relocate\b/;
const NOT_ABOUT = /\b(interview|attend|transport\w*|travel\w*|commut\w*|customers?|clients?|authoriz\w*|sponsor\w*|visa|citizen\w*|clearance|degree|experience|unless|only if|(answer|select|click|choose|say) no|own (expense|cost)|expenses?|stipend)\b|\brelocation (assistance|support|package)\b.{0,25}\bnot\b/; // who pays is another question
const ABROAD_CITY = new RegExp('\\b(london|dublin|toronto|vancouver|montreal|waterloo|kitchener|'
  + 'bengaluru|bangalore|hyderabad|mumbai|pune|delhi|chennai|gurgaon|gurugram|noida|singapore|tokyo|sydney|melbourne|berlin|munich|paris|amsterdam|zurich|madrid|barcelona|lisbon|warsaw|krakow|stockholm|copenhagen|oslo|helsinki|milan|vienna|prague|tel aviv|dubai|abu dhabi|doha|riyadh|hong kong|shanghai|beijing|seoul|sao paulo|mexico city|buenos aires|bogota)\\b');
const saysYesNo = (slot: string, text: string, location: string) => {
  const all = norm(text), ask = askedPart(text), where = `${all} ${norm(location)}`;
  if (/[^\x00-\x7f‘’“”–—\u00a0…]/.test(text) || NOT_ABOUT.test(all) || flipped(ask) || ABROAD_CITY.test(where) || namesOtherCountry(`${text} ${location}`)) return false;
  if (/\b(what|which|where|when|how|why|refuse|opposed|object|need|require|prefer|want\w*|excited)\b|\brelocation (assistance|package|stipend|support)\b/.test(ask)) return false;
  if (slot === 'relocate' && MOVE.test(ask)) return true;
  return CAN.test(ask) && !/\brelocat|\b(located|based|live|living|reside|residing|local)\b/.test(ask);
};
export const meaning = (slot: string | null | undefined, text: string, forever = false, company = '', location = '') => {
  if (!slot || !PLAIN_ONLY.has(slot)) return null;
  // Office days are one answer for every wording. A list of known wordings kept missing new ones
  // ("work from our SF office five days per week"), so a question asking whether you're able or willing to work
  // in the office counts, unless it flips the question. "Relocation assistance", "a relocation package" and "relocated in
  // the past year" are other questions (saysYesNo).
  // The 18+ slot only ever asks one thing ("I confirm that I am 18+ years of age"), so any wording of it counts,
  // unless it flips it (under 18, a minor, not).
  const m = plainWording(text, company, forever, location) ?? (slot === 'onsite' && ONSITE_ASK.test(text) && !flipped(text) && !/\b(refuse|opposed|object)\b/i.test(text) ? slot
    : (slot === 'onsite' || slot === 'relocate') && saysYesNo(slot, text, location) ? slot
    : slot === 'age_18' && !flipped(text) && !/\b(under|minor|younger|less than)\b/i.test(text) ? slot
    // Gender, race and Hispanic questions the slot already places are the one answer you approved for them, in
    // any wording ("Please select the gender you most identify with"); your answer is still picked from the
    // form's own options, and a form without a matching one asks. Never transgender, orientation or pronouns, and not
    // veteran: "Are you a veteran?" isn't "protected veteran status".
    : ['gender', 'race', 'hispanic'].includes(slot) && !flipped(text) && !/\b(transgender|orientation|pronouns?)\b/i.test(text) ? `slot:${slot}` : null);
  return m && (slot === 'sponsorship' ? m.startsWith('sponsorship:') : (FAMILY[slot] || [slot]).includes(m)) ? m : null;
};
// Answers that depend on the job: reused across wordings, but shown for your OK. Since the owner's decision
// (docs/archive/STEADY-APPLYING.md, decision 5), office days, start date and relocation are one answer for every wording, so
// one OK in Needs you covers them all; only the remote/hybrid preference is still asked per wording.
// Pay left this list (owner's decision): one approved amount for every plain wording of it ("desired salary",
// "base salary expectations", "total compensation expectations"). Another currency, hourly or a flipped wording still asks.
const PREFERENCES = new Set(['remote_pref', 'start_within']);
// Your US time zone from your state, and the answer to a time-zone question: Yes/No when it names zones, else the zone.
const ZONES: Record<string, string[]> = {Eastern: ['CT','DE','DC','FL','GA','IN','KY','ME','MD','MA','MI','NH','NJ','NY','NC','OH','PA','RI','SC','VT','VA','WV'], Central: ['AL','AR','IL','IA','KS','LA','MN','MS','MO','NE','ND','OK','SD','TN','TX','WI'], Mountain: ['AZ','CO','ID','MT','NM','UT','WY'], Pacific: ['CA','NV','OR','WA']};
const ZONE_WORDS: Record<string, RegExp> = {Eastern: /\b(est|edt|eastern)\b/i, Central: /\b(cst|cdt|central)\b/i, Mountain: /\b(mst|mdt|mountain)\b/i, Pacific: /\b(pst|pdt|pacific)\b/i};
const STATE_CODE: Record<string, string> = {massachusetts: 'MA', 'new york': 'NY', california: 'CA', texas: 'TX', illinois: 'IL', washington: 'WA'};
// Cities asked about without their state. Only places far from each other's state lines matter: a different state is a No.
const CITY_STATE: Record<string, string> = {'san francisco': 'CA', sf: 'CA', 'bay area': 'CA', 'san diego': 'CA', 'los angeles': 'CA', 'new york': 'NY', nyc: 'NY',
  seattle: 'WA', austin: 'TX', houston: 'TX', dallas: 'TX', chicago: 'IL', denver: 'CO', atlanta: 'GA'};
export function livesIn(home: {city?: string; state?: string; stateCode?: string; country?: string} | undefined, label: string) {
  const place = /\b(?:with)?in (?:the )?(?:greater |continental |contiguous )?(.+?)\s*[?.*]*\s*$/i.exec(label)?.[1]; if (!place || !home) return null;
  const t = norm(place), mine = home.stateCode || STATE_CODE[norm(home.state || '')];
  if (/^(u ?s ?a?|united states( of america)?)( or canada)?$/.test(t)) return /^(u ?s ?a?|united states)/.test(norm(home.country || '')) ? 'Yes' : null;
  if (!mine) return null;
  const code = /,\s*([A-Z]{2})\b/.exec(place)?.[1], city = Object.keys(CITY_STATE).find(c => ` ${t} `.includes(` ${c} `));
  const there = code && Object.values(STATE_CODE).includes(code) ? code : STATE_CODE[t.replace(/ area$/, '')] || (city && CITY_STATE[city]);
  if (!there) return null;
  if (there !== mine) return 'No';
  return STATE_CODE[t] || norm(home.city || '') === t.replace(/ [a-z]{2}$/, '') ? 'Yes' : null; // the same state, another town: yours to say
}
export function timeZoneAnswer(state: string | undefined, label: string) {
  const code = state && state.length === 2 ? state.toUpperCase() : STATE_CODE[norm(state || '')];
  const zone = Object.entries(ZONES).find(([, list]) => !!code && list.includes(code))?.[0]; if (!zone) return null;
  const named = Object.keys(ZONE_WORDS).filter(z => ZONE_WORDS[z].test(label));
  return named.length ? (named.includes(zone) ? 'Yes' : 'No') : zone;
}
// A notice that you may leave something out is not a question about you (Snowflake's "you may redact … dates of
// school attendance or graduation" was read as your graduation date, then your school).
const NOTICE = /\b(you may|you can|feel free to) (redact|remove|omit|exclude)\b|\bwill not be penali[sz]ed\b/i;
// A citizen, permanent resident or other U.S. Person doesn't need sponsorship, so both can't be true. Only compared:
// nothing about your status is ever filled from the profile.
function statusConflict(label: string, answer: string, p: any): string | null {
  if (p.workAuthorization?.sponsorshipNowOrFuture !== 'Yes' || namesOtherCountry(label)) return null;
  if (saysNeed(answer) === 'No') return DISAGREES;
  const t = norm(label), lead = /^(yes|no)\b/.exec(norm(answer))?.[1], not = /\b(not|never|aren t|isn t|don t)\b/.test(t), foreign = /\bforeign national|\bnon u ?s\b/.test(t);
  if (!lead || !foreign && !/\b(u ?s|united states|american) (citizen|national|person)|permanent residen(t|cy)|green ?card|\b(asylee|refugee|protected individual)/.test(t)) return null;
  if (/authori[sz]|eligib/.test(t)) return UNCLEAR; // a status or being authorized: one answer to two questions
  return (lead === 'yes') !== (foreign !== not) ? DISAGREES : null;
}
// ---- The kind of answer a question wants. Matching the topic isn't enough: "Do you use GitHub?" wants a yes or
// no, not your link, and a yes/no about the pay band isn't your salary.
const pieces = (label: string) => label.split(/(?<=[.?!:;])\s+|\n+/).map(norm).filter(Boolean);
const YES_NO = /^((and|so|if so|if yes|also|please confirm) )?(are|is|am|do|does|did|have|has|had|can|could|will|would|were|was|may) (you|your|this|that|these|the|there|it|we|i|a|an|any)\b/;
const WHICH = /^((and|so|if so|if yes|please) )?(what|when|where|which|who|how|why)\b/;
const HANDS_OVER = /\b(provide|share|list|enter|paste|include|specify|attach|upload|give|link|url|if so|if yes)\b/; // "Can you share your link?" wants the link
const DESCRIBES = /\b(why|describe|explain|walk us|tell us about|example of|let (us|the company|the employer) know about your interest)\b/;
const wantsYesNo = (label: string) => { const ps = pieces(label); return ps.some(x => YES_NO.test(x)) && !ps.some(x => WHICH.test(x)) && !HANDS_OVER.test(norm(label)); };
// Facts a question can mention without asking for them; the links and contact details also when it's about experience.
const CONTACT = new Set(['email', 'phone', 'linkedin', 'github', 'website']), MENTIONED = new Set([...CONTACT, 'school', 'major', 'degree', 'gpa', 'grad_date']);
const onlyMentions = (slot: string, label: string) => MENTIONED.has(slot) && !HANDS_OVER.test(norm(label))
  && (wantsYesNo(label) || DESCRIBES.test(norm(label)) || CONTACT.has(slot) && /\b(experience|experienced|familiar\w*|proficien\w*|knowledge|expertise|skills?|marketing)\b/.test(norm(label)));
// Pay is asked per year in US dollars unless it says otherwise; your expectation is never your current or past pay.
const OTHER_PAY = /[€£₹¥]|\b(EUR|GBP|INR|CAD|AUD|NZD|SGD|CHF|JPY|LPA|CTC|ZAR|MXN|BRL|PLN|SEK|NOK|DKK|HKD|AED|ILS|KRW|CNY|PHP|PKR|IDR|MYR|THB|VND|NGN|KES|EGP|TRY|CZK|HUF|RON|ARS|CLP|COP)\b|\b[CA]\$/;
const payDiffers = (label: string) => OTHER_PAY.test(label)
  || /\b(euros?|pounds? sterling|rupees?|lakhs?|hourly|per hour|an hour|monthly|per month|weekly|per week|daily|per day)\b|\b(current|previous|last|present|past|prior|recent)\b.{0,20}\b(salary|compensation|pay)\b|\bsalary history\b/.test(norm(label));
const BY_VALUE = new Set([...CONTACT, 'start_date', 'grad_date', 'salary', 'years_experience', 'school', 'degree', 'major', 'gpa', 'location', 'city', 'state', 'country']);
// Why this value is the wrong kind of answer for this question, or null. The same check for every source. `exact`: it
// was given to this very question, so your own words are kept, and only what can't be an answer to it is refused.
export function wrongKind(f: {label: string; id?: string; type?: string; options?: string[]}, value: string, o: {slot?: string | null; exact?: boolean} = {}): string | null {
  const v = value.trim(), asked = pieces(f.label), slot = o.slot === undefined ? slotOf(f.label, f.id)?.slot : o.slot;
  if (slot === 'employee_id' && /disabilit|self.identif/i.test(v)) return 'This asks for an employee ID, not a disability answer.';
  if (!v || f.options?.length && v.split(/\s*;\s*/).every(x => f.options!.includes(x)) || f.options?.includes(v)) return null; // one of the form's own options
  const bareYesNo = /^(yes|no)\.?$/i.test(v), yesNo = wantsYesNo(f.label), anyYesNo = asked.some(x => YES_NO.test(x)), email = /^\S+@\S+\.\S+$/.test(v);
  const contact = email || /^(https?:\/\/|www\.)\S+$/i.test(v) || /^\+?[\d\s().-]+$/.test(v) && v.replace(/\D/g, '').length >= 10;
  const amount = /^[$€£₹]?\s*[\d,]+(\.\d+)?\s*k?$/i.test(v);
  // An amount never answers a yes/no about pay, even saved for that very wording ("Can you confirm you've reviewed the
  // compensation band…?" had 90000 approved).
  if (yesNo && (contact || slot === 'salary' && amount || !o.exact && (amount || !/^(yes|no|n\/?a)\b/i.test(v)) && !['preferred_name', 'timezone'].includes(slot || ''))) return 'This asks for a yes or no.';
  if (bareYesNo && !anyYesNo && (/^(date|number|email|url|tel)$/.test(f.type || '') || asked.some(x => /^(please )?(when|where|how (many|much|long|soon))\b/.test(x))
    || CONTACT.has(slot || '') || slot === 'salary' || slot === 'start_date' || !o.exact && (asked.some(x => WHICH.test(x)) || BY_VALUE.has(slot || '')))) return 'This asks for more than a yes or no.';
  if (slot === 'email' && !o.exact && !email) return 'This asks for an email address.';
  if (slot === 'salary' && amount && payDiffers(f.label)) {
    const n = Number(v.replace(/[^\d.]/g, '')) * (/k$/i.test(v) ? 1000 : 1), yearly = Number(String(profile().preferences?.salaryExpectation || '').replace(/[^\d.]/g, ''));
    if (!o.exact || n === yearly || n >= 1000 && /\b(hourly|per hour|an hour)\b/.test(norm(f.label))) return 'This asks for pay in another period or currency, or for what you were paid.';
  }
  return !o.exact && !anyYesNo && DESCRIBES.test(norm(f.label)) && v.split(/\s+/).length < 4 ? 'This asks for a written answer.' : null;
}

// The field id helps where the label is ambiguous (Greenhouse: start-year--0 is the education block's start year).
// A statement you consent to, confirm or agree to names a field without being one (sweep of saved answers: "By
// selecting YES, I consent to receive recruiting SMS messages… at the phone number provided" was read as your phone, and
// its "Yes" went into phone boxes; "I confirm that I will have fully completed my degree…" was read as your degree).
const STATEMENT = /^(by (selecting|checking|clicking|ticking|submitting|providing|entering)|i (hereby )?(consent|confirm|agree|acknowledge|certify|attest|understand|authori[sz]e|accept))\b/i;
const PLAIN_FIELDS = new Set(['first_name', 'last_name', 'full_name', 'preferred_name', 'email', 'phone', 'location', 'city', 'state', 'country', 'address', 'postal',
  'linkedin', 'github', 'website', 'school', 'degree', 'major', 'gpa', 'grad_date']);
// A question whether you need sponsorship that mentions a student visa as an example ("e.g., H-1B visa status, current
// F-1 visa") asks about sponsorship, not your immigration history.
export const slotOf = (label: string, id = '') => { let s = slotFor(label, id);
  if (s?.slot === 'immigration_history' && legalForm(label)?.kind === 'need') s = SLOTS.find(x => x.slot === 'sponsorship') || s;
  return s && STATEMENT.test(label.trim()) && PLAIN_FIELDS.has(s.slot) ? null : s; };
const slotFor = (label: string, id = '') => { if (NOTICE.test(label)) return null;
  const plainId = id.replace(/--\d+$/, '').replace(/[-_]/g, ' '), t = norm(`${label} ${plainId}`), own = norm(label);
  // A sensitive one also reads a joined id ("isUsCitizen"), and never sees an everyday phrase that shares its words.
  const set = (x: string) => x.replace(EVERYDAY, ' ').replace(/ +/g, ' ').trim(), st = set(t), so = set(own), sid = set(norm(`${label} ${plainId.replace(/([a-z])([A-Z])/g, '$1 $2')}`));
  return SLOTS.find(s => (s.sensitive || s.eeo ? s.re.test(s.wordsOnly ? so : st) || !s.wordsOnly && (s.re.test(so) || s.re.test(sid)) : s.re.test(s.wordsOnly ? own : t) || s.re.test(own)) && !onlyMentions(s.slot, label)) || null; };
// The label alone counts too: a field id added to it ("Legal Name" with id question_123) kept a whole-label pattern from
// matching, so Legal Name and Name were left for you.

// A label about someone else's details ("Email of reference", "Emergency contact phone"), by its words or its id (second
// review). Your profile, your saved answers and your approvals never answer it: only your own answer to that exact
// question, with your OK. A story about a manager, a job you'd do, or how you heard isn't one.
const PERSON = /\b(references?(?! (number|no|id|code))|referees?|managers?|supervisors?|recruiters?|boss|emergency|next of kin|spouses?|(your|business) partner|husband|wife|parents?|mother|father|guardians?|relatives?|siblings?|referrers?|referred (you|by)|colleagues?|co ?workers?|friends?|professors?|mentors?|advisors?)\b/;
const DETAIL = /\b(names?|e ?mails?|phones?|mobile|telephone|number|linkedin|github|website|address|relationship|employer|company|title)\b/;
export function aboutOther(label: string, id = ''): boolean {
  const own = norm(label).replace(/\bpackage managers?\b|\bmother tongue\b/g, ' '), idWords = norm(id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' '));
  if (!PERSON.test(own) && !PERSON.test(idWords) || DESCRIBES.test(own)) return false;
  const slot = slotOf(label, id)?.slot;
  if (slot === 'how_heard' || wantsYesNo(label) && ['relatives', 'previously_employed', 'current_employee_here', 'government_employee'].includes(slot || '')) return false;
  if (slot === 'referral') return !wantsYesNo(label) && !/\bN\/A\b/i.test(label) && DETAIL.test(own);
  return !!slot || DETAIL.test(own);
}
// A question whose wording hides what it asks ("Employment eligibility status") is still a sensitive one when its
// options are about sponsorship, a visa, work authorization or citizenship: it waits for your OK like any other.
// The same for a demographic one ("Please choose one": Male, Female).
// A long list of countries (Greenhouse's phone Country, 22 Fills held) is a country picker: Cuba, Iran, North
// Korea and Syria in it are places, not the export-control question that names them, so they don't make it sensitive.
export const sensitiveByOptions = (options?: string[]) => { const all = (options || []).map(o => norm(o).replace(EVERYDAY, ' ').trim()),
    list = all.length > 30 ? all.filter(o => !/^(cuba|iran|north korea|syria)\b/.test(o)) : all, any = (re: RegExp) => list.some(o => re.test(o));
  const re = (slot: string) => SLOTS.find(x => x.slot === slot)!.re;
  const slot = any(/sponsor|\bvisa\b|\bpetition for me\b/) ? 'sponsorship' : any(STATUS) || any(/^h ?1b\b/) ? 'immigration_history' : any(re('clearance')) ? 'clearance'
    : any(/work authori[sz]ation/) || any(re('work_auth_now')) ? 'work_auth_now' : any(/protected veteran/) ? 'veteran' : any(/have a disability/) ? 'disability' : any(PRIVATE) ? 'private'
    : any(re('orientation')) ? 'orientation' : any(/^(he him|she her|they them)\b/) ? 'pronouns'
    : any(/^(male|men|man|mr)$/) && any(/^(female|women|woman|ms|mrs)$/) ? 'gender'
    : any(/hispanic or latin|african american/) || any(/^white$/) && any(/^(black|asian)$/) ? 'race' : null;
  return slot ? SLOTS.find(x => x.slot === slot) || null : null; };
// Its label doesn't say what is asked (it's sensitive by its id or options), so it can't be grouped with another form's.
export const silentLabel = (label: string, slot?: string | null) => asksNothing(label) || slotOf(label)?.slot !== slot;
// The one check for a sensitive question, from its words, its id and its options. Resolve, the model, placing, drafts
// kept from before, approvals and the check before Submit all ask this. (slotOf alone doesn't see the options.)
const sensitiveSlot = (f: {label: string; id?: string; options?: string[]}) => {
  const s = slotOf(f.label.replace(PREVIOUS, ''), f.id), byOptions = sensitiveByOptions(f.options);
  // "Employment eligibility status" names no question; options about sponsorship say what it is.
  if (s?.slot === 'work_auth_now' && byOptions?.slot === 'sponsorship' && !legalForm(f.label)) return byOptions;
  return s?.sensitive || s?.eeo ? s : byOptions; };
export function sensitiveQuestion(f: {label: string; id?: string; options?: string[]}): {slot: string; sensitive: boolean; eeo: boolean} | null {
  const s = sensitiveSlot(f); return s && {slot: s.slot, sensitive: true, eeo: !!s.eeo};
}

// Every name a degree goes by on a form's list, the exact one first: "Master of Science", with its abbreviation
// ("Master of Science (M.S.)", "MS", "M.Sc."), then the plain level ("Master's Degree", "Masters"). Employers' Workday
// lists differ ("Master of Science", "Master of Science (M.S)", "Master's Degree" on three of them).
const LEVEL_NAMES: Record<string, string[]> = {master: ["Master's Degree", 'Masters Degree', 'Master Degree', 'Masters', "Master's"],
  bachelor: ["Bachelor's Degree", 'Bachelors Degree', 'Bachelor Degree', 'Bachelors', "Bachelor's"]};
const SHORT: Record<string, string[]> = {science: ['S', 'Sc'], technology: ['Tech'], engineering: ['E', 'Eng'], arts: ['A']};
export function degreeNames(degree: string, level = '') {
  const d = String(degree || '').trim(), lvl = /master/i.test(`${d} ${level}`) ? 'master' : /bachelor/i.test(`${d} ${level}`) ? 'bachelor' : null;
  const m = /^(master|bachelor)\s+of\s+(\w+)$/i.exec(d), first = m?.[1][0].toUpperCase();
  const shorts = m ? (SHORT[m[2].toLowerCase()] || []).flatMap(x => [`${first}${x}`, `${first}.${x}.`]) : [];
  return [...new Set([d, ...shorts.map(x => `${d} (${x})`), ...shorts, ...(lvl ? LEVEL_NAMES[lvl] : [])].filter(Boolean))];
}

// An office in the US: the country named, or a US state (its two-letter code or its name) after a comma, and no
// other country named. "London, UK" and "Toronto, ON" are not ("UK" and "ON" are not US states); "Remote" only with
// US evidence. A list with none of these asks you (the report's reproduction).
const US_STATES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR'.split(' ');
const STATE_NAMES = /\b(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|district of columbia)\b/i;
const ABROAD = /\b(united kingdom|uk|england|scotland|ireland|canada|india|germany|france|netherlands|spain|portugal|poland|israel|singapore|japan|china|australia|mexico|brazil|emea|apac|europe|latam)\b/i;
export function usOffice(o: string) {
  if (ABROAD.test(o)) return false;
  if (/\b(united states|usa|u\.s\.a?\.?)\b|\bUS\b/.test(o)) return true;
  const code = /,\s*([A-Z]{2})\b/.exec(o)?.[1];
  return (!!code && US_STATES.includes(code)) || /,\s*/.test(o) && STATE_NAMES.test(o.split(',').slice(1).join(','));
}

// Sensitive questions never match on part of a word. Demographic, immigration and clearance ones take only the same
// answer: never a broader or narrower one ("Asian" is not "Asian Indian"), and never the one option left over.
const SENSITIVE = new Set(SLOTS.filter(s => s.sensitive || s.eeo).map(s => s.slot)), EEO = new Set(SLOTS.filter(s => s.eeo).map(s => s.slot));
const LEGAL = new Set(['sponsorship', 'work_auth_now', 'immigration_history']);
const EXACT = new Set([...EEO, 'immigration_history', 'clearance']);
const declines = (n: string) => /decline|prefer not|(don t|do not) (wish|want)|not to (say|disclose|answer|self)|choose not/.test(n);
const ABOUT: Record<string, RegExp> = {hispanic: /hispanic|latin/, veteran: /veteran/, disability: /disabilit/};
// "I am not a protected veteran" says no; "I am a veteran, but not a protected veteran" doesn't.
const saysNo = (n: string) => /\b(no|not|none|non|never|don t)\b/.test(n) && !/(?<!not )\b(am|identify as) (an? )?(?!not)(\w+ )?veteran\b/.test(n);
const plainAnswer = (text: string, slot: string) => {
  let t = norm(text);
  if (slot === 'race') t = t.replace(/ a person having origins? .*$/, '').replace(/ (not|non) hispanic( or| and)?( latin\w*)*( o)?$/, '');
  if (slot === 'pronouns') t = t.replace(/^(?:(he him) his|(she her) hers|(they them) theirs)$/, '$1$2$3');
  return t.replace(/^(i am|i m|i identify as)( an?)? /, '');
};
function pickExact(v: string, options: string[], slot: string): string | null {
  const all = options.map(o => ({o, n: norm(o)})), same = all.find(x => x.n === v); if (same) return same.o;
  if (EEO.has(slot) && declines(v)) return all.find(x => declines(x.n))?.o || null;
  const opts = all.filter(x => !EEO.has(slot) || !declines(x.n)), only = (xs: typeof opts) => xs.length === 1 ? xs[0].o : null;
  if (/^(yes|no)$/.test(v)) {
    const said = opts.filter(x => x.n.startsWith(`${v} `)); if (said.length) return only(said);
    return ABOUT[slot] ? only(opts.filter(x => ABOUT[slot].test(x.n) && !/\bbut\b/.test(x.n) && saysNo(x.n) === (v === 'no'))) : null;
  }
  // "Not a veteran" / "No disability" in your words: the one option about it, or its Yes or No, that says the same.
  if ((slot === 'veteran' || slot === 'disability') && !/\bbut\b/.test(v)) {
    const o = only(opts.filter(x => (ABOUT[slot].test(x.n) || /^(yes|no)\b/.test(x.n)) && !/\bbut\b/.test(x.n) && saysNo(x.n) === saysNo(v))); if (o) return o;
  }
  return only(opts.filter(x => plainAnswer(x.o, slot) === plainAnswer(v, slot)));
}
// The same answer with detail after it ("San Francisco, CA, United States"), not with something else added ("or hybrid").
const withDetail = (short: string, long: string) => long.startsWith(`${short} `) && !/^(or|and|to|but|with|not|except)\b/.test(long.slice(short.length + 1));
// Pick the option that says the same thing as the value; null when none clearly does.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
export function pickOption(value: string, options: string[], slot?: string | null): string | null {
  const v = norm(value); let opts = options.map(o => ({o, n: norm(o)}));
  if (!v) return null;
  if (EXACT.has(slot || '')) return pickExact(v, options, slot!);
  const hit = (f: (n: string) => boolean) => opts.find(x => f(x.n))?.o || null;
  // A graduation date into a list (6 forms read): "Already graduated" / "not currently enrolled" once it has
  // passed, else the option that is its year; a list of future terms without either asks you.
  if (slot === 'grad_date') {
    const year = Number((/\b(\d{4})\b/.exec(v) || [])[1]), month = MONTHS.findIndex(m => v.includes(m));
    const passed = year > 0 && new Date(year, month < 0 ? 12 : month + 1, 1).getTime() <= Date.now();
    const done = passed ? hit(n => /\b(already|have|ve) (already )?graduated\b|not currently enrolled/.test(n)) : null;
    const same = year > 0 ? hit(n => n === String(year)) : null;
    if (done || same) return done || same;
  }
  if (/^(yes|no)$/.test(v)) {
    // "Yes"/"No" also matches sentence options: "I have not previously been employed at Acme" is a No. A Yes
    // picks the affirmative sentence only when exactly one exists (never guesses between "full-time" and "intern").
    const neg = (n: string) => /\b(not|no|never|haven t|don t|do not|won t|will not)\b/.test(n);
    const plain = hit(n => new RegExp(`^${v}\\b`).test(n));
    // "Yes" beside "No, but open to relocation" (or "Yes, I live there") says where you live, not that you would come.
    if (v === 'yes' && ['onsite', 'relocate'].includes(slot || '') && plain
      && (opts.some(x => /^no but\b/.test(x.n)) || /\b(live|located|based|local|already|currently|i m in|i am in)\b/.test(norm(plain)))) return null;
    // Two that start with Yes ("Yes, for any employer", "Yes, with sponsorship") are different answers: yours to choose.
    if (plain && SENSITIVE.has(slot || '') && opts.filter(x => x.n.startsWith(`${v} `)).length > 1) return hit(n => n === v);
    if (plain) return plain;
    // Nor is the one sentence left an answer unless it is about the same thing ("F-1 student" isn't "Yes").
    if (LEGAL.has(slot || '')) opts = opts.filter(x => /sponsor|visa|authori[sz]|eligib|require|need/.test(x.n));
    if (v === 'no') { const ns = opts.filter(x => neg(x.n)); return ns.length === 1 ? ns[0].o : null; }
    const ys = opts.filter(x => !neg(x.n) && !/other|prefer|decline/.test(x.n)); return ys.length === 1 ? ys[0].o : null;
  }
  if (slot === 'start_date' && v === 'immediately') { const now = hit(n => n === 'immediate'); if (now) return now; } // a notice period list
  // A number into range options ("2" years → "0-5"; "5" → "5-10"; "16" → "15+"; "Less than 1 year"): the range that
  // holds it, lower bound inclusive, upper exclusive (a boundary value goes up), else the one that includes it at its end.
  if (/^\d+(\.\d+)?$/.test(value.trim())) {
    // "$90,000 - $120,000" and "$90k" are amounts too (read as 0 and 90 before, so 90000 was "More than 100,000").
    const n = Number(value.trim()), ranges = options.map(o => { const t = o.toLowerCase().replace(/[–—]/g, '-').replace(/(\d),(?=\d{3})/g, '$1')
        .replace(/(\d+(?:\.\d+)?)\s*k\b/g, (_, x) => String(Number(x) * 1000)).replace(/[$€£₹]/g, '');
      let m = /(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)/.exec(t); if (m) return {o, lo: +m[1], hi: +m[2]};
      m = /(\d+(?:\.\d+)?)\s*\+|(?:more than|over|at least)\s*(\d+(?:\.\d+)?)/.exec(t); if (m) return {o, lo: +(m[1] ?? m[2]), hi: Infinity};
      m = /(?:less than|under|fewer than)\s*(\d+(?:\.\d+)?)/.exec(t); if (m) return {o, lo: -Infinity, hi: +m[1]};
      return null; }).filter(Boolean) as {o: string; lo: number; hi: number}[];
    if (ranges.length >= 2) { const r = ranges.find(x => n >= x.lo && n < x.hi) || ranges.find(x => n >= x.lo && n <= x.hi); if (r) return r.o; }
  }
  if (/^decline/.test(v)) return hit(n => /decline|prefer not|don t wish|do not wish|don t want|do not want|not to (say|disclose|answer|self)|choose not/.test(n));
  // Degree level: the plain degree first ("Master's Degree"), never a different master's like the M.B.A.
  // A degree into a list: its own name, then its other names (degreeNames), else nothing. Never another degree of the
  // same level: a Master of Science is not the "Master of Education" that one employer's list shows first.
  if (slot === 'degree') { for (const name of degreeNames(value)) { const k = norm(name), o = hit(n => n === k); if (o) return o; }
    const lvl = degreeNames(value).find(x => /degree$/i.test(x)); return lvl ? hit(n => n.startsWith(`${norm(lvl)} `)) : null; }
  // Ranked office preferences when you're open anywhere in the US: "open to any office" first, else the listed US
  // offices in order (each is true for you); never an office outside the US.
  if (/^location_pref_[123]$/.test(slot || '') && /anywhere/i.test(value)) {
    const n = Number(slot!.slice(-1)), open = hit(x => /\b(any|open to|flexible|no preference|all (offices|locations))\b/.test(x));
    const us = options.filter(o => usOffice(o) && !/\b(any|open to|flexible)\b/i.test(o));
    return open && n === 1 ? open : us[open ? n - 2 : n - 1] || open || null;
  }
  if (slot === 'career_stage') return hit(x => /no full time|without full time/.test(x)) || hit(x => /new grad|recent grad|graduate/.test(x)) || hit(x => /entry/.test(x)) || null;
  // Country names have short forms on forms: "US", "USA", "United States of America".
  if (slot === 'country' || /^united states$/.test(v)) { const us = /^(us|usa|u s|u s a|united states|united states of america|america)$/; if (us.test(v)) return hit(n => us.test(n)) || hit(n => n.startsWith('united states')); }
  if (slot === 'start_date') { const d = new Date(value); if (!isNaN(+d)) { const y = d.getFullYear(), mon = d.toLocaleDateString('en-US', {month: 'long'}).toLowerCase(), q = `q${Math.floor(d.getMonth() / 3) + 1} ${y}`;
    const hit2 = hit(n => n.includes(q)) || hit(n => n.includes(mon) && n.includes(String(y))) || hit(n => n.includes(mon.slice(0, 3)) && n.includes(String(y))); if (hit2) return hit2; } }
  if (slot === 'grad_date') { const done = hit(n => /already graduated|graduated|completed|alumn/.test(n)); if (done) return done; const yr = v.match(/\d{4}/)?.[0]; return yr ? hit(n => n.includes(yr) && (/dec|fall|winter/.test(n) || !/spring|summer|may|jun/.test(n))) || hit(n => n.includes(yr)) : null; }
  if (SENSITIVE.has(slot || '')) {
    const near = opts.filter(x => withDetail(v, x.n) || withDetail(x.n, v));
    return hit(n => n === v) || (near.length === 1 ? near[0].o : null);
  }
  return hit(n => n === v) || hit(n => n.startsWith(v) || v.startsWith(n)) || (v.length > 3 ? hit(n => n.includes(v)) : null);
}

// Your start date as "2 weeks" (or "10 days", "1 month") means that long after the day you fill the form, so it's
// never stale; a fixed date is used as written. Notice-period questions get the span itself ("2 weeks").
export const relativeStart = (v: string | null | undefined) => /^\s*(\d+)\s*(day|week|month)s?\s*$/i.exec(v || '');
export function startOn(v: string | null | undefined, today = new Date(), iso = false) {
  const m = relativeStart(v); if (!m) return v || null;
  const d = new Date(today); const n = Number(m[1]), u = m[2].toLowerCase();
  if (u === 'month') d.setMonth(d.getMonth() + n); else d.setDate(d.getDate() + n * (u === 'week' ? 7 : 1));
  return iso ? d.toISOString().slice(0, 10) : d.toLocaleDateString('en-US', {month: 'long', day: 'numeric', year: 'numeric'});
}
// An auto-apply approval covers every wording that means the same: sponsorship now / in the future / either, work
// authorization, 18+, office days, start date, relocation, and the demographic questions ("Gender" and "Please select
// your gender."), and salary as a plain yearly amount. Remote preference and flipped wordings ("not willing to…")
// cover only their wording.
// A question that isn't a plain wording covers only itself, its currency included (norm alone makes € and $ one).
const keyFor = (label: string, company = '', location = '') => {
  const m = meaning(slotOf(label)?.slot, label, true, company, location);
  return m && !PREFERENCES.has(m) ? m : norm(label) + (signs(label) ? ` ${signs(label)}` : '');
};
export const approvalKey = (label: string) => keyFor(label);
export const APPROVAL_NAMES: Record<string, string> = {'sponsorship:unsaid': 'Need sponsorship (no time given)', 'sponsorship:now': 'Need sponsorship now', 'sponsorship:future': 'Need sponsorship in the future',
  'sponsorship:any': 'Need sponsorship now or in the future', work_auth_now: 'Authorized to work', age_18: 'At least 18', 'slot:gender': 'Gender',
  'slot:race': 'Race / ethnicity', 'slot:hispanic': 'Hispanic or Latino', 'slot:veteran': 'Veteran status', 'slot:disability': 'Disability', 'slot:pronouns': 'Pronouns'};
// Your standing approval for a question: one given for a question that means the same today, the latest first. The
// stored key isn't trusted: it was worked out when you approved, and "now" once held wordings with no time given.
type Approval = {question_key: string; question_text: string; answer_text: string; approved_at: number};
export const approvalsFor = (store: Store, label: string, company = '', location = '') => { const keys = [keyFor(label, company, location), keyFor(label)];
  return (store.db.prepare('SELECT * FROM auto_answers ORDER BY approved_at DESC').all() as Approval[]).filter(a => keys.includes(approvalKey(a.question_text))); };
export const approvedFor = (store: Store, label: string, company = ''): Approval | undefined => asksNothing(label) ? undefined : approvalsFor(store, label, company)[0];
// The standing approval that may answer this field with `value`, or null. Filling and the check before Submit both ask
// this. The label's own words must say what is asked: one that is sensitive only by its id or options can't be covered.
function standingFor(store: Store, f: {label: string; type?: string; options?: string[]}, slot: string | null, value: string | null, job: {company?: string; location?: string}) {
  if (aboutOther(f.label) || silentLabel(f.label, slot) || perJobOnly(slot, f.label, job.location)) return null;
  // Every approval with this meaning, in approvedFor's order, until one is an option here: you approved "Man" on one form
  // and "Male" on another, and only trying the first left "Gender" waiting on a form that offers "Male".
  for (const a of asksNothing(f.label) ? [] : approvalsFor(store, f.label, job.company, job.location)) {
    const v = value ?? (f.options?.length ? pickOption(a.answer_text, f.options, slot) : a.answer_text);
    if (v && sameAnswer(a.answer_text, v, slot) && !wrongKind(f, v, {slot, exact: true})) return {value: v};
  }
  return null;
}
// The form's option is your approved answer: the same words, its Yes/No sentence ("Yes – I will need…"), its
// veteran/disability sentence, or the answer plus detail ("Asian (Not Hispanic…)"). Never "Female" for "Male", nor
// "Asian Indian" for "Asian".
export const sameAnswer = (approved: string, shown: string, slot?: string | null) => {
  const a = norm(approved), v = norm(shown);
  if (!a || a === v) return !!a;
  if (EXACT.has(slot || '')) return pickOption(approved, [shown], slot) === shown;
  return /^(yes|no)$/.test(a) ? v.startsWith(`${a} `) || pickOption(approved, [shown], slot) === shown : withDetail(a, v);
};
// A wording that flips a preference question ("Are you NOT willing to relocate?") never gets your KB or saved answer.
const FLIPPABLE = new Set(['relocate', 'remote_pref', 'start_date', 'onsite', 'age_18', 'salary']);
// "with or without a reasonable accommodation" and "If not, are you willing to relocate…" don't flip the question (Plaid's
// office-days and a relocation question were each asked on their own).
function flipped(t: string) { return /\b(not|unable|unwilling|without|never)\b/.test(norm(t).replace(/\bwith or without\b|\bif not\b/g, '')); }

// A second education entry (Greenhouse "Add another": school--1, degree--1 …) is your previous degree. Its labels
// carry this mark so its saved answers are its own, never reused for your latest degree (or the other way round).
export const PREVIOUS = ' (previous degree)';
// A saved answer that disagrees with your profile on a fact (State "United States Minor Outlying Islands" when your
// profile names another; a visa status your profile doesn't show), shown on the answers list. Answers that
// depend on the job (relocation, remote, start date, salary) and flipped wordings aren't compared.
const FACT_SLOTS = new Set(['state', 'city', 'country', 'school', 'major', 'degree', 'gpa', 'hispanic', 'race', 'gender', 'veteran', 'disability', 'last_employer', 'age_18']);
// Marketing, newsletters and text messages: an opt-in is yours to give on each form, never remembered or reused
// (a Yes typed on SharkNinja's marketing question would have opted you in everywhere).
// "Marketing experience" is a skill question, so the word must come with a receiving or consenting one.
export const optIn = (label: string) => { const l = norm(label);
  return /\b(marketing|newsletters?|promotional|sms|text messages?|whatsapp)\b/.test(l) && /\b(receive|consent\w*|opt\w*|subscribe|sign up|communications?|updates|contact (me|you))\b/.test(l); };
export function answerConflict(question: string, answer: string, p = profile()): string | null {
  if (optIn(question)) return 'A marketing or text-message opt-in: Studio never reuses it. Delete it; answer on each form.';
  const s = slotOf(question), status = String(p.workAuthorization?.status || '');
  if (s?.slot === 'sponsorship' || s?.slot === 'work_auth_now') return legalConflict(question, answer, p);
  if (s?.slot === 'immigration_history' && /\bh ?1b\b/.test(norm(question)) && /^yes\b/i.test(answer.trim()) && /\bf ?1\b|\bopt\b/i.test(status))
    return `Your profile says "${status}": you haven't held H-1B status.`;
  if (s?.slot === 'immigration_history') return statusConflict(question, answer, p) || (STATUS.test(norm(question)) && !(/(work|employment) authori[sz]ation/.test(norm(question)) && /^(yes|no)\b/i.test(answer.trim())) ? null : UNCLEAR); // about authorization or support, and not understood
  if (!s || !FACT_SLOTS.has(s.slot) || flipped(question) || /^site list choice|\b(previous|undergrad\w*|bachelor\w*|transgender|sexual orientation)\b/i.test(question)) return null;
  if (s.eeo && declines(norm(answer))) return null; // declining is always yours to choose
  const kb = s.kb?.(p, {}, question); if (!kb) return null;
  const a = norm(answer), k = norm(String(kb));
  if (!a || a === k || a.includes(k) || k.includes(a) || pickOption(String(kb), [answer], s.slot) === answer) return null;
  if (s.slot === 'degree' && pickOption(p.education?.latest?.degree || '', [answer], 'degree') === answer) return null; // "Master of Science (M.S)"
  // A number inside a range answer ("3.1 - 3.5" for GPA 3.4) is the same fact.
  const n = Number(kb), r = /(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)/.exec(answer);
  if (r && !isNaN(n) && n >= +r[1] && n <= +r[2]) return null;
  return `Your profile says "${kb}".`;
}
// Checked each time an answer is about to be used, whatever it came from (saved, this job's, standing, your facts).
const conflictFor = (slot: string | null | undefined, label: string, value: string, p = profile(), job: {company?: string; location?: string} = {}) =>
  !LEGAL.has(slot || '') ? null : slot === 'immigration_history' ? answerConflict(label, value, p) : legalConflict(label, value, p, job);
// The answers you saved for one job. The answer sheet, the page and the check before Submit all read them here, so a
// rule about which still count as your OK goes in one place (and in conflictOk below).
// old: given while the job had another posting (1.13). It stays as a suggestion and isn't your OK for this one.
// A label that asks nothing ("Please select one") is told apart by its field, or by an
// answer that names its subject ("I am not a U.S. Person", never "No").
export const sameAsked = (a: {field_id: string; label: string; value: string}, f: {id: string; label: string}) => sameQuestion(a.label, f.label)
  && (!asksNothing(f.label) || a.field_id === f.id || !!sensitiveByOptions([a.value]));
export type JobAnswer = {field_id: string; label: string; value: string; old: boolean};
export const OLD_ANSWER = 'You gave this answer for the old posting. OK it for this one';
export const jobAnswers = (store: Store, jobId: string): JobAnswer[] => { const since = approvalsSince(store, jobId).at;
  return (store.db.prepare('SELECT field_id, label, value, updated_at FROM job_answers WHERE job_id=?').all(jobId) as (Omit<JobAnswer, 'old'> & {updated_at: number})[])
    .map(({updated_at, ...a}) => ({...a, old: updated_at <= since})); };
// Your OK that a conflicting answer is right: one job, one question, one exact value (kept only as a hash). Saving an
// answer is never that OK.
const conflictKey = (jobId: string, label: string, value: string) => hash(JSON.stringify([jobId, bare(label) + signs(label), value.trim()]));
export const conflictOk = (store: Store, jobId: string, label: string, value: string) =>
  !!store.db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='conflict_ok' AND rowid>? AND json_extract(details_json,'$.key')=?")
    .get(jobId, approvalsSince(store, jobId).row, conflictKey(jobId, label, value));
export const allowConflict = (store: Store, jobId: string, label: string, value: string) => { store.event(jobId, 'conflict_ok', {key: conflictKey(jobId, label, value)}); };
// No standing approval covers these: the answer depends on the job ("authorized to work in that country", how far it
// is from home), or you sign it each time.
// An office or a move for a job abroad, in a wording only saysYesNo reads: your answer is about the US.
const abroadMove = (slot: string | null | undefined, label: string, location: string) => (slot === 'onsite' || slot === 'relocate') && !!location
  && saysYesNo(slot, label, '') && !saysYesNo(slot, label, location) && !plainWording(label) && !ONSITE_ASK.test(label);
const perJobOnly = (slot: string | null | undefined, label: string, location = '') => abroadMove(slot, label, location) || ['signature', 'commute', 'near_office', 'lives_in'].includes(slot || '') || (slot === 'sponsorship' || slot === 'work_auth_now') && legalCountry(label, location) === 'job';
// Why an answer can't be approved for every form, or null.
export function approvalProblem(question: string, answer: string): string | null {
  const slot = slotOf(question)?.slot;
  if (aboutOther(question)) return "This is about someone else, so it's answered one form at a time.";
  if (asksNothing(question)) return "This label doesn't say what is asked, so an answer to it can't be reused.";
  if (perJobOnly(slot, question)) return 'This is answered one job at a time, so no approval covers it.';
  return conflictFor(slot, question, answer) || wrongKind({label: question}, answer, {slot, exact: true});
}
// Approvals to look at (Settings): one that can't be used, disagrees with your profile, or covers less than it did,
// since what its question means is now told apart more finely. Only listed: none is changed or removed.
export const approvalsToReview = (store: Store) => (store.db.prepare('SELECT * FROM auto_answers ORDER BY question_text').all() as Approval[])
  .map(a => ({question_text: a.question_text, answer_text: a.answer_text, why: approvalProblem(a.question_text, a.answer_text) || answerConflict(a.question_text, a.answer_text)
    || (a.question_key !== approvalKey(a.question_text) && (a.question_key !== norm(a.question_text) || signs(a.question_text))
      ? 'It now covers less than when you approved it: only questions that mean exactly this one. Check that the answer fits it.' : null)})).filter(a => a.why);
// The one reason the check before Submit must hold this field, or null. `value` is what the page holds, and it is never
// in the reason: exactly what you saved for this job, or what you approved, and nothing that disagrees with the profile.
export const heldAnswer = (store: Store, jobId: string, f: HeldField): string | null => heldReason(store, jobId, f)?.text ?? null;
// The same with its code, for the run record: answer_conflict is an answer your profile disagrees with (or that can be
// read two ways), although you saved or approved it.
type HeldField = {id: string; label: string; options?: string[]; value: string};
export function heldReason(store: Store, jobId: string, f: HeldField): {code: 'answer_conflict' | 'approval_missing'; text: string} | null {
  const held = (text: string, code: 'answer_conflict' | 'approval_missing' = 'approval_missing') => ({code, text});
  const s = sensitiveQuestion(f), name = `"${f.label.slice(0, 80)}"`;
  if (!f.value) return null;
  if (s?.slot === 'signature') return held(`${name} is yours to sign on the page`);
  const kind = wrongKind(f, f.value, {exact: true}); if (kind) return held(`${name} has the wrong kind of answer (${kind})`);
  const other = aboutOther(f.label, f.id);
  if (!s && !other) return null;
  const job = (store.job(jobId) || {}) as {company?: string; location?: string};
  if (!jobAnswers(store, jobId).some(a => !a.old && a.value === f.value && sameAsked(a, f)) && (other || !standingFor(store, f, s!.slot, f.value, job)))
    return held(`${name} isn't approved for auto-apply with that answer (OK it for this job, or allow it in Auto-apply)`);
  return jobAnswerHeld(store, jobId, {...f, slot: s?.slot ?? null}, f.value)
    ? held(`${name} doesn't match your profile, or can be read two ways: check it on the job's Questions step`, 'answer_conflict') : null;
}
// Why an answer you saved for this job waits, or null to use it. canOk: your OK for this job clears it (a conflict),
// unlike a signature or the wrong kind of answer.
export function jobAnswerHeld(store: Store, jobId: string, r: {label: string; slot: string | null; type?: string; options?: string[]}, value: string): {note: string; canOk: boolean} | null {
  const stop = r.slot === 'signature' ? 'You sign this yourself on the employer page. Studio never saves it.' : wrongKind(r, value, {slot: r.slot, exact: true});
  if (stop) return {note: stop, canOk: false};
  const clash = conflictFor(r.slot, r.label, value, profile(), (store.job(jobId) || {}) as {company?: string; location?: string});
  return clash && !conflictOk(store, jobId, r.label, value)
    ? {note: `${clash} If your saved answer is right for this job, OK it on the job's Questions step in Studio.`, canOk: true} : null;
}

export function resolve(store: Store, fields: Field[], job: {company?: string; location?: string} = {}): Resolved[] {
  const latest = profile(), previous = latest.education.previous && {...latest, education: {...latest.education, latest: latest.education.previous}};
  // "Undergraduate" / "bachelor's" questions are about your Bachelor's degree, whichever entry holds it.
  const bachelor = [latest.education.latest, latest.education.previous].find((e: any) => /bachelor/i.test(e?.degreeLevel || ''));
  const undergrad = bachelor && {...latest, education: {...latest.education, latest: bachelor}};
  // Your confirmed answers, by exact wording and by meaning, so "Are you legally authorized…" reuses "Are you authorized to work lawfully…".
  const confirmed = (store.db.prepare('SELECT question_key, question_text, answer_text FROM profile_answers WHERE confirmed=1 ORDER BY updated_at').all() as any[]).filter(a => !optIn(a.question_text));
  // One answer per slot serves every wording of it, the latest saved winning. A choice that means something only
  // among one form's options ("Other" for "Where are you currently located?") never does: it became one employer's
  // Location. Nor does a bare Yes or No for a place.
  // Nor a Yes, No or "I confirm" for a field that is a name, an address, a school or a degree: "Confirm your email" got
  // "Yes" and Degree "Yes, I confirm the above" from yes/no questions on other forms (SAP). An email field
  // takes only an email.
  const TEXTUAL = ['location', 'city', 'state', 'country', 'email', 'phone', 'first_name', 'last_name', 'school', 'degree', 'major', 'linkedin', 'website'];
  const placeholder = (slot: string | undefined, v: string) => /^(other|none|n\/?a|not applicable)\.?$/i.test(v.trim()) ||
    (TEXTUAL.includes(slot || '') && /^(yes|no|i (confirm|agree|accept)|confirmed)\b/i.test(v.trim())) ||
    (slot === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim())) ||
    // A phone takes only a number ("Yes - I consent to receiving text messages", saved for a consent box labelled
    // "Phone Number", went into every phone box).
    (slot === 'phone' && (v.match(/\d/g) || []).length < 7) ||
    // A phone country code ("United States of America (+1)") is only ever a phone's answer (saved for "How did
    // you hear about us?" from a Workday page, it went into that box on every form).
    (!/phone|country/.test(slot || '') && /\(\+\d{1,4}\)\s*$/.test(v.trim())) ||
    (slot === 'phone_extension' && !/^\d{1,6}$/.test(v.trim())); // an extension is digits ("+1" was saved)
  // The same check on an answer saved for this exact wording: it skipped it before, so that consent text won by wording.
  const byKey = new Map(confirmed.filter(a => !placeholder(slotOf(a.question_text)?.slot, a.answer_text)).map(a => [a.question_key, a.answer_text]));
  // Years of one skill are never another's.
  const shared = (slot: string | undefined, label: string) => slot === 'years_experience' ? `${slot}:${[...skillsIn(label)].sort()}` : slot;
  const bySlot = new Map(confirmed.filter(a => !a.question_text.endsWith(PREVIOUS) && !aboutOther(a.question_text)).map(a => ({a, slot: slotOf(a.question_text)?.slot})).filter(x => x.slot && !placeholder(x.slot, x.a.answer_text))
    .map(({a, slot}) => [shared(slot, a.question_text), a.answer_text]) as [string, string][]);
  // "N/A" is a real answer to who employs you now (asked on 39 one employer forms though you had answered it, Nov
  // 30), so there it isn't a placeholder; only for a question asking just that, never "May we contact your employer?".
  const employerNow = (q: string) => /^(what is )?(your )?current (company|employer)( name)?$/.test(norm(q));
  const employer = confirmed.filter(a => employerNow(a.question_text) && !/^other\b/i.test(a.answer_text.trim())).at(-1)?.answer_text;
  const byMeaning = new Map(confirmed.map(a => [meaning(slotOf(a.question_text)?.slot, a.question_text), a]).filter(([m, a]) => m && m !== 'start_within' && !aboutOther(a.question_text)) as [string, any][]);
  let shown: Set<string> | undefined, listed: Set<string> | undefined; // skills a fact shows; those plus the ones you list
  const yours = new Set<number>(); // always asked: no saved answer or standing approval is used
  const rows = fields.map((f, i) => {
    const prev = /--1$/.test(f.id) && /school|degree|discipline|year|month/.test(f.id), under = !prev && !!undergrad && /\b(undergrad\w*|bachelor\w*)\b/i.test(f.label);
    const p = prev ? previous : under ? undergrad : latest;
    if (prev && !p) return {id: f.id, label: f.label, slot: null, sensitive: false, eeo: false, options: f.options, required: !!f.required, type: f.type, value: null, source: null, status: 'skip', note: 'No previous degree in your facts'} as Resolved;
    const limit = f.options?.length || f.type==='file' ? undefined : answerLimit(f);
    const s = sensitiveSlot(f) || slotOf(f.label.replace(PREVIOUS, ''), f.id), base = {id: f.id, label: f.label, slot: s?.slot || null, sensitive: !!(s?.sensitive || s?.eeo), eeo: !!s?.eeo, options: f.options, required: !!f.required, type: f.type, ...(limit===undefined?{}:{maxLength:limit})};
    const over = (value:string|null) => value !== null && limit !== undefined && value.length > limit;
    const shortened = {...base, value:null, source:null, status:'ask' as const, note:`Shorten the answer to the employer’s ${limit}-character limit.`};
    // Several picks ("TikTok; YouTube") fit only when every one is an option.
    const fit = (v: string | null) => { if (!v || !f.options?.length) return v; if (f.type !== 'multiselect') return pickOption(v, f.options, s?.slot);
      const picks = v.split(/\s*;\s*/).filter(Boolean).map(x => pickOption(x, f.options!, s?.slot)); return picks.length && picks.every(Boolean) ? picks.join('; ') : null; };
    if (aboutOther(f.label, f.id)) { yours.add(i);
      const said = s?.perJob ? undefined : confirmed.filter(a => sameQuestion(a.question_text, f.label) && aboutOther(a.question_text)).at(-1)?.answer_text, v = said ? fit(said) : null;
      return (v && !over(v) ? {...base, value: v, source: 'answer', status: 'confirm', note: 'About someone else. Your saved answer to this question: OK it for this form.'}
        : {...base, value: null, source: null, status: 'ask', note: 'This asks about someone else, so your own details are never used.'}) as Resolved; }
    if (s && FLIPPABLE.has(s.slot) && flipped(['onsite', 'relocate'].includes(s.slot) ? askedPart(f.label) : f.label)) return yours.add(i), {...base, value: null, source: null, status: 'ask', note: 'This wording flips the question, so no saved answer is used: answer it yourself.'} as Resolved;
    const legal = s?.slot === 'sponsorship' || s?.slot === 'work_auth_now';
    if (perJobOnly(s?.slot, f.label, job.location)) yours.add(i);
    if (s?.slot === 'signature') return {...base, value: null, source: null, status: 'ask', note: 'You sign this yourself on the employer page. Studio never saves it.'} as Resolved;
    if (legal && yours.has(i)) return {...base, value: null, source: null, status: 'ask', note: 'This depends on the job’s country: answer it for this job.'} as Resolved;
    // A relative start date is worked out today, so an older saved date for this wording doesn't win.
    const dynamicStart = s?.slot === 'start_date' && !!relativeStart(p.preferences?.startDate);
    // An answer about one job (its employer, its city) was saved on another, so it isn't used, even for the same words.
    const silent = base.sensitive && asksNothing(f.label); // "Please select one" was another question on that form
    const exact = dynamicStart || s?.perJob || silent || base.sensitive && !confirmed.some(a => sameQuestion(a.question_text, f.label)) && !prev ? undefined : prev ? byKey.get(norm(f.label.replace(PREVIOUS, '') + PREVIOUS)) : byKey.get(norm(f.label));
    const m = exact == null && base.sensitive ? meaning(s?.slot, f.label, false, job.company, job.location) : null, alike = m ? byMeaning.get(m) : null;
    // A saved answer for your latest degree is never reused for a previous-degree or undergraduate question.
    // A major typed into a free-text box is your own major: an answer saved from another form's list ("Computer
    // Science", the nearest it offered) is only for a list (SAP).
    const listOnly = s?.slot === 'major' && !f.options?.length;
    const mine = dynamicStart ? undefined : exact ?? (employerNow(f.label) ? employer : undefined) ?? (prev || under || listOnly ? undefined : s && !base.sensitive && !s.perJob ? bySlot.get(shared(s.slot, f.label)!) : alike?.answer_text);
    // A saved sensitive or demographic answer is remembered, not permission: it is offered for your OK on each form
    // (an answer you OK'd for this job in the studio is applied by the answer sheet instead).
    if (mine != null && !wrongKind({...f, label: f.label.replace(PREVIOUS, '')}, fit(mine) || '', {slot: s?.slot, exact: exact != null})) { const v = fit(mine); if (over(v)) return shortened;
      const clash = v && conflictFor(s?.slot, f.label, v, p, job); if (clash) return {...base, value: null, source: null, status: 'ask', note: clash} as Resolved;
      if (v) return {...base, value: v, source: 'answer', ...(alike && PREFERENCES.has(m!) ? {status: 'confirm', note: `Your answer to "${alike.question_text}". OK it for this wording.`} : base.sensitive ? {status: 'confirm', note: 'Your saved answer. Sensitive: OK it for this form.'} : {status: 'fill'})} as Resolved; }
    // Your profile answers only a plain wording of these, and authorization only when it says.
    const form = legal ? legalForm(f.label, job.company) : null;
    if (s && PLAIN_ONLY.has(s.slot) && (!meaning(s.slot, f.label, false, job.company, job.location) && !(form && !form.shared && form.when === 'any' && form.place !== 'abroad') || legal && (!form || !['Yes', 'No'].includes(legalAnswer(form, p) || ''))))
      return {...base, value:null, source:null, status:'ask', note: s.eeo ? 'Voluntary; you can decline to self-identify' : 'Confirm the answer to this wording.'} as Resolved;
    const kbValue = dynamicStart ? (/notice/.test(norm(f.label)) ? p.preferences.startDate.trim() : startOn(p.preferences.startDate, new Date(), f.type === 'date')) : s?.kb ? s.kb(p, job, f.label) : null;
    if (kbValue) {
      const v = s?.slot === 'degree' && f.options?.length ? pickOption(p.education.latest.degree || kbValue, f.options, 'degree') : fit(kbValue);
      if (over(v)) return shortened;
      // "no but I am willing to move" says more than where you live: that part is yours to say (one employer).
      if (v && s?.slot === 'lives_in' && !/^(yes|no)$/.test(norm(v))) return {...base, value: null, source: null, status: 'ask', note: 'These choices say more than where you live.'} as Resolved;
      const kind = v && wrongKind(f, v, {slot: s?.slot}); if (kind) return {...base, value: null, source: null, status: 'ask', note: kind} as Resolved;
      if (v) return {...base, value: v, source: 'kb', status: base.sensitive || s?.confirm ? 'confirm' : 'fill', note: base.sensitive ? 'Sensitive: confirm once and it is remembered' : s?.perJob && s.confirm ? 'From your facts; OK it for this job' : s?.confirm ? 'From your facts; confirm once and it is remembered' : undefined} as Resolved;
      // Where you live, missing from a short list ("Martinique", "Other"): Other is the true answer, offered for your OK.
      const other = ['location', 'city', 'state', 'country'].includes(s?.slot || '') ? f.options?.find(o => /^other\b/i.test(o.trim())) : undefined;
      if (other) return {...base, value: other, source: 'kb', status: 'confirm', note: `Your facts say "${kbValue}", which isn't listed: OK "${other}"`} as Resolved;
      return {...base, value: null, source: null, status: 'ask', note: `Your facts say "${kbValue}", but no option matches it`} as Resolved;
    }
    // A question about years ("at least 1 year of React") is shown for your OK: your facts show the skill, not how long.
    // A skill you only list (exposure you confirmed, no job or project shows it) is offered for your OK, not filled.
    const fact = !base.sensitive && !s ? skillYes(f, shown ??= factBacked(false)) : null, yes = fact || (!base.sensitive && !s ? skillYes(f, listed ??= factBacked()) : null);
    const no = !yes && !base.sensitive && !s ? skillNo(f, listed ??= factBacked()) : null;
    if (no) return {...base, value: no, source: 'kb', status: 'fill', note: "Your facts don't show this skill (answered No)"} as Resolved;
    if (yes) return {...base, value: yes, source: 'kb', status: fact && !YEARS.test(f.label) ? 'fill' : 'confirm',
      note: !fact ? 'You list this skill, but no job or project of yours shows it: OK it if it is true here' : YEARS.test(f.label) ? 'Your facts show this skill, not how long: check the years' : 'Your facts back this skill'} as Resolved;
    return {...base, value: null, source: null, status: 'ask', note: s?.eeo ? 'Voluntary; you can decline to self-identify' : undefined} as Resolved;
  });
  // A sensitive or demographic answer you ticked under "may fill without asking" is your standing OK: it fills on
  // every form (a Fill you press, the Answers sheet, an unattended run), for any wording with the same meaning, as
  // this form's matching option. No matching option, or not ticked: it still waits for you.
  // A question your facts say nothing about (pronouns, sponsorship today) is an "ask": your standing OK fills it too,
  // only as that exact answer, by the same test the check before Submit uses.
  for (const [i, r] of rows.entries()) if (r.sensitive && !yours.has(i) && (r.status === 'confirm' || r.status === 'ask')) {
    const v = standingFor(store, r, r.slot, null, job)?.value, clash = v && conflictFor(r.slot, r.label, v, latest, job);
    // Where it came from is said as "Approved", apart from an answer you only saved.
    if (clash) { Object.assign(r, {value: null, source: null, status: 'ask', note: clash}); continue; }
    if (v && (r.maxLength === undefined || v.length <= r.maxLength)) Object.assign(r, {value: v, status: 'fill', source: 'answer', approved: true, note: 'You allowed this answer (Settings → Auto-apply)'});
  }
  return rows;
}

// What a model may read about you to answer a form: your profile, your profile notes, and from facts.json every role
// (title, employer, dates) and the skills your facts show or you list. The benchmark gave models only the
// profile, so they couldn't see your work history and asked you about it.
export function kbForModels() {
  const f = kbJson('facts.json');
  const roles = Object.values(f.roles as Record<string, any>).map(r => `- ${roleTitle(r)} at ${r.employer} (${r.dates})`).join('\n');
  const skills = [...new Set([...f.facts.flatMap((x: any) => x.skills || []), ...(f.skills_only?.terms || [])])].join(', ');
  return [kbText('profile.json'), ...[kbText('profile', 'dossier_profile.md')].filter(Boolean),
    `WORK HISTORY (every role):\n${roles}`, `SKILLS your facts show or you list (nothing else):\n${skills}`].join('\n\n');
}
// Every model prompt about a job starts the same way: you (the same for every call), then the posting (the same for
// every call on this job), then the task. Ollama reuses the part of the prompt it processed for the previous call
// when the start matches, so a job's letter and answers after the first call skip re-reading ~6k tokens of KB.
// A hosted model gets the two stable parts marked for its prompt cache (CACHE_BREAK; removed for local calls).
export const jobPrompt = (job: {company?: string; title?: string; description?: string}, task: string[]) => [`KNOWLEDGE BASE:\n${kbForModels()}`,
  ...(job.description ? [`JOB DESCRIPTION (${job.title || ''} at ${job.company || ''}):\n${job.description.slice(0, 4000)}`] : [])].map(p => `${p}\n\n${CACHE_BREAK}`).join('') + task.join('\n\n');
// A graduate whose every role is an internship or co-op, from facts.json; anything else is left for you.
function careerStage() {
  const f = kbJson('facts.json');
  if (!f.facts.length) return null; // nothing entered yet says nothing about you
  // A volunteer role (Mapleroot) isn't full-time employment, so it doesn't change the stage.
  return Object.values(f.roles as Record<string, any>).filter(r => !r.volunteer).every(r => /\b(intern|internship|co-?op|trainee)\b/i.test(r.title)) ? 'Graduate (no full-time experience)' : null;
}
// A yes/no question about a skill your facts don't show anywhere (not a fact, not a bullet, not your SKILLS list):
// No. Your decision (before that, Studio never answered No). A skill your facts do show is never No.
let factsText: {src: string; norm: string} | null = null;
function skillNo(f: Field, listed: Set<string>) {
  const t = norm(f.label);
  if (!f.options?.length || f.options.length > 3 || !/^(do|have|are|can|is)\b/.test(t) || /\b(not|never|no)\b/.test(t)
    || !/\b(experience|experienced|familiar|used|worked with|proficien\w*|knowledge|comfortable)\b/.test(t)) return null;
  const named = [...skillsIn(f.label) as Set<string>];
  if (named.some(s => listed.has(s))) return null;
  // A term the dictionary doesn't know ("Material UI"): what follows "with / in / using", searched in your facts' words.
  // Only a name ("Material UI", "Kubernetes"): "a fast-paced startup environment" is not a skill to answer No to.
  const raw = named.length ? '' : ((/\b(?:with|in|using|of)\s+(.+?)\??$/i.exec(f.label) || [])[1] || '').trim(), subject = norm(raw);
  if (!named.length && (!subject || subject.split(' ').length > 4 || !/^[A-Z0-9]/.test(raw))) return null;
  if (!kbJson('facts.json').facts.length) return null;
  const ft = kbText('facts.json'); if (factsText?.src !== ft) factsText = {src: ft, norm: norm(ft)};
  if (subject && factsText!.norm.includes(subject)) return null;
  const v = pickOption('No', f.options); return v && /^no\b/.test(norm(v)) ? v : null;
}

// Local model, for fields the rules couldn't answer: it may choose an option or draft a short answer, only from
// KB text it quotes. A quote that isn't in the KB discards the answer. Results always need your OK.
// Open-text questions ("Why Acme?", "Describe a project…") are drafted from the facts that best fit this job,
// ranked by the same JD-term weights the resume engine uses.
// "Please indicate which you have experience with" (one employer) asks for words, not a pick: it got no draft and no
// suggestion. A question asking you to list, indicate or specify which ones is written too.
const PROSE = /\bwhy\b|describe|tell us|explain|share|walk us|how (would|do|did|have) you|what (excites|interests|draws|motivates)|\b(interests|excites|draws|motivates|appeals to) you\b|example of|please (indicate|list|specify|state|provide|detail|elaborate)\b|\bwhich (ones?|of (these|them|the following)|you have)\b/i;
export function topFacts(jd: string, n = 6) {
  const {weight} = rankTerms(jd), {facts, roles} = kbJson('facts.json') as {facts: any[]; roles: Record<string, any>};
  // A volunteer role's fact says so itself, so a draft can't turn it into a paid job.
  const at = (f: any) => roles[f.role]?.volunteer ? `As a volunteer at ${roles[f.role].employer}: ` : '';
  return facts.map(f => ({f, score: (f.skills || []).reduce((t: number, k: string) => t + (weight[k] || 0), 0)})).filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, n).map(({f}) => ({id: f.id, text: `${at(f)}${f.how}${f.why ? `, ${f.why}` : ''}${(f.numbers || []).length ? ` (${f.numbers.map((x: any) => `${x.value} ${x.of}`).join('; ')})` : ''}`}));
}
// A quote counts when 60% of its three-word runs are in the text: models drop a parenthetical when quoting
// ("WidgetKit widget (small and medium) that" → "WidgetKit widget that"), but an invented quote still fails.
export const quoted = (quote: string, text: string) => {
  const w = norm(quote).split(' ').filter(Boolean), runs = w.length < 3 ? [w.join(' ')] : w.slice(0, -2).map((_, i) => w.slice(i, i + 3).join(' '));
  return w.length >= 3 && runs.filter(x => text.includes(x)).length / runs.length >= 0.6;
};
// A written-answer question ("Why X?", "Describe a project…"): free text, no options.
// Questions about your taste or what you've been reading ("the most interesting paper you've read this month"): your
// facts can't answer them and shouldn't, so the model isn't asked, no error shows, and your answer is remembered for the
// same wording on other forms. Your favorite project or accomplishment is about your work, so it is
// drafted from your facts.
// A bare motivation question asks for personal taste. With a topic such as this role or team,
// let the written-answer path draft from the posting and the owner’s facts.
export const OPINION = /\b(paper|blog( post)?|article|book|podcast|newsletter|documentation|talk)s?\b.{0,60}\b(you'?ve|you have|you) (read|listened|watched|seen)\b|\bfavou?rite\b(?! (?:\w+ ){0,2}(?:projects?|accomplishments?|achievements?|piece of work|work you)\b)|\bwhat excites you(?: the most)?(?=\s*(?:[?.!]|$))|\bwhat are you (reading|learning|curious)\b|\bhobb(y|ies)\b|\bfun fact\b|\bfree time\b|\boutside (of )?work\b/i;
export const OPINION_NOTE = 'Your own answer: this asks about you, not your work, so Studio leaves it to you and remembers it for the same question on other forms.';
// A one-line box asking a real question ("What about Acme and this role interests you?") is written too: it ends
// with "?" and has 5+ words. Fill drafts it as a short answer (ONE_LINE) instead of leaving it for you.
// Not a yes/no ("Do you have experience with Node.js?" stays Yes/No by your skill rule), and placement goes first: a
// question about you that a field rule can answer ("Which metro area do you live in now?") is placed, not drafted.
const ONE_LINE_Q = (label: string, type: string) => type === 'text' && /\?\s*$/.test(label.trim()) && label.trim().split(/\s+/).length >= 5
  && !/^(do|does|did|are|is|am|have|has|had|can|could|will|would|were|was|should|may)\b/i.test(label.trim());
export const isProse = (label: string, type: string, options?: string[]) => !options?.length && (type === 'textarea' || PROSE.test(label));
export const isWritten = (label: string, type: string, options?: string[]) => isProse(label, type, options) || !options?.length && ONE_LINE_Q(label, type);
export const ONE_LINE = 200; // characters for a one-line box that names no limit of its own
// What reads as machine-written, in the words reviewers flag most.
export const CLICHES = /\b(passionate|excited|thrilled|eager|leverag\w*|align(s|ed)? (well )?with|resonat\w*|synerg\w*|cutting[- ]edge|innovative|dynamic|fast[- ]paced|ambitious|i am confident|furthermore|moreover|additionally|in conclusion|delve|tapestry|testament|seamless(ly)?|impactful|honed|journey|unique opportunity|esteemed|robust)\b|—/gi;
// Through the model gateway (models.ts): your local model unless you chose a hosted one for this task.
// The model's JSON, or its first complete object when it wrote more after it (Personalise failed with "Unexpected
// non-whitespace character after JSON at position 3471"): strings are skipped so a brace inside one doesn't count.
// A hosted model can write its working notes first (gpt-6-luna: "We need proof point…", with "Hi {{FirstName}}"
// in them, then the JSON): every "{" that starts an object ({" or {}) is tried in turn, and the first that reads wins.
export function firstJson(text: string) {
  try { return JSON.parse(text); } catch (e) {
    for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
      if (!/^\{\s*["}]/.test(text.slice(start, start + 40))) continue;
      let depth = 0, inString = false;
      for (let i = start; i < text.length; i++) { const c = text[i];
        if (inString) { if (c === '\\') i++; else if (c === '"') inString = false; continue; }
        if (c === '"') inString = true; else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) { try { return JSON.parse(text.slice(start, i + 1)); } catch { break; } } }
    }
    throw e;
  }
}
export const ollamaJson = async (ollama: string, model: string, marked: string, task?: Task, reuse = false) => { const prompt = unmarked(marked); return firstJson(await modelChat(task, marked, async () => {
  const r = await fetch(`${ollama}/api/chat`, {method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(120000),
    body: JSON.stringify(ollamaBody({model, think: false, format: 'json', options: {temperature: 0.3}, messages: [{role: 'user', content: prompt}]}))});
  if (r.status===429 || r.status===503) throw new Error('Ollama queue busy');
  if (r.status===408 || r.status===504) throw new Error('Ollama timeout');
  if (!r.ok) throw new Error('Ollama offline');
  return (await r.json()).message.content;
}, {json: true, reuse})); };

// Problems that make a written draft unusable (facts) or unlike you (tone, length).
// Each fact's owner (employer, or the project) and its three-word runs, to check where a draft says work happened.
const grams = (t: string) => { const w = norm(t).split(' ').filter(Boolean); return new Set(w.slice(0, -2).map((_, i) => w.slice(i, i + 3).join(' '))); };
export const factOwners = () => {
  const f = kbJson('facts.json');
  return (f.facts as any[]).map(x => ({employer: f.roles[x.role]?.employer || null, owner: factWhere(f.roles, x.role), grams: grams(`${x.how} ${x.why || ''}`)}));
};
// Naming a volunteer role's organisation means saying it was volunteer work, in a sentence that names it (owner,
//). Returns the one named without it. Its names are kept until facts.json changes: every template is checked.
let volunteerOrgs: {src: string; names: string[]} | null = null;
export function unlabeledMention(text: string): string | null {
  const src = kbText('facts.json');
  if (volunteerOrgs?.src !== src) volunteerOrgs = {src, names: (Object.values(JSON.parse(src).roles) as any[]).filter(r => r.volunteer).map(r => r.employer)};
  return volunteerOrgs.names.find(e => {
    const naming = text.split(/\n+|(?<=[.!?])\s+/).filter(x => x.toLowerCase().includes(e.toLowerCase()));
    return naming.length > 0 && !naming.some(x => /\bvolunteer/i.test(x));
  }) || null;
}
// "At Copperfern, I built …" must describe Copperfern work: a sentence naming an employer whose closest fact belongs to
// someone else (another employer, or a personal project) misattributes it.
export function misattributed(text: string, owners: ReturnType<typeof factOwners>) {
  const employers = [...new Set(owners.map(o => o.employer).filter(Boolean))] as string[], out: string[] = [];
  const unpaid = unlabeledMention(text);
  if (unpaid) out.push(`it names ${unpaid} without saying it is volunteer work`);
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const named = employers.filter(e => new RegExp(`\\b${e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(sentence));
    const g = grams(sentence); if (!g.size) continue;
    // "In another project, I cut failed loads 31%" when that was Copperfern work: an employer's work called a project.
    if (!named.length && /\b(another|a|one|my|personal|side|separate) project\b/i.test(sentence)) {
      const best = owners.map(o => ({o, n: [...g].filter(x => o.grams.has(x)).length})).sort((a, b) => b.n - a.n)[0];
      if (best && best.n >= 3 && best.o.employer) out.push(`it calls work from ${best.o.employer} a project`);
      continue;
    }
    if (named.length !== 1) continue;
    const best = owners.map(o => ({o, n: [...g].filter(x => o.grams.has(x)).length})).sort((a, b) => b.n - a.n)[0];
    if (best && best.n >= 3 && best.o.employer !== named[0]) out.push(`it says work from ${best.o.owner} was at ${named[0]}`);
  }
  return out;
}

// "I built end-to-end software integrations for vehicle systems at Copperfern" ("Why Acme?"): a
// sentence about your work at an employer may not borrow the posting's words for things your facts never mention.
const stem = (w: string) => w.replace(/(?:ies|es|s)$/, '');
export const wordsOf = (t: string) => new Set(norm(t).split(' ').map(stem));
const LETTER_WORDS = /^(proficien\w*|recent\w*|strong\w*|solid|skills?|abilit\w+|hands|demonstrat\w*|showing|shows|directly|closely|successfully|effectively|ensur\w*|deliver\w*|contribut\w*|support\w*|including|several|multiple|various|current\w*|previous\w*|professional\w*|personal\w*)$/;
export function borrowed(text: string, jd: string, kbWords: Set<string>, owners: ReturnType<typeof factOwners>) {
  const employers = [...new Set(owners.map(o => o.employer).filter(Boolean))] as string[], jdWords = wordsOf(jd), out: string[] = [];
  for (const sentence of text.split(/\n+|(?<=[.!?])\s+/)) {
    const e = employers.find(x => new RegExp(`\\b${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(sentence)); if (!e) continue;
    // Everyday words aren't the posting's claims (sweep: 112 of 272 letters failed on "building", "proficiency" or
    // "recently"): the claim matcher's own filler list, and a few a letter uses about any work.
    const words = [...new Set(norm(sentence).split(' ').filter(w => w.length >= 5 && !/\d/.test(w)))]
      .filter(w => !kbWords.has(stem(w)) && jdWords.has(stem(w)) && !FILLER.has(root(w)) && !LETTER_WORDS.test(w));
    if (words.length) out.push(`it describes your work at ${e} with the posting's words (${words.join(', ')}), which your facts never use`);
  }
  return out;
}

// ---- Each claim about your work rests on one fact of its own (a made-up text-to-speech claim passed on a real
// quote about a data pipeline). A claim is what follows "I built", "we trained", "my work on", "I have experience"…,
// or a bullet that opens with what was done; what you want, and what the company does, aren't claims.
// ponytail: word overlap with a fact, not meaning. It can't prove a claim (a twist on a real fact can pass), and an
// unusual true rewording is refused, so every draft still needs your OK.
const DID = String.raw`(?!need|applied|learned|wanted|hoped|liked|loved|enjoyed|admired|noticed|believed|decided|looked|welcomed|excited|interested)[a-z]+ed|built|led|wrote|ran|made|cut|drove|grew|taught|won|spent|brought|kept|found|set|did|shrank|rebuilt|rewrote|began|spoke`;
const DOES = 'build|design|train|develop|lead|run|write|own|maintain|architect|ship|manage|deploy|operate|research|create|specialize';
const CLAIM = new RegExp([
  String.raw`\b(?:i|we)(?: ve| have| had| also| then| first| later| once| personally| recently| successfully| independently| been)* (?:${DID}|${DOES})\b`,
  String.raw`\b(?:i|we) (?:have|had|bring|offer) (?:\w+ ){0,6}(?:experience|background|expertise|track record)\b`,
  String.raw`\bmy (?:\w+ ){0,2}(?:work|experience|background|research|project|projects|expertise|team)\b`,
  String.raw`\b(?:having|after|by) (?:[a-z]+ed|built|led|written|run|[a-z]+ing)\b`, String.raw`\bi (?:am|m) (?:an? )?(?:\w+ ){1,4}who (?:has |have )?(?:${DID})\b`,
  String.raw`\bi (?:am|m) (?:experienced|skilled|proficient)\b`].join('|'), 'g');
const OPENS = new RegExp(`^(?:${DID})\\b`);
const root = (w: string) => w.length > 4 ? w.replace(/(?:isation|ization|ations?|ions?|ings?|ied|ies|ed|es|s|e)$/, '') : w.replace(/s$/, '');
const FILLER = new Set(`the and for with from into that this these those then than which while when where what who how but not was were been being are has have had our your their its his her
  they them she you all any each every more most over under across through after before during about also both one two three own very well just only later once
  built build building made make making used use using work worked working team design designed develop developed create created help helped led lead run ran wrote write did set
  project production real large scale high new system product company role job year month week day time way kind part result results experience experienced background expertise
  having research career engineer engineering knowledge something thing same such like can could would will may based because since until so it is as at by in of on to or an my we me us`.split(/\s+/).map(root));
const content = (t: string) => [...new Set(norm(t).split(' ').filter(w => w.length > 1 && !/^\d+$/.test(w)).map(root).filter(w => w.length > 1 && !FILLER.has(w)))];
let claimSources: {src: string; employers: string[]; list: {id: string | null; words: Set<string>; nums?: Set<string>}[]} | null = null;
function sources() {
  const files = [kbText('facts.json'), kbText('profile.json'), kbText('profile', 'dossier_profile.md')], src = files.join('\n');
  if (claimSources?.src === src) return claimSources;
  const f = JSON.parse(files[0]), p = JSON.parse(files[1]), words = (x: unknown) => new Set(content(JSON.stringify(x))), nums = (x: unknown) => new Set(JSON.stringify(x).match(/\d+/g) || []);
  const list: {id: string | null; words: Set<string>; nums?: Set<string>}[] = (f.facts as any[]).map(({source: _s, confirmed: _c, skills_added: _a, ...x}) =>
    ({id: x.id as string, words: words([x, f.roles[x.role] || f.projects?.[String(x.role).replace('project:', '')]?.name]), nums: nums(x)}));
  // Your degrees and why you left aren't facts with ids, and neither are your notes, taken a line at a time.
  for (const x of [p.education?.latest, p.education?.previous, p.experience, ...files[2].split('\n').filter(l => norm(l).split(' ').length > 5)]) if (x) list.push({id: null, words: words(x)});
  return (claimSources = {src, list, employers: (Object.values(f.roles) as {employer: string}[]).map(r => content(nameOf(r.employer))[0]).filter(Boolean)});
}
// A claim that names an employer rests on a fact from there, not on a project of yours.
// A fact the model cited is taken first, when it backs the claim.
const backing = (claim: string[], jdWords: Set<string>, cited: string) => sources().list.filter(s => sources().employers.every(e => !claim.includes(e) || s.words.has(e))).map(s => ({id: s.id, hit: claim.filter(w => s.words.has(w)).length, lent: claim.filter(w => !s.words.has(w) && jdWords.has(w)).length}))
  .filter(s => s.hit / claim.length >= 0.5 && s.lent < 2).sort((a, b) => Number(!!b.id && cited.includes(b.id)) - Number(!!a.id && cited.includes(a.id)) || Number(!!b.id) - Number(!!a.id) || b.hit - a.hit || a.lent - b.lent)[0];
// A closing courtesy ("I'd welcome the chance to discuss how my experience… can support X's goals") offers a talk; it
// claims nothing (it failed C-28 on every letter, so no letter could pass however often it was fixed).
const COURTESY = /\b(welcome|appreciate|value) (the |an |any )?(chance|opportunity)\b|\blook(ing)? forward\b|\b(would|d) (love|like|be glad|be happy) to (discuss|talk|speak|chat|connect|meet)\b|\bthank you\b/;
// What you want to do next ("I want to build AI-assisted workflows for agents") isn't a claim about your work, unless
// the same sentence says what you did (such drafts were discarded as unbacked).
const INTENT = /^(i (want|hope|aim|plan|d like|would like|d love|would love) to|i m (drawn|interested|eager|keen|looking forward)|this role (lets|would let) me)\b/;
const DID_WORK = /\b(built|led|designed|created|shipped|cut|reduced|engineered|developed|implemented|wrote|launched|migrated|automated|trained)\b/;
function claimsIn(text: string, jd: string, cited = '') {
  const jdWords = new Set(content(jd)), out: {text: string; fact: string | null; backed: boolean; near?: string | null}[] = [];
  for (const line of text.split(/\n+|(?<=[.!?])\s+/)) {
    const t = norm(line), starts = COURTESY.test(t) || INTENT.test(t) && !DID_WORK.test(t) ? [] : [...t.matchAll(CLAIM)].map(m => m.index!);
    if (/^\s*[-•*]/.test(line) && OPENS.test(t) && !starts.includes(0)) starts.unshift(0);
    const spans = starts.map((at, i) => t.slice(!i && at < 40 ? 0 : at, starts[i + 1] ?? t.length)
      // What your work is compared with belongs to the company ("…, which is the same work your team does").
      .replace(/(?<=.) (and|but|so) (i|we|your)\b.*/, '') // another clause, with a claim of its own or none
      // A tail that comments on the claim (", demonstrating my ability to…", ", which shows my proficiency in…") is not a
      // claim of its own (sweep: it failed true results letter after letter). Skills it names are still checked (C-02).
      .replace(/ (demonstrating|showing|highlighting|reflecting|proving|underscoring|illustrating) (my|how|that|the)\b.*| which (shows|demonstrates|highlights|reflects|proves) .*/, '')
      .replace(/\b(which|that) (is|are|matches|fits|maps)\b.*|\b(the same|similar to|just like)\b.*|\b(is|are) (what|why|exactly) (your|the|this)\b.*/, ''));
    for (const span of spans) {
      let words = content(span); if (words.length < 2) words = content(t);
      if (words.length < 2) continue;
      // Two or more numbers that all come from one fact, with its words mostly there, are that fact's result told in
      // other words (sweep: "reduced failed loads by 31% across 9 Airflow workflows…" was refused).
      const said = [...new Set(span.match(/\d+/g) || [])];
      const by = backing(words, jdWords, cited) || (said.length >= 2 ? sources().list.find(s => s.id && s.nums && said.every(d => s.nums!.has(d))
        && words.filter(w => s.words.has(w)).length / words.length >= 0.35 && sources().employers.every(e => !words.includes(e) || s.words.has(e))) : undefined);
      out.push({text: line.trim(), fact: by?.id ?? null, backed: !!by, near: by ? null : nearest(words)});
    }
  }
  return out;
}
export const unbackedClaims = (text: string, jd = '') => [...new Set(claimsIn(text, jd).filter(c => !c.backed).map(c => c.text))];
// The fact a refused claim is closest to, in its recorded wording (the message said "use the recorded wording"
// without showing it, so a near-true paraphrase was edited again and again).
function nearest(claim: string[]) {
  const best = sources().list.filter(s => s.id).map(s => ({id: s.id!, hit: claim.filter(w => s.words.has(w)).length})).sort((a, b) => b.hit - a.hit)[0];
  if (!best || best.hit / claim.length < 0.35) return null;
  const f = (JSON.parse(kbText('facts.json')).facts as any[]).find(x => x.id === best.id), b = f?.bullets?.[0];
  return b ? String(b.text || b).replace(/\\textbf\{([^}]*)\}/g, '$1').replace(/\\([%&$#_])/g, '$1') : null;
}
export const unbackedWithNearest = (text: string, jd = '') => {
  const seen = new Set<string>();
  return claimsIn(text, jd).filter(c => !c.backed && !seen.has(c.text) && seen.add(c.text)).map(c => ({text: c.text, near: c.near ?? null}));
};

// Words that claim more than a fact can show ("extensively", "expert"): the result says it better.
export const OVERCLAIM = /\b(extensive(ly)?|expert(ise|ly)?|mastered|mastery|world[- ]class|deep (knowledge|expertise|experience)|highly (skilled|proficient)|proficient in (all|every)|seasoned|veteran|guru|ninja|rockstar|unparalleled|best[- ]in[- ]class)\b/gi;
// Tools and team rituals the skill dictionary doesn't know, which drafts like to invent ("we used Jira, daily standups").
// Named in a draft, they must be in your KB.
const UNTRACKED = /\b(jira|asana|trello|linear app|clickup|monday\.com|azure devops|confluence|notion|youtrack|basecamp|rally|shortcut app|daily stand-?ups?|stand-?up meetings?|stand-?ups?|sprint planning|sprint reviews?|sprints?|retrospectives?|retros|scrum master|scrum|kanban|story points|backlog grooming|kanban boards?)\b/gi;
// Company descriptions may name the posting's skills without claiming the candidate has them.
function skillClaims(text: string, jdSkills: Set<string>, company = '') {
  const named = norm(company);
  const subject = new RegExp(`^(?:${named ? `${named}(?: s)?|` : ''}your|the company(?: s)?)\\b`);
  const unsupported = new Set<string>();
  for (const part of text.split(/\n+|(?<=[.!?;])\s+|,?\s+\b(?:and|but|while)\s+(?=(?:I|we|my|our)\b)|,\s*(?=(?:I|we|my|our)\b)/i)) {
    const t = norm(part);
    const description = t.replace(/^(?:i m (?:drawn|interested|eager|keen|excited) (?:to|in|about|by)|i admire|what excites me (?:is|about)) /, '');
    const personal = description.replace(/\b(?:interests?|attracts?|excites?) me\b/g, '');
    const companyWork = subject.test(description) && !/\b(i|we|me|my|our|mine|ours)\b/.test(personal);
    for (const skill of skillsIn(part) as Set<string>) if (!companyWork || !jdSkills.has(skill)) unsupported.add(skill);
  }
  return unsupported;
}
export function reviewDraft(text: string, ctx: {known: Set<string>; backed: Set<string>; jdSkills: Set<string>; company?: string; owners?: ReturnType<typeof factOwners>; kb?: string; jd?: string; kbWords?: Set<string>; claims?: boolean}) {
  const facts: string[] = [...(ctx.owners ? misattributed(text, ctx.owners) : []), ...(ctx.jd && ctx.kbWords && ctx.owners ? borrowed(text, ctx.jd, ctx.kbWords, ctx.owners) : [])], style: string[] = [];
  if (ctx.claims) for (const c of unbackedWithNearest(text, ctx.jd)) facts.push(`no fact of yours backs "${c.text.slice(0, 120)}"${c.near ? `. Your closest fact says: "${c.near}"` : ''}`);
  if (ctx.kb) { const kb = ctx.kb, missing = [...new Set((text.match(UNTRACKED) || []).map(x => x.toLowerCase()))].filter(x => !kb.includes(norm(x).replace(/s$/, '')));
    if (missing.length) facts.push(`it names ${missing.join(', ')}, which your facts never mention`); }
  const made = (norm(text).match(/\d+/g) || []).filter(d => !ctx.known.has(d));
  if (made.length) facts.push(`it uses numbers your facts don't have (${[...new Set(made)].join(', ')})`);
  const unproven = [...skillClaims(text, ctx.jdSkills, ctx.company)].filter(t => !ctx.backed.has(t));
  if (unproven.length) facts.push(`it names skills your facts show no exposure to (${unproven.join(', ')})`);
  const over = [...new Set((text.match(OVERCLAIM) || []).map(x => x.toLowerCase()))]; if (over.length) facts.push(`it overclaims (${over.join(', ')}): say what you did and its result instead`);
  const words = text.trim().split(/\s+/).length; if (words > 110) style.push(`too long (${words} words; keep it under 90)`);
  const cl = [...new Set((text.match(CLICHES) || []).map(x => x.toLowerCase()))]; if (cl.length) style.push(`stock phrases: ${cl.join(', ')}`);
  if (/^(i am|i'm) (writing|applying|interested)/i.test(text.trim())) style.push('opens by restating the question');
  const stock = text.match(/\b(this (matters|is relevant|is important) for|this (shows|demonstrates|highlights|directly ties)|i know how to|i believe|i would love to|makes me a (great|strong) fit)\b/gi); if (stock) style.push(`template wording: ${[...new Set(stock.map(x => x.toLowerCase()))].join(', ')}`);
  return {facts, style};
}

// Written answers: short, in your voice, from the facts that fit this job. Each draft is checked; one that fails is
// rewritten once with the problems named. A draft with unbacked facts is never shown; one still off in tone is
// shown with what to fix. Every draft needs your OK.
async function writeAnswers(rows: Resolved[], asks: {id: string; question: string; maxLength?: number}[], job: {company?: string; title?: string; description?: string}, ollama: string, model: string, interactive: boolean) {
  const facts = job.description ? topFacts(job.description) : [];
  const factText = facts.map(f => `- [${f.id}] ${f.text}`).join('\n'), jd = (job.description || '').slice(0, 3000);
  const kbAll = [kbText('profile.json'), kbText('profile', 'dossier_profile.md'), factText].join('\n\n');
  const flat = norm(kbAll), ctx = {known: new Set(norm(`${kbAll} ${jd}`).match(/\d+/g) || []), backed: factBacked(), jdSkills: skillsIn(jd) as Set<string>, owners: factOwners(), kb: flat,
    jd, company: job.company, claims: true, kbWords: wordsOf(`${kbAll} ${kbText('facts.json')}`)};
  const rules = [
    `You write short answers to job application questions for the candidate in the KNOWLEDGE BASE, applying to ${job.title || 'a role'} at ${job.company || 'a company'}.`,
    'Write in plain words, in first person. Use 2 to 4 sentences and 40 to 90 words unless the question has a smaller maxLength in characters. A maxLength is binding. When the question asks for N bullet points, give exactly N lines, each starting with "- ", each a different fact with its result, under 30 words a line.',
    'You are the candidate\'s advocate: the goal is to get them the interview. Choose the most impressive fact that fits what this JOB DESCRIPTION asks for, with its number, and state it with confidence (no hedging like "I helped" when the fact says they built it).',
    'Lead with one concrete thing the candidate did (from FACTS or the KNOWLEDGE BASE) and what came of it. Then tie it to one specific thing the JOB DESCRIPTION asks for, in plain words (never "This matters for…", "This shows…", "This demonstrates…", "I know how to…" or "I believe…").',
    'For a "why are you leaving / why a change" question, give the reason the KNOWLEDGE BASE states (experience.whyLeft), then what you want next; never speak badly of an employer.',
    'Use a different fact for each question. For a "why us / why this role" question, open with the specific thing in the JOB DESCRIPTION that draws the candidate, then the fact that fits it.',
    'No greeting, no restating the question, no buzzwords (passionate, excited, leverage, align, innovative, dynamic, cutting-edge, seamless, impactful, robust, journey), no em dashes.',
    'Only claims the FACTS or KNOWLEDGE BASE state: never invent numbers, employers, tools or results. Anything about the company comes only from the JOB DESCRIPTION.',
    'When a question asks which tool, language, framework or process you used, name only ones the FACTS or KNOWLEDGE BASE tie to that same work; if they name none, say so plainly instead of naming something else. A yes/no part gets yes or no first, and only from what the facts show.',
    '"evidence" is an exact quote (5-15 words) from the FACTS or KNOWLEDGE BASE that the answer rests on, or the [ids] of the FACTS it rests on.',
    'A vague prompt ("Candidate note", "Additional information", "Anything else?", "Cover letter") gets a short note: why this role interests the candidate, from the JOB DESCRIPTION, and the fact that best fits it.',
    'Every question about the candidate\'s interest, fit or experience can be answered from the FACTS and the JOB DESCRIPTION. Use null only when it asks for a specific fact (a name, date, number, document, opinion) the KNOWLEDGE BASE does not contain.',
    'Return JSON: {"answers":[{"id":"...","answer":"...","evidence":"..."}]}.',
  ];
  const kbGrams = grams(kbAll), jdGrams = grams(jd);
  const ask = async (qs: object[], extra: string[] = []) => (await ollamaJson(ollama, model, jobPrompt(job, [`FACTS THAT FIT THIS JOB:\n${factText}`, ...rules, ...extra, `QUESTIONS: ${JSON.stringify(qs)}`]), 'answers'))?.answers || [];
  // The model sometimes leaves its fact ids in the answer ("… scan times in UTC. [copperfern.late-scan]"): never on a form.
  const IDS = /\s*\[[a-z][\w-]*\.[\w.-]+\](?:\s*,\s*\[[a-z][\w-]*\.[\w.-]+\])*/gi;
  // Over the box's limit: keep the whole sentences that fit rather than discard it (a one-line box's 200 characters:
  // good drafts of three sentences were thrown away after both rewrites). Fewer sentences never adds a claim.
  const fit = (id: string, t: string) => { const lim = asks.find(q => q.id === id)?.maxLength; if (!lim || t.length <= lim) return t;
    let out = ''; for (const x of t.split(/(?<=[.!?])\s+/)) { const next = out ? `${out} ${x}` : x; if (next.length > lim) break; out = next; } return out || t; };
  const clean = (list: any[]) => list.map(a => a?.answer ? {...a, answer: fit(a.id, String(a.answer).replace(IDS, '').trim())} : a);
  let drafts: any[]; try { drafts = clean(await ask(asks)).filter(a => asks.some(q=>q.id===a?.id)); } catch (error) {
    const reason = String(error);
    const note = /queue|busy|capacity/i.test(reason) ? 'Model queue busy. Try again shortly.'
      : /timeout|timed out|abort/i.test(reason) ? 'Ollama timed out. Try again.'
      : /fetch failed|refused|offline|connect/i.test(reason) ? 'No AI model is running. Write this one yourself, or set one up under Settings → Setup.'
      : 'The model returned an unreadable response. Try again.';
    for (const r of rows) if (asks.some(q => q.id === r.id)) r.note = note;
    return;
  }
  for (const q of asks) if (!drafts.some(a => a?.id===q.id && a.answer)) {
    const row = rows.find(r=>r.id===q.id);
    if (row) row.note = 'The model returned no answer for this question. Add the missing fact or write it yourself.';
  }
  // The quote shows what the draft rests on: your KB, or for "Why X?" only the job description (then flagged).
  const check = (a: any) => {
    if (!a?.answer) return null;
    const answer = String(a.answer).trim();
    const limit = asks.find(question=>question.id===a.id)?.maxLength;
    const review = reviewDraft(answer, ctx), own = [...new Set(claimsIn(answer, jd, String(a.evidence || '')).map(c => c.fact).filter(Boolean))] as string[];
    if (limit !== undefined && answer.length > limit) review.facts.push(`the answer exceeds the employer’s ${limit}-character limit`);
    // The model often cites facts by id ("[copperfern.late-scan], …") or names the wrong one rather than quoting, so the
    // answer's own wording counts too: most of its bullets or sentences (60%, as quoted() asks of a quote) use your
    // knowledge base's words (a three-bullet answer and a "why are you leaving" one were discarded that way).
    // Numbers, skills and employers are still checked one by one by reviewDraft.
    const ev = String(a.evidence || ''), cited = facts.filter(f => ev.includes(f.id));
    const parts = answer.split(/\n+|(?<=[.!?])\s+/).filter(x => norm(x).split(' ').length >= 6);
    // A sentence also rests on your facts when it names skills they back ("I use Claude and Ollama for …": reviewDraft
    // already refused any it doesn't), and on the posting when it uses the posting's words ("why us").
    const mine = (x: string) => [...grams(x)].filter(g => kbGrams.has(g)).length >= 2 || [...skillsIn(x) as Set<string>].some(t => ctx.backed.has(t));
    const share = (ok: (x: string) => boolean) => parts.length > 0 && parts.filter(ok).length / parts.length >= 0.6;
    const byId = share(mine), withJd = share(x => mine(x) || [...grams(x)].filter(g => jdGrams.has(g)).length >= 2);
    // The ids themselves are in the prompt's fact list, so they never count as a quote.
    const rest = cited.reduce((t, f) => t.split(f.id).join(' '), ev), inKb = quoted(rest, flat);
    // A fact cited by id that the answer really uses (shares wording with it) is what it rests on, however much of the
    // rest is about the company: "Why Acme?" cited its Copperfern fact and used it word for word, but was
    // discarded since 2 of its 3 sentences were about the company.
    const uses = cited.filter(f => [...grams(f.text)].filter(g => grams(answer).has(g)).length >= 2);
    // Some sentence rests on your facts or the posting: kept as a suggestion even when most don't (filler alone never is).
    const grounded = parts.some(x => mine(x) || [...grams(x)].filter(g => jdGrams.has(g)).length >= 2);
    return {...review, grounded, quoted: byId || uses.length > 0 || inKb || withJd || quoted(rest, norm(jd)), fromJd: !byId && !uses.length && !inKb,
      // Only facts it really uses: each claim's own, and a cited one it shares words with.
      cited: [...new Set([...own, ...(byId || uses.length ? cited.filter(f => [...grams(f.text)].some(g => grams(answer).has(g))).map(f => f.id) : [])])]};
  };
  // Two rounds of rewriting: one left a loosely worded fact ("book Google Calendar events through voice") that the second
  // fixes with the fact's own wording, named in the problems.
  // Your pressed Studio draft gets one round, only for a claim your facts don't back (owner: such drafts were
  // discarded with no second try, "I integrated OAuth-secured calendar scheduling… then tuned turn-taking…"). Tone is
  // left as "Still to fix" there, so the button isn't slowed for it.
  for (let round = 0; round < (interactive ? 1 : 2); round++) {
  const redo = drafts.filter(a => { const c = check(a); return c && (c.facts.length || !interactive && (c.style.length || !c.quoted)); });
  if (!redo.length) break;
  try {
    const again = await ask(redo.map(a => { const c = check(a)!; return {...asks.find(q => q.id === a.id), id: a.id, draft: a.answer, fix: [...c.facts, ...c.style, ...(c.quoted ? [] : ['the evidence must be an exact quote from the FACTS or KNOWLEDGE BASE, or the [ids] of the FACTS the answer uses'])]}; }),
      ['Each question below has a draft and what is wrong with it ("fix"). Rewrite the draft fixing every point.']).then(clean);
    for (const b of again) { const i = drafts.findIndex(a => a.id === b.id), c = check(b), was = check(drafts[i]);
      if (i >= 0 && c && c.quoted && c.facts.length + c.style.length <= was!.facts.length + was!.style.length) drafts[i] = b; }
  } catch { break; }
  }
  for (const a of drafts) {
    const r = rows.find(x => x.id === a.id), c = check(a); if (!r || r.status !== 'ask' || !c) continue;
    // A draft whose numbers, skills and employers all check out (c.facts) is kept when one sentence rests on your facts
    // or the posting, even if no quote ties all of it: it is a suggestion you OK, and discarding it left half the drafts
    // empty (owner: "the Studio button can't generate anything"). Filler with nothing of either is still dropped.
    if (!c.facts.length && !c.quoted && !c.grounded) { r.note = "The draft didn't rest on anything in your facts or the job description, so it was discarded. Write it yourself, or add it to your facts."; continue; }
    if (c.facts.length) { r.note = `The draft was discarded: ${c.facts.join('; ')}. Write it yourself, or add it to your facts.`; continue; }
    const claimIds = c.cited; // never the fact a quote happens to be in: the draft's claims may not rest on it
    Object.assign(r, {value: String(a.answer).trim(), source: 'model', status: 'confirm', evidence: a.evidence, claimIds,
      note: `${!c.quoted ? 'Drafted by the model; it quotes none of your facts, so check every claim' : c.fromJd ? 'Drafted from the job description and your facts; its quote is from the job description, so check every claim about you' : claimIds.length ? `Drafted from your facts (${claimIds.join(', ')})` : 'Drafted by the model; it names no fact of yours, so check every claim'}${c.style.length ? `. Still to fix: ${c.style.join('; ')}` : ''}. Edit it, then OK it`});
  }
}

// Universal filling, step 6: a question no rule places ("Surname as on your passport", "Where are you based today?")
// is placed by the model on one of the fields the rules know, or none; the model never answers it. Placed with 90% or
// more, the field's own rule answers it from your KB, sensitive rules included, and it is shown for your OK, never
// filled unseen. The prompt holds only the employer's question and the field names, nothing of yours.
export const CANON: Record<string, string> = {
  full_name: 'Full name', preferred_name: 'Preferred name', first_name: 'First name', last_name: 'Last name', email: 'Email address',
  phone: 'Phone number', linkedin: 'LinkedIn profile', github: 'GitHub profile', website: 'Personal website', city: 'City',
  state: 'State', country: 'Country', postal_code: 'Postal code', address_line: 'Street address', location: 'Current location',
  school: 'School', degree: 'Degree', major: 'Field of study', grad_date: 'Graduation date', gpa: 'GPA',
  current_company: 'Current company', current_title: 'Current title', last_employer: 'Most recent employer', last_title: 'Most recent job title',
  years_experience: 'Years of experience', start_date: 'Earliest start date', salary: 'Desired salary', relocate: 'Are you willing to relocate?',
  onsite: 'Can you work in the office 3 days a week?', remote_pref: 'Remote or hybrid preference', how_heard: 'How did you hear about us?',
  sponsorship: 'Will you now or in the future require sponsorship?', work_auth_now: 'Are you legally authorized to work in the United States?',
  pronouns: 'Pronouns', english: 'English proficiency', timezone: 'Time zone', age_18: 'Are you at least 18 years old?',
  noncompete: 'Are you bound by a non-compete agreement?', referral: 'Were you referred by an employee?',
};
export async function placeQuestions(store: Store, rows: Resolved[], job: {company?: string} = {}, ollama = process.env.OLLAMA_URL || 'http://127.0.0.1:11434', model = process.env.RESUME_MODEL || 'qwen3:14b') {
  const open = rows.filter(r => r.status === 'ask' && !r.slot && !sensitiveQuestion(r) && !aboutOther(r.label, r.id) && r.source !== 'answer' && r.type !== 'file' && !isProse(r.label, r.type || 'text', r.options)
    && !/privacy notice|acknowledg|consent|\bagree\b|certify|attest|signature|terms/i.test(r.label));
  if (!open.length) return rows;
  const prompt = [
    'Each QUESTION is from a job application form. Say which FIELD it asks for, or null when none fits exactly. Do not answer the question.',
    'Only place a question on a field that asks for the same thing (a question about a previous degree, a reference, or someone else is not the candidate\'s own field). Give "confidence" from 0 to 1.',
    'Return JSON: {"places":[{"id":"...","field":"field_name" or null,"confidence":0.0}]}',
    `FIELDS: ${JSON.stringify(Object.fromEntries(Object.entries(CANON)))}`,
    `QUESTIONS: ${JSON.stringify(open.map(r => ({id: r.id, question: r.label, ...(r.options?.length ? {options: r.options.slice(0, 20)} : {})})))}`,
  ].join('\n\n');
  let out: any; try { out = await ollamaJson(ollama, model, prompt, 'answers', true); } catch { return rows; }
  for (const p of out?.places || []) {
    const r = open.find(x => x.id === p?.id), canon = CANON[p?.field]; if (!r || !canon || !(Number(p.confidence) >= 0.9)) continue;
    const [again] = resolve(store, [{id: r.id, label: canon, type: r.type || 'text', required: r.required, options: r.options}], job);
    if (!again?.value) continue;
    // source 'model': a suggestion for your OK, kept with the job's drafts like the model's other suggestions.
    Object.assign(r, {value: again.value, source: 'model', slot: again.slot, sensitive: again.sensitive, eeo: again.eeo, status: 'confirm',
      note: `Read as "${canon}" (the model, ${Math.round(Number(p.confidence) * 100)}% sure)${again.sensitive ? ', a sensitive answer' : ''}: OK it if that's what this asks`});
  }
  return rows;
}

// What the model may answer at all: never sensitive, demographic or export-control questions (whether you are a "U.S.
// person" is citizenship), education picks (they must match the site's list exactly), or anything you sign, confirm or
// consent to ("I confirm that I have read…", "Trust is one of Acme's values. I confirm…", "We use Metaview… to record
// interviews"), or your current employer or title (you have none: it offered the volunteer role).
// a run over 87 forms drafted "I am currently a U.S. Person" and ticked those three.
const SIGNED = /privacy notice|acknowledg|consent|\bagree\b|certify|attest|signature|terms|\bi (hereby )?confirm\b|\bconfirm that\b|\bi have read\b|\brecord(ing|ed|s)?\b.{0,60}\binterview|notetak|note-tak|export (control|compliance)|\bu\.?\s?s\.? person\b|\bitar\b/i;
export const modelMay = (r: {label: string; id?: string; sensitive?: boolean; eeo?: boolean; slot?: string | null; options?: string[]}) =>
  !r.sensitive && !r.eeo && !sensitiveQuestion(r) && !aboutOther(r.label, r.id) && !['how_heard', 'gpa', 'school', 'major', 'degree', 'school_not_listed', 'current_company', 'current_title',
    'relatives', 'applied_before', 'previously_employed', 'current_employee_here', 'near_office', 'employee_id', 'form_language'].includes(r.slot || '')
  && !/^cards? [0-9a-f]{8}\b|\b[0-9a-f]{8}[ -][0-9a-f]{4}[ -][0-9a-f]{4}\b/i.test(r.label) // no words were read, only the field's id: it may be sensitive
  && !/^experience_/.test(r.slot || '') // which job an entry is for is a fact, never a guess
  && !SIGNED.test(r.label) && !SIGNED.test((r.options || []).join(' '));
export async function suggest(rows: Resolved[], fields: Field[], job: {company?: string; title?: string; description?: string}, ollama = process.env.OLLAMA_URL || 'http://127.0.0.1:11434', model = process.env.RESUME_MODEL || 'qwen3:14b', interactive = false) {
  // Never the model's call: education picks (they must match the site's list exactly) and acknowledgements you sign.
  const open = rows.filter(r => r.status === 'ask' && r.source !== 'answer' && modelMay(r));
  if (!open.length) return rows;
  const all = open.map(r => { const f = fields.find(x => x.id === r.id)!; return {id: r.id, question: r.label, type: f.type, options: f.options?.slice(0, 40),
    maxLength: r.maxLength ?? (f.type === 'text' && !f.options?.length ? ONE_LINE : undefined)}; }); // a one-line box gets a one-line answer
  for (const r of open) if (OPINION.test(r.label)) r.note = OPINION_NOTE;
  const written = all.filter(a => isWritten(a.question, a.type, a.options) && !OPINION.test(a.question)), asks = all.filter(a => !isWritten(a.question, a.type, a.options) && !OPINION.test(a.question));
  if (written.length) await writeAnswers(rows, written, job, ollama, model, interactive);
  if (!asks.length) return rows;
  const kbAll = kbForModels();
  const flat = norm(kbAll), known = new Set(norm(kbAll).match(/\d+/g) || []);
  const prompt = jobPrompt({}, [ // the KB only: option picks don't read the posting
    `You fill job application questions for the candidate described in the KNOWLEDGE BASE, applying to ${job.title || 'a role'} at ${job.company || 'a company'}.`,
    'You are the candidate\'s advocate: the goal is to get them the interview. For each question pick the answer that presents them most strongly while staying true to the KNOWLEDGE BASE.',
    'Don\'t undersell. Self-ratings and experience questions are the candidate\'s to present at their best: whenever the knowledge base gives a reasonable basis (a fact, a project, or a listed skill), choose Yes or the higher level. Examples inside an option ("e.g. …") illustrate the level; the candidate needs to match the level, not every example. Never invent employers, degrees, titles or numbers.',
    'Answer a question ONLY if the knowledge base supports an answer. For a question with options, answer with one option exactly as written. For an open text question, write at most 60 words in first person using only facts from the knowledge base.',
    'For every answer give "evidence": a short exact quote (5-15 words) copied from the knowledge base, and "reason": one short sentence to the candidate ("you …") on why this is the strongest true answer. If the knowledge base does not answer it, use null for all three.',
    'Return JSON: {"answers":[{"id":"...","answer":"..." or null,"evidence":"..." or null,"reason":"..." or null}]}',
    `QUESTIONS: ${JSON.stringify(asks)}`,
  ]);
  let out: any;
  try { out = await ollamaJson(ollama, model, prompt, 'answers', true); } catch { return rows; }
  const backed = factBacked();
  for (const a of out?.answers || []) {
    const r = rows.find(x => x.id === a.id); if (!r || r.status !== 'ask' || !a.answer || !a.evidence) continue;
    if (!quoted(a.evidence, flat)) continue; // a quote the KB doesn't contain: discard
    const f = fields.find(x => x.id === r.id)!;
    const v = f.options?.length ? pickOption(a.answer, f.options, r.slot) : String(a.answer).slice(0, 600);
    if (!v) continue;
    if (r.maxLength !== undefined && v.length > r.maxLength) { r.note = `The suggestion exceeded the employer’s ${r.maxLength}-character limit.`; continue; }
    const unpaid = unlabeledMention(v);
    if (unpaid) { r.note = `The suggestion named ${unpaid} without saying it is volunteer work, so it was discarded.`; continue; }
    const madeUp = f.options?.length ? [] : unbackedClaims(v, job.description);
    if (madeUp.length) { r.note = `The suggestion made a claim no fact of yours backs, so it was discarded: "${madeUp[0].slice(0, 120)}"`; continue; }
    const made = (norm(v).match(/\d+/g) || []).filter(d => !known.has(d));
    if (made.length) { r.note = `The suggestion used a number your facts don't have (${made.join(', ')}), so it was discarded.`; continue; }
    // "Yes" to a skill question needs your facts to back it: every skill it names, or one of them when it offers
    // alternatives ("AWS, Azure or GCP").
    const unbacked = /^yes\b/i.test(v) ? unbackedSkills(r.label, backed).missing : [];
    if (unbacked.length) { r.note = `Your facts show no exposure to ${unbacked.join(', ')} (not in a fact or your listed skills), so this isn't a model answer; answer it yourself.`; continue; }
    Object.assign(r, {value: v, source: 'model', status: 'confirm', evidence: a.evidence, note: `${a.reason ? `${String(a.reason).slice(0, 200)} ` : ''}Suggested by the model from your facts; OK it to fill`});
  }
  // A question about years ("at least 1 year of React"): the KB shows the skill, not how long. Never an unflagged Yes.
  for (const r of rows) if (r.source === 'model' && YEARS.test(r.label)) r.note = `Check the years yourself: your facts show the skill, not how long. ${r.note || ''}`.trim();
  return rows;
}

const YEARS = /\b\d+\s*\+?\s*(years?|yrs?)\b/i;
// The skills a question names, and those your facts don't back. One backed skill is enough when the question offers
// alternatives ("AWS, Azure or GCP").
function unbackedSkills(label: string, backed: Set<string>) {
  const named = [...skillsIn(label) as Set<string>], missing = named.filter(t => !backed.has(t));
  return {named, missing: /\bor\b|\//i.test(label) ? (missing.length === named.length ? missing : []) : missing};
}
// A yes/no question about a skill ("Do you have SQL database experience?"): its Yes option when your facts back the
// skills it names. The decision bench (ops/decision-bench.ts) showed every local model getting these wrong while
// your facts settle them. A skill your facts don't show is answered No by skillNo below (your choice).
function skillYes(f: Field, backed: Set<string>) {
  const t = norm(f.label);
  if (!f.options?.length || f.options.length > 3 || !/^(do|have|are|can|is)\b/.test(t) || /\b(not|never|no)\b/.test(t)
    || !/\b(experience|experienced|familiar|used|worked with|proficien\w*|knowledge|comfortable)\b/.test(t)) return null;
  const {named, missing} = unbackedSkills(f.label, backed);
  if (!named.length || missing.length) return null;
  const v = pickOption('Yes', f.options); return v && /^yes\b/.test(norm(v)) ? v : null;
}
