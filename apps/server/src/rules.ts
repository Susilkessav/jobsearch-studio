import type {Store} from './store.ts';

// Every rule that stops a Fill or an Auto-apply run, in one list (owner's decision docs/RULES-FRICTION.md).
// Stop messages are matched here by their words, first match wins, so each stop counts against one rule. Insights shows
// what each rule stopped in the last 7 days; one that stops 10 or more is flagged for the owner to keep or relax.
// context: says how the run was set up (trial mode, a site not yet Tested), never the reason a job is held, so it is
// listed after the real reason and doesn't count as a stop. bug: not a rule at all but something broken; flagged as one to
// fix, not to relax.
export type Rule = {id: string; name: string; protects: string; re: RegExp; context?: true; bug?: true};
export const RULES: Rule[] = [
  {id: 'SIGNIN-PROOF', name: 'Sign-in page not verified', protects: 'an account made on the wrong site', re: /sign-in page could not be verified/i},
  {id: 'FORM-PROOF', name: 'Form not verified for the job', protects: 'an application sent for the wrong job', re: /could not be verified|can't be sure this page|nothing proves|its own job in studio|different posting|another job|did not match this job|isn't this job's exact posting/i},
  {id: 'CAPTCHA', name: 'CAPTCHA on the page', protects: 'bot checks are never solved', re: /captcha/i},
  {id: 'REQUIRED-OPEN', name: 'Required question empty', protects: 'an incomplete application', re: /required (questions?|field\(s\)) (is |are )?still (empty|open)|required open/i},
  {id: 'NEEDS-YOU', name: 'Answer needs your OK', protects: 'sensitive answers are never guessed', re: /needs? your answer|needs? you\b|approved for auto-apply/i},
  {id: 'RESUME', name: 'Approved resume not attached', protects: 'only your approved resume goes out', re: /approved resume|approve the current resume|resume draft/i},
  {id: 'PAGE-DIFFERS', name: 'Page differs from what Studio filled', protects: 'nothing sent that you did not see', re: /not what studio filled|changed since fill/i},
  {id: 'FILL-FAILED', name: 'A field failed to fill', protects: 'an incomplete application', re: /failed to fill/i},
  {id: 'COMPANY-LIMIT', name: 'Company limit', protects: 'too many applications to one employer', re: /company limit/i},
  {id: 'ALREADY-APPLIED', name: 'Already applied', protects: 'applying twice', re: /already applied|same role as/i},
  {id: 'SIGN-IN', name: 'Sign-in Studio cannot do', protects: 'no account made where Studio cannot finish it', re: /sign-in stopped|wants you to sign in|create-account button/i},
  {id: 'BUSY', name: 'Another Fill has this posting', protects: 'two Fills on one form', re: /fill in another tab/i},
  {id: 'NO-FORM', name: 'No form found', protects: 'Studio could not find the form', re: /no supported application form|no application form|no form or sign-in|no apply button/i, bug: true},
  {id: 'NOT-ON-LINKEDIN', name: 'LinkedIn or job-board ad', protects: 'Studio never fills LinkedIn', re: /never fills linkedin|job board's ad/i},
  {id: 'CAREER-SCOPE', name: 'Outside your experience range', protects: 'roles above your level', re: /experience range|stretch/i},
  {id: 'EXTENSION', name: 'Extension or Fill error', protects: 'a bug or an old extension', re: /reload the extension|executescript|frame with id|no tab with id|cannot read properties|must not have more than|ambiguous field identifiers|scan this form again|allow the extension/i, bug: true},
  {id: 'TRIAL', name: 'Trial mode', protects: 'nothing submits until you turn Auto-apply on', re: /trial mode|auto-apply is paused/i, context: true},
  {id: 'NOT-CLEARED', name: 'Run not cleared to Submit', protects: 'a Submit only with a one-time grant', re: /cleared to press submit|clearance|one-time grant/i, context: true},
  {id: 'SITE-NOT-TESTED', name: 'Site not Tested', protects: 'automatic Submit only on trusted sites', re: /isn't tested|is not tested/i, context: true},
  {id: 'AWAITING-CONFIRM', name: 'Earlier submission unconfirmed', protects: 'one unconfirmed submission at a time', re: /awaiting confirmation/i, context: true},
  {id: 'NEXT-PAGE', name: "Next didn't go on", protects: 'pressing Next over and over, or a page filled twice', re: /didn't move to the next step|workday went back to|: the page says /i},
];
export const OTHER: Rule = {id: 'OTHER', name: 'Other', protects: '', re: /$^/};
export const ruleOf = (text: string) => RULES.find(r => r.re.test(text)) || OTHER;

// A stop message holds several reasons joined by "; ". A company limit lists titles "(A; B)", so a ";" inside
// parentheses doesn't split.
export const reasonsOf = (text: string) => text.split(/;\s+(?![^()]*\))/).map(x => x.trim()).filter(Boolean);
// The real reasons first, then how the run was set up: the first one shown is the one to act on.
export const ordered = (reasons: string[]) => [...reasons.filter(x => !ruleOf(x).context), ...reasons.filter(x => ruleOf(x).context)];

// Stops in the last `days` days, per rule: Fills that stopped and Auto-apply runs left for you. Each stop counts once per
// rule, with its 3 newest examples. 10 or more in 7 days is flagged.
export const FLAG = 10;
export function ruleCost(store: Store, now = Date.now(), days = 7) {
  const rows = store.db.prepare(`SELECT job_id, created_at at, coalesce(json_extract(details_json,'$.reason'),'') reason FROM job_events
    WHERE created_at>=? AND (kind='fill_stopped' OR (kind='auto_apply' AND json_extract(details_json,'$.outcome')='left_for_you'))
    ORDER BY created_at DESC`).all(now - days * 86400000) as {job_id: string; at: number; reason: string}[];
  const name = (id: string) => { const j = store.job(id) as {company?: string; title?: string} | undefined; return j ? `${j.company} · ${j.title}` : 'a job no longer in Studio'; };
  const by = new Map<string, {rule: Rule; stops: number; jobs: Set<string>; examples: {job: string; reason: string; at: number}[]}>();
  for (const r of rows) for (const rule of new Set(reasonsOf(r.reason).map(ruleOf).filter(x => !x.context))) {
    const b = by.get(rule.id) || {rule, stops: 0, jobs: new Set<string>(), examples: []};
    b.stops++; b.jobs.add(r.job_id);
    if (b.examples.length < 3) b.examples.push({job: name(r.job_id), reason: reasonsOf(r.reason).find(x => ruleOf(x) === rule) || r.reason, at: r.at});
    by.set(rule.id, b);
  }
  return {days, flag: FLAG, rules: [...by.values()].sort((a, b) => b.stops - a.stops).map(b => ({id: b.rule.id, name: b.rule.name, protects: b.rule.protects,
    stops: b.stops, jobs: b.jobs.size, bug: !!b.rule.bug, flagged: b.stops >= FLAG && b.rule.id !== OTHER.id, examples: b.examples}))};
}
