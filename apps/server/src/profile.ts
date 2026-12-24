// Step 9: your work history and education as one JSON Resume–shaped profile, built only from facts.json and
// profile.json (never model-written). A role's summary is the bullets of the resume linked to this job, found by
// each \item's fact tag (% f:<id> -> fact.role), so the form says exactly what the uploaded PDF says.
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Store} from './store.ts';
import {KB, kbJson, ROOT, roleTitle} from './studio.ts';
import {whole} from './person.ts';
import {degreeNames, norm} from './answers.ts';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "Jul 2024 -- Apr 2025" / "August 2023" -> {start: '2024-07', end: '2025-04'}; "Present" -> no end (current).
export function monthOf(s: string) {
  const m = /([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/.exec(s || ''); if (!m) return null;
  const i = MONTHS.indexOf(m[1].toLowerCase()); return i < 0 ? null : `${m[2]}-${String(i + 1).padStart(2, '0')}`;
}
const range = (s: string) => { const [a, b = ''] = s.split(/\s+(?:--|–|—|-)\s+/); return {start: monthOf(a), end: /present|current/i.test(b) ? null : monthOf(b)}; };
export const plain = (s: string) => s.replace(/(?<!\\)%.*$/, '').replace(/\\%/g, '%').replace(/\\&/g, '&').replace(/\\_/g, '_').replace(/\\[a-zA-Z]+\{([^}]*)\}/g, '$1').replace(/\\[a-zA-Z]+/g, ' ').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();

export type WorkEntry = {key: string; company: string; title: string; location: string; start: string | null; end: string | null; current: boolean; summary: string; locationChoice?: string};
export type EduEntry = {key: string; institution: string; degree: string; degreeLevel: string; area: string; location: string | null; start: string | null; end: string | null; gpa: string | null; areaChoice?: string; locationChoice?: string; degreeNames?: string[]; degreeChoices?: string[]; areaChoices?: string[]; institutionChoices?: string[]};

// The TeX the job's application uses: the linked (approved) resume, else the job's draft.
export function resumeTex(store: Store, jobId?: string) {
  if (!jobId) return null;
  const a = store.db.prepare('SELECT path FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL ORDER BY approved_at DESC LIMIT 1').get(jobId) as any;
  if (a && existsSync(join(ROOT, a.path, 'main.tex'))) return readFileSync(join(ROOT, a.path, 'main.tex'), 'utf8');
  const d = store.db.prepare("SELECT json_extract(details_json,'$.dir') dir FROM job_events WHERE job_id=? AND kind='resume_drafted' ORDER BY created_at DESC LIMIT 1").get(jobId) as any;
  return d?.dir && existsSync(join(ROOT, d.dir, 'main.tex')) ? readFileSync(join(ROOT, d.dir, 'main.tex'), 'utf8') : null;
}

// The resume's bullets in order, each with the first fact it came from (`% f:<id>` at the end of its \item line).
export const resumeBullets = (tex: string | null) =>
  [...(tex || '').matchAll(/^\s*\\item\s+(.*?)\s*%\s*f:\s*([\w.,-]+)/gm)].map(m => ({text: plain(m[1]), fact: m[2].split(',')[0].trim()}));

// A value the site's fixed list doesn't have (Kula has no "Data Analytics and Policy" or your town): what you chose
// to search for instead, saved once from the side panel under this question.
export const choiceLabel = (value: string) => `Site list choice for ${value}`;
const choiceOf = (store: Store, value: string | null) => value ? (store.db.prepare('SELECT answer_text FROM profile_answers WHERE question_key=? AND confirmed=1').get(norm(choiceLabel(value))) as any)?.answer_text || undefined : undefined;
// Every pick you made for a value, oldest first. Each list is an employer's own, so a pick never replaces the one before:
// the next pick is saved under the last (Site list choice for "Master of Science" → "Master of Science (M.S)" → …)
// and all of them stay acceptable on the next site.
export const choicesOf = (store: Store, value: string | null) => {
  const out: string[] = [];
  for (let v = value, c = choiceOf(store, v); c && c !== value && !out.includes(c) && out.length < 8; v = c, c = choiceOf(store, v)) out.push(c);
  return out;
};

export function buildProfile(store: Store, jobId?: string) {
  const facts = kbJson('facts.json'), p = kbJson('profile.json');
  const roleOf = new Map<string, string>(facts.facts.map((f: any) => [f.id, f.role]));
  // Bullets per role from the linked resume, in its order; each \item's first fact tag names the role.
  const fromResume = new Map<string, string[]>();
  for (const b of resumeBullets(resumeTex(store, jobId))) {
    const role = roleOf.get(b.fact); if (!role) continue;
    fromResume.set(role, [...(fromResume.get(role) || []), b.text]);
  }
  const work: WorkEntry[] = Object.entries(facts.roles as Record<string, any>).map(([key, r]) => {
    const {start, end} = range(r.dates);
    const bullets = fromResume.get(key) || facts.facts.filter((f: any) => f.role === key).flatMap((f: any) => (f.bullets || []).map((b: any) => plain(b.text || b))).slice(0, 4);
    return {key, company: r.employer, title: roleTitle(r), location: r.location, start, end, current: end === null, summary: bullets.map((b: string) => `• ${b}`).join('\n'), locationChoice: choiceOf(store, r.location)};
  }).sort((a, b) => String(b.start).localeCompare(String(a.start)));
  const education: EduEntry[] = (['latest', 'previous'] as const).filter(k => p.education[k]?.school).map(k => {
    const e = p.education[k];
    return {key: k, institution: e.school, degree: e.degree || '', degreeLevel: e.degreeLevel || '', area: e.major || '', location: e.location ?? null, start: monthOf(e.start), end: monthOf(e.end), gpa: e.gpa ?? null, areaChoice: choiceOf(store, e.major), degreeChoice: choiceOf(store, e.degree), institutionChoice: choiceOf(store, e.school),
      degreeNames: degreeNames(e.degree || '', e.degreeLevel || ''), degreeChoices: choicesOf(store, e.degree), areaChoices: choicesOf(store, e.major), institutionChoices: choicesOf(store, e.school), locationChoice: choiceOf(store, e.location ?? null)};
  });
  return {work, education, source: fromResume.size ? 'linked resume' : 'facts'};
}

// "Complete your profile": the profile.json values forms ask for most, editable in the studio (Answers). A value set
// here is what the KB answers; sensitive ones (preferences, EEO) still wait for your OK on each form.
export const BLANKS: {path: string; label: string; options?: string[]}[] = [
  {path: 'name.preferred', label: 'Preferred first name'},
  {path: 'experience.currentlyEmployed', label: 'Currently employed?', options: ['Yes', 'No']},
  {path: 'experience.yearsProfessional', label: 'Years of professional experience'},
  {path: 'location.street', label: 'Street address (Address Line 1)'},
  {path: 'location.street2', label: 'Apartment / unit (Address Line 2)'},
  {path: 'location.postalCode', label: 'ZIP code'},
  {path: 'education.latest.gpa', label: "GPA, master's"},
  {path: 'education.previous.gpa', label: "GPA, bachelor's"},
  {path: 'preferences.startDate', label: 'Earliest start date ("2 weeks" = 2 weeks from the day you fill the form)'},
  {path: 'preferences.willingToRelocate', label: 'Willing to relocate?', options: ['Yes', 'No']},
  {path: 'preferences.remotePreference', label: 'Work arrangement', options: ['Remote', 'Hybrid', 'Onsite', 'Any']},
  {path: 'preferences.salaryExpectation', label: 'Salary expectation'},
  {path: 'preferences.howHeard', label: 'How did you hear about us (default)'},
  ...(['gender', 'pronouns', 'race', 'hispanicLatino', 'veteran', 'disability'] as const).map(k => ({path: `eeo.${k}`, label: `EEO: ${({hispanicLatino: 'Hispanic or Latino'} as any)[k] || k}`})),
];
const at = (o: any, path: string) => path.split('.').reduce((x, k) => x?.[k], o);
export function profileBlanks() {
  const p = kbJson('profile.json');
  return BLANKS.filter(b => at(p, b.path.split('.').slice(0, -1).join('.')) !== undefined).map(b => ({...b, value: at(p, b.path) ?? null}));
}
export function setProfileBlank(path: string, value: string | null, baseValue?:string|null) {
  if (!BLANKS.some(b => b.path === path)) throw Object.assign(new Error('Not an editable profile field.'), {statusCode: 400});
  const file = join(KB, 'profile.json'), p = whole(JSON.parse(readFileSync(file, 'utf8'))), keys = path.split('.'), last = keys.pop()!;
  const parent = at(p, keys.join('.')); if (!parent) throw Object.assign(new Error('That part of the profile is missing.'), {statusCode: 400});
  if(baseValue!==undefined && (parent[last]??null)!==baseValue)throw Object.assign(new Error('This profile value changed in another session. Reload before saving.'),{statusCode:409});
  parent[last] = value?.trim() ? value.trim() : null;
  writeFileSync(file, JSON.stringify(p, null, 2) + '\n');
  return profileBlanks();
}
