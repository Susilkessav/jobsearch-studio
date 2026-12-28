// The setup page (#setup): from an empty Studio to a checked résumé without opening a file. It writes the same files a
// technical person edits by hand (data/kb/entries, profile.json), so both ways work side by side. What your résumé said
// is only a proposal, kept in setup.json, until you save it as true.
import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir, totalmem, tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';
import type {Store} from './store.ts';
import {KB, kbJson, ROOT} from './studio.ts';
import {me} from './person.ts';
import {plain} from './profile.ts';
import {resolve as onForm} from './answers.ts';
import {STATES} from './resolve.ts';
import {alongside} from './model-queue.ts';
import {deps as models, KEY_SERVICE, modelSettings} from './models.ts';
import {keepOwn, ownResume} from './own-resume.ts';
import {readResume, skillNamed, understood, type Cert, type JobEntry, type Line, type ProjectEntry, type Read, type School} from './read-resume.ts';

const run = promisify(execFile), requireCjs = createRequire(import.meta.url);
const {texEsc} = requireCjs('../../../resume/kb/where.js') as {texEsc: (s: string) => string};
const {build} = requireCjs('../../../resume/kb/build.js') as {build: (kb: string) => any};
const {skillsIn, withImplied} = requireCjs('../../../resume/kb/skill_dict.js') as {skillsIn: (t: string) => Set<string>; withImplied: (t: Iterable<string>) => Set<string>};
const fail = (msg: string, statusCode = 400): never => { throw Object.assign(new Error(msg), {statusCode}); };
const put = (f: string, v: unknown) => { writeFileSync(f + '.tmp', JSON.stringify(v, null, 2) + '\n', {mode: 0o600}); renameSync(f + '.tmp', f); };
const read = (f: string, none: any) => existsSync(join(KB, f)) ? JSON.parse(readFileSync(join(KB, f), 'utf8')) : none;

// ---- your facts, as the page edits them
export type Facts = {jobs: JobEntry[]; projects: ProjectEntry[]; education: School[]; certifications: Cert[]; skills: string[]; unknown?: string[]};
const FROM = 'Your résumé'; // the source of a fact setup wrote; one you wrote by hand keeps its own words when a line changes
const lineText = (b: any) => plain(String(b.text || b));
export const factsVersion = () => createHash('sha256').update(readFileSync(join(KB, 'facts.json'))).digest('hex');
export function currentFacts(): Facts {
  const shared = read('entries/_shared.json', {order: []}), list = shared.order.map((key: string) => ({key, ...read(`entries/${key}.json`, {})}));
  const linesOf = (e: any): Line[] => (e.items || []).flatMap((it: any) => (it.approved_lines || []).map((b: any, i: number) => ({id: `${it.id}#${i}`, text: lineText(b),
    ...(i ? {} : {problem: it.problem || '', my_part: it.my_part || '', measured: it.measured || ''})})));
  return {jobs: list.filter((e: any) => e.kind === 'role').map((e: any) => ({key: e.key, employer: e.entry.employer, title: e.entry.title, dates: e.entry.dates || '', location: e.entry.location || '', volunteer: !!e.entry.volunteer, lines: linesOf(e)})),
    projects: list.filter((e: any) => e.kind === 'project').map((e: any) => ({key: e.key, name: e.entry.name, dates: e.entry.dates || '', repo: e.entry.repo || '', lines: linesOf(e)})),
    education: shared.education || [], certifications: shared.certifications || [], skills: shared.skills_only?.terms || [], unknown: shared.skills_only?.phrases || []};
}
const same = (a = '', b = '') => a.toLowerCase().replace(/[^a-z0-9]+/g, '') === b.toLowerCase().replace(/[^a-z0-9]+/g, '');
// A second résumé, or one read again, adds what is new and never drops or doubles what is there.
export function merge(base: Facts, r: Facts): Facts {
  const lines = (a: Line[], b: Line[]) => [...a, ...b.filter(x => !a.some(y => same(x.text, y.text)))];
  const into = <T extends {lines: Line[]}>(a: T[], b: T[], eq: (x: T, y: T) => boolean) => { const out = a.map(x => ({...x}));
    for (const y of b) { const x = out.find(o => eq(o, y)); if (x) x.lines = lines(x.lines, y.lines); else out.push(y); } return out; };
  const add = <T,>(a: T[], b: T[], eq: (x: T, y: T) => boolean) => [...a, ...b.filter(y => !a.some(x => eq(x, y)))];
  return {jobs: into(base.jobs, r.jobs, (x, y) => same(x.employer, y.employer) && same(x.title, y.title)), projects: into(base.projects, r.projects, (x, y) => same(x.name, y.name)),
    education: add(base.education, r.education, (x, y) => same(x.school, y.school) && same(x.degree, y.degree)), certifications: add(base.certifications, r.certifications, (x, y) => same(x.name, y.name)),
    skills: [...new Set([...base.skills, ...r.skills])], unknown: [...new Set([...(base.unknown || []), ...(r.unknown || [])])]};
}
// The numbers in a line, each with the words around it, as the checks compare them (T-04).
const numbersIn = (t: string) => [...t.matchAll(/(?<![A-Za-z0-9.:_-])\$?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|[mk]\+|\+|ms|hz|s|x))?(?![A-Za-z0-9])/gi)].map(m => ({value: m[0].replace('$', ''), of: t.slice(Math.max(0, m.index - 40), m.index + 60)}));
const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'entry';

export function saveFacts(f: Facts) {
  const dir = join(KB, 'entries'), shared = read('entries/_shared.json', {order: []}), was = new Map<string, any>(shared.order.map((k: string) => [k, read(`entries/${k}.json`, null)]).filter((x: any) => x[1]));
  const named = new Set([...f.jobs, ...f.projects].map(e => e.key).filter(Boolean)), used = new Set<string>(), files = new Map<string, any>();
  const keyFor = (key: string | undefined, name: string, kind: string) => { if (key && was.get(key)?.kind === kind && !used.has(key)) { used.add(key); return key; }
    let k = slug(name); for (let i = 2; used.has(k) || was.has(k) || named.has(k); i++) k = `${slug(name)}-${i}`; used.add(k); return k; };
  const ids = new Set<string>([...was.values()].flatMap(e => (e.items || []).map((i: any) => i.id)));
  const items = (key: string, lines: Line[]) => {
    const old = new Map<string, any>((was.get(key)?.items || []).map((i: any) => [i.id, i])), out = new Map<string, any>();
    for (const l of lines) {
      const text = l.text.replace(/\s+/g, ' ').trim(); if (!text) continue;
      const [id, at] = (l.id || '').split('#'), it = old.get(id), before = it?.approved_lines?.[Number(at)], kept = before && lineText(before) === text;
      const tex = kept ? before : before?.text ? {...before, text: texEsc(text)} : texEsc(text);
      const notes = Object.fromEntries((['problem', 'my_part', 'measured'] as const).filter(k => l[k] !== undefined).map(k => [k, l[k]!.trim() || undefined]));
      if (it) {
        const now = out.get(id) || out.set(id, {...it, approved_lines: []}).get(id);
        now.approved_lines.push(tex); Object.assign(now, notes);
        if (!kept) {
          // Your own notes stay as you wrote them; the new wording is added, since you just said it is true.
          now.how = it.source === FROM ? text : `${now.how} ${text}`;
          now.numbers = [...(it.source === FROM ? [] : now.numbers || []), ...numbersIn(text)];
          now.skills = [...new Set([...(it.source === FROM ? [] : now.skills || []), ...skillsIn(text)])];
        }
      } else {
        let n = 1; while (ids.has(`${key}.${n}`)) n++; ids.add(`${key}.${n}`);
        out.set(`${key}.${n}`, {id: `${key}.${n}`, status: 'owner-stated', source: FROM, how: text, why: '', numbers: numbersIn(text), skills: [...skillsIn(text)], hook: [], approved_lines: [tex], ...notes});
      }
    }
    // In the order they were in, new ones last. A fact with no line of its own was never on the page to remove.
    return [...[...old.values()].flatMap(i => out.get(i.id) || ((i.approved_lines || []).length ? [] : [i])), ...[...out.values()].filter(i => !old.has(i.id))];
  };
  for (const j of f.jobs) { const key = keyFor(j.key, j.employer, 'role'), e = was.get(key);
    files.set(key, {...e, kind: 'role', entry: {...e?.entry, employer: j.employer.trim(), title: j.title.trim(), dates: j.dates.trim(), location: j.location.trim(), volunteer: j.volunteer || undefined}, items: items(key, j.lines)}); }
  for (const p of f.projects) { const key = keyFor(p.key, p.name, 'project'), e = was.get(key);
    files.set(key, {...e, kind: 'project', entry: {...(e?.entry || {status: 'ready', subject: [], roles: []}), name: p.name.trim(), dates: p.dates.trim() || undefined, repo: p.repo.trim() || undefined}, items: items(key, p.lines)}); }
  const proven = withImplied([...files.values()].flatMap(e => e.items.flatMap((i: any) => i.skills || []))), said = f.skills.map(s => [s.trim(), skillNamed(s)] as const).filter(([s]) => s);
  const phrases = [...new Set([...said.flatMap(([s, k]) => k ? [] : [s.toLowerCase()]), ...(f.unknown || [])])];
  const next = {...shared, order: [...files.keys()], education: f.education.filter(e => e.school.trim() || e.degree.trim()), certifications: f.certifications.filter(c => c.name.trim()),
    skills_only: {...shared.skills_only, terms: [...new Set(said.flatMap(([, k]) => k && (!proven.has(k) || shared.skills_only?.terms?.includes(k)) ? [k] : []))], ...(phrases.length || shared.skills_only?.phrases ? {phrases} : {})}};
  // Built whole beside the old folder, then swapped in: a failure part-way leaves your facts as they were. The folder it
  // replaces is kept as entries-before until the next save.
  const temp = mkdtempSync(join(KB, '.saving-'));
  try {
    mkdirSync(join(temp, 'entries')); put(join(temp, 'entries/_shared.json'), next);
    for (const [k, e] of files) put(join(temp, 'entries', `${k}.json`), e);
    const facts = build(temp);
    rmSync(join(KB, 'entries-before'), {recursive: true, force: true}); if (existsSync(dir)) renameSync(dir, join(KB, 'entries-before'));
    renameSync(join(temp, 'entries'), dir); put(join(KB, 'facts.json'), facts);
  } finally { rmSync(temp, {recursive: true, force: true}); }
}

// ---- your profile
type Field = {path: string; label: string; options?: string[]; list?: boolean; part: 'you' | 'sensitive' | 'jobs' | 'look'; help?: string};
const YN = ['Yes', 'No'], DECLINE = 'Decline to answer';
export const FAMILIES: Record<string, string> = {data: 'Data engineering and data science', ai: 'AI and machine learning', backend: 'Software and backend engineering', analytics: 'Data analysis and business intelligence'};
// Settings → System: what you said that decides which jobs fit, in words (me(), read by relevantJob and careerOf).
export function looksFor(): [string, string][] {
  const {countries, families, years, needsSponsorship} = me();
  return [['Countries', countries.join(', ')], ['Kinds of work', families ? families.map(f => FAMILIES[f] || f).join(' · ') : 'Every kind'],
    ['Experience', years === null ? 'Not said yet' : `${years} year${years === 1 ? '' : 's'}. Postings asking for much more are held back`],
    ['Visa sponsorship', needsSponsorship === null ? "Not said yet, so it doesn't count for or against a job" : needsSponsorship ? 'You need it. A posting that says no is left out' : "You don't need it, so it doesn't count"]];
}
export const FIELDS: Field[] = [
  ...([['name.first', 'First name'], ['name.last', 'Last name'], ['name.preferred', 'Preferred first name'], ['contact.email', 'Email'], ['contact.phone', 'Phone'],
    ['location.city', 'City'], ['location.state', 'State or region'], ['location.country', 'Country'], ['location.street', 'Street address'], ['location.postalCode', 'ZIP or postal code'],
    ['links.linkedin', 'LinkedIn address'], ['links.github', 'GitHub address'], ['links.website', 'Website'],
    ['education.latest.school', 'Latest school'], ['education.latest.degree', 'Degree'], ['education.latest.major', 'Field of study'], ['education.latest.start', 'Started'], ['education.latest.end', 'Finished or expected'], ['education.latest.gpa', 'GPA'],
    ['education.previous.school', 'School before that'], ['education.previous.degree', 'Its degree'], ['education.previous.major', 'Its field of study'], ['education.previous.start', 'Its start'], ['education.previous.end', 'Its end'],
    ] as const).map(([path, label]) => ({path, label, part: 'you' as const})),
  {path: 'experience.currentlyEmployed', label: 'Working now?', options: YN, part: 'you'},
  {path: 'preferences.startDate', label: 'Earliest start date', part: 'you', help: '“2 weeks” counts from the day a form is filled'},
  {path: 'preferences.willingToRelocate', label: 'Willing to relocate?', options: YN, part: 'you'},
  {path: 'preferences.remotePreference', label: 'Where you’d work', options: ['Remote', 'Hybrid', 'Onsite', 'Any'], part: 'you'},
  {path: 'preferences.salaryExpectation', label: 'Salary you’d ask for', part: 'you'},
  {path: 'preferences.howHeard', label: 'Usual answer to “How did you hear about us?”', part: 'you'},
  {path: 'workAuthorization.authorizedNow', label: 'Allowed to work in the United States now?', options: YN, part: 'sensitive'},
  {path: 'workAuthorization.sponsorshipNowOrFuture', label: 'Will you need a visa sponsored, now or later?', options: YN, part: 'sensitive', help: 'Decides whether Studio reads postings for sponsorship at all'},
  {path: 'jobSearch.usPerson', label: 'US citizen or permanent resident?', options: ['citizen', 'permanent resident', 'no'], part: 'sensitive', help: 'Only for postings that require it'},
  {path: 'jobSearch.clearance', label: 'Do you hold a US security clearance?', options: YN, part: 'sensitive'},
  ...([['gender', 'Gender'], ['pronouns', 'Pronouns'], ['race', 'Race or ethnicity'], ['hispanicLatino', 'Hispanic or Latino?'], ['veteran', 'Veteran status'], ['disability', 'Disability']] as const).map(([k, label]) => ({path: `eeo.${k}`, label, part: 'sensitive' as const, help: k === 'gender' ? `Write “${DECLINE}” if that is your answer` : undefined})),
  {path: 'jobSearch.families', label: 'Kinds of work', options: Object.keys(FAMILIES), list: true, part: 'jobs'},
  {path: 'jobSearch.countries', label: 'Countries', list: true, part: 'jobs', help: 'US and India are read from a city or state too; any other must be named in the posting'},
  {path: 'jobSearch.years', label: 'Years of experience in this work', part: 'jobs', help: 'Postings asking for much more are held back'},
  {path: 'resume.template', label: 'Résumé look', options: ['classic', 'compact', 'roomy'], part: 'look'},
];
const at = (o: any, path: string) => path.split('.').reduce((x, k) => x?.[k], o);
const level = (d: string) => /ph\.?\s?d|doctor/i.test(d) ? 'Doctorate' : /master|\bmba\b|^m\.?\s?(s|a|sc|eng|tech|ed)\b/i.test(d) ? "Master's" : /bachelor|^b\.?\s?(s|a|sc|eng|e|tech|com|ba|a\.?sc)\b/i.test(d) ? "Bachelor's" : /associate|^a\.?\s?(s|a|as)\b/i.test(d) ? "Associate's" : /high school|\bged\b/i.test(d) ? 'High School' : null;
const cap = (s: string) => s.replace(/(^|\s)\w/g, c => c.toUpperCase()).replace(' Of ', ' of ');
// The parts of the profile that follow from what you typed, so you are never asked twice.
function derive(p: any) {
  p.name.full = [p.name.first, p.name.last].filter(Boolean).join(' ') || null;
  const s = String(p.location.state || '').trim(), code = STATES.get(s.toLowerCase())?.toUpperCase() || (/^[a-z]{2}$/i.test(s) && [...STATES.values()].includes(s.toLowerCase()) ? s.toUpperCase() : null);
  if (code) { p.location.stateCode = code; p.location.state = cap([...STATES].find(([, c]) => c === code.toLowerCase())![0]); } else delete p.location.stateCode;
  p.location.display = [p.location.city, code || p.location.state].filter(Boolean).join(', ') || null;
  for (const k of ['latest', 'previous']) { const e = p.education[k]; if (!e) continue;
    if (!Object.values(e).some(v => v && v !== true)) { if (k === 'previous') delete p.education.previous; continue; }
    e.degreeLevel = level(String(e.degree || '')); const end = /([A-Za-z]+)?\s*(\d{4})/.exec(e.end || ''); e.graduationYear = end?.[2] || null; e.graduationMonth = end?.[1] || null; }
  p.experience.yearsProfessional ||= p.jobSearch.years || null;
}
const lastJob = (p: any) => { const j = currentFacts().jobs.find(x => !x.volunteer); if (j) Object.assign(p.experience, {lastEmployer: j.employer, lastTitle: j.title}); };
function saveProfile(values: Record<string, string | string[] | null>) {
  const p = structuredClone(kbJson('profile.json'));
  for (const [path, raw] of Object.entries(values)) {
    const f = FIELDS.find(x => x.path === path) || fail(`${path} can't be set here.`), v = Array.isArray(raw) ? raw.map(x => x.trim()).filter(Boolean) : raw?.trim() || null;
    if (Array.isArray(v) !== !!f.list && v !== null) fail(`${f.label}: not a value it can hold.`);
    if (f.options && v !== null && [v].flat().some(x => !f.options!.includes(x))) fail(`${f.label}: pick one of the choices.`);
    const keys = path.split('.'), last = keys.pop()!; let o = p; for (const k of keys) o = o[k] ??= {}; o[last] = v;
  }
  derive(p); lastJob(p); put(join(KB, 'profile.json'), p);
}
// What your résumé says for the fields that are still empty: shown in the box, saved only when you save. Never a
// sensitive one.
function suggested(r: Read | null): Record<string, string> {
  if (!r) return {};
  const [city = '', state = ''] = r.person.location.split(', '), out: Record<string, string> = {'name.first': r.person.first, 'name.last': r.person.last, 'contact.email': r.person.email, 'contact.phone': r.person.phone,
    'location.city': city === 'Remote' ? '' : city, 'location.state': state, 'links.linkedin': r.person.linkedin, 'links.github': r.person.github, 'links.website': r.person.website};
  if (STATES.get(state.toLowerCase()) || [...STATES.values()].includes(state.toLowerCase())) out['location.country'] = 'United States';
  r.education.slice(0, 2).forEach((e, i) => { const k = `education.${i ? 'previous' : 'latest'}`, m = /^(.*?)\s+in\s+(.+)$/i.exec(e.degree) || /^((?:[A-Z]\.?){2,5})\s+(.+)$/.exec(e.degree), [a = '', b = ''] = e.dates.split(' -- ');
    Object.assign(out, {[`${k}.school`]: e.school, [`${k}.degree`]: m?.[1] || e.degree, [`${k}.major`]: m?.[2] || '', [`${k}.start`]: b && a, [`${k}.end`]: b || a}); });
  const p = kbJson('profile.json'); return Object.fromEntries(Object.entries(out).filter(([k, v]) => v && !at(p, k)));
}

// ---- progress and the reading, kept in your folder
const STEPS = ['ai', 'resume', 'facts', 'stronger', 'profile', 'sensitive', 'jobs', 'look', 'chrome', 'practice'] as const;
type State = {done: string[]; read: Read | null; proposal: Facts | null; checked: Record<string, any>};
const state = (): State => ({done: [], read: null, proposal: null, checked: {}, ...read('setup.json', {})});
const setState = (change: Partial<State>) => put(join(KB, 'setup.json'), {...state(), ...change});
const did = (...steps: string[]) => setState({done: [...new Set([...state().done, ...steps])]});

const kindOf = (b: Buffer) => b.subarray(0, 5).toString() === '%PDF-' ? 'pdf' : b.subarray(0, 2).toString() === 'PK' ? 'docx' : b.subarray(0, 4).toString('hex') === 'd0cf11e0' ? 'doc' : b.subarray(0, 5).toString() === '{\\rtf' ? 'rtf' : null;
// A file's text by the tools already on the Mac. A PDF is read three ways (as printed, in reading order, and in the order
// it was written), since a page in columns only makes sense in some; the one Studio understood most of wins.
async function fromFile(b: Buffer): Promise<Read> {
  const kind = kindOf(b) || fail('Studio reads PDF, Word and RTF files. For anything else, paste the text.', 415);
  const dir = mkdtempSync(join(tmpdir(), 'studio-read-')), file = join(dir, `resume.${kind}`);
  try {
    writeFileSync(file, b, {mode: 0o600});
    const opts = {timeout: 30000, maxBuffer: 8e6};
    const texts = await Promise.all(kind === 'pdf' ? [['-layout'], [], ['-raw']].map(a => run('pdftotext', [...a, file, '-'], opts)) : [run('textutil', ['-convert', 'txt', '-stdout', file], opts)])
      .catch(() => fail('Studio couldn’t open that file. Is it password-protected? You can paste the text instead.', 422));
    if (!texts.some(t => t.stdout.trim().length > 100)) fail('That file has no text in it: it may be a scan or a picture. Paste the text instead.', 422);
    return texts.map(t => readResume(t.stdout)).sort((x, y) => understood(y) - understood(x))[0];
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

const SHOWN = requireCjs('../../../resume/kb/skill_categories.json').display as Record<string, string>; // "Python", as a posting spells it
// A posting made from your own newest title and skills, to see a whole résumé before you have a job to send it to.
function trial() {
  const f = kbJson('facts.json'), role = Object.values(f.roles as Record<string, any>)[0], skills = [...new Set([...f.facts.flatMap((x: any) => x.skills), ...f.skills_only.terms])].slice(0, 10);
  return `${role?.title || 'Software Engineer'}\nExample Company\nRemote\n\nResponsibilities\nBuild and look after the work described here.\n\nRequirements\n${skills.map(s => `- Experience with ${SHOWN[s] || s}`).join('\n')}\n`;
}
const LOOKS = ['classic', 'compact', 'roomy'];
const shot = (look: string) => join(KB, 'setup-preview', `${look}.pdf`);
async function preview(look: string) {
  const f = kbJson('facts.json'); if (!f.facts.some((x: any) => x.bullets?.length)) fail('Save your facts first: a résumé is made only from them.', 409);
  if (!kbJson('profile.json').name.first) fail('Save your name first: it goes at the top.', 409);
  const dir = mkdtempSync(join(tmpdir(), 'studio-look-'));
  try {
    writeFileSync(join(dir, 'example_jd.txt'), trial());
    const said = await run(process.execPath, [join(ROOT, 'resume/generate.js'), join(dir, 'example_jd.txt'), dir, '--no-polish'], {cwd: ROOT, timeout: 300000, maxBuffer: 8e6, env: {...process.env, NO_NET: '1', STUDIO_TEMPLATE: look}}).catch((e: any) => e);
    if (!existsSync(join(dir, 'main.pdf')) || !existsSync(join(dir, 'checks.json'))) fail(`Studio couldn’t make the page. ${String(said.stderr || said.message || '').split('\n').find((l: string) => /Error:/.test(l))?.replace(/^.*?Error:\s*/, '').slice(0, 300) || ''}`.trim(), 500);
    mkdirSync(join(KB, 'setup-preview'), {recursive: true}); cpSync(join(dir, 'main.pdf'), shot(look));
    const c = JSON.parse(readFileSync(join(dir, 'checks.json'), 'utf8')), out = {ok: !!c.ok, fails: c.fails,
      // Hooks (W-05, W-10) are written in the entry files by hand; nothing on this page could settle them.
      warnings: (c.warnings as string[]).filter(w => !/\[W-(05|10)\]/.test(w)), pages: c.pages, at: Date.now(), facts: factsVersion()};
    setState({checked: {...state().checked, [look]: out}}); return out;
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

// The free model, downloaded by Ollama itself; the page shows how far it is.
const MODEL = 'qwen3:14b';
let pull: {pct: number; error?: string} | null = null;
async function download() {
  if (pull && !pull.error) return; pull = {pct: 0};
  try {
    const r = await fetch(`${models.ollama()}/api/pull`, {method: 'POST', body: JSON.stringify({model: MODEL})}); if (!r.ok || !r.body) throw new Error();
    let rest = '';
    for await (const c of r.body.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) { const ls = (rest + c).split('\n'); rest = ls.pop()!;
      for (const l of ls.filter(Boolean)) { const d = JSON.parse(l); if (d.error) throw new Error(); if (d.total > 1e9) pull.pct = Math.floor(100 * (d.completed || 0) / d.total); } }
    pull = null;
  } catch { pull = {pct: 0, error: 'The download stopped. Check that Ollama is open and the Mac has 10 GB free, then try again: it goes on from where it was.'}; }
}

const PRACTICE: [string, string, string[]?][] = [['First name', 'text'], ['Last name', 'text'], ['Email', 'text'], ['Phone', 'text'], ['LinkedIn profile', 'text'], ['Location (City)', 'text'], ['School', 'text'], ['Degree', 'text'], ['Discipline', 'text'],
  ['Are you legally authorized to work in the United States?', 'select', YN], ['Will you now or in the future require sponsorship for employment visa status?', 'select', YN], ['Are you willing to relocate?', 'select', YN],
  ['What are your salary expectations?', 'text'], ['When can you start?', 'text'], ['How did you hear about this job?', 'text'], ['Gender', 'select', ['Male', 'Female', 'Non-binary', 'Decline to self-identify']], ['Why do you want to work here?', 'textarea']];

const S = (maxLength = 300) => ({type: 'string', maxLength}), O = (properties: object, required: string[] = []) => ({type: 'object', additionalProperties: false, properties, required}), A = (items: object, maxItems = 60) => ({type: 'array', maxItems, items});
const LINES = A(O({id: S(120), text: S(600), problem: S(1000), my_part: S(1000), measured: S(1000)}, ['text']));
const FACTS = O({jobs: A(O({key: S(80), employer: {...S(), minLength: 1}, title: {...S(), minLength: 1}, dates: S(60), location: S(120), volunteer: {type: 'boolean'}, lines: LINES}, ['employer', 'title', 'dates', 'location', 'lines'])),
  projects: A(O({key: S(80), name: {...S(), minLength: 1}, dates: S(60), repo: S(), lines: LINES}, ['name', 'dates', 'repo', 'lines'])), education: A(O({school: S(), degree: S(), dates: S(60)}, ['school', 'degree', 'dates']), 10),
  certifications: A(O({name: S(), issuer: S(), dates: S(60)}, ['name', 'issuer', 'dates']), 40), skills: A(S(60), 200), unknown: A(S(60), 200)}, ['jobs', 'projects', 'education', 'certifications', 'skills']);
const FILE = O({name: S(200), file: {type: 'string', maxLength: 14e6}, text: S(200000)}), BIG = 15 * 1024 * 1024;

export function setupRoutes(app: FastifyInstance, store: Store) {
  const refit = () => { void import('../../../ops/retriage.ts').then(m => alongside('Checking the fit again', () => m.retriage(store, {log: () => {}}))).catch(() => {}); };
  app.get('/api/v1/setup', async () => {
    const s = state(), p = kbJson('profile.json'), facts = currentFacts(), beat = store.db.prepare("SELECT value_json v FROM app_settings WHERE key='extension_heartbeat'").get() as {v: string} | undefined;
    const gb = Math.round(totalmem() / 2 ** 30), tags = await fetch(`${models.ollama()}/api/tags`, {signal: AbortSignal.timeout(1500)}).then(r => r.json() as any).catch(() => null);
    const loaded = beat ? JSON.parse(beat.v) : null, entered = [...facts.jobs, ...facts.projects].some(e => e.lines.length), own = ownResume();
    return {steps: STEPS, done: STEPS.filter(k => s.done.includes(k) || k === 'chrome' && !!loaded), entered, facts: s.proposal || facts, proposed: !!s.proposal, version: factsVersion(),
      fields: FIELDS.map(f => ({...f, value: at(p, f.path) ?? null})), suggested: suggested(s.read), families: FAMILIES,
      ai: {gb, recommend: gb >= 16 ? 'mac' : 'online', running: !!tags, ready: !!tags?.models?.some((m: any) => m.name === MODEL), pull, key: !!models.key(), level: modelSettings(store).level},
      extension: loaded, folder: resolve('extension').replace(homedir(), '~'), own: own && {name: own.name, pages: own.pages}, looks: LOOKS.map(k => ({look: k, ...(existsSync(shot(k)) ? s.checked[k] : {}), stale: s.checked[k] && s.checked[k].facts !== factsVersion()}))};
  });
  app.post('/api/v1/setup/read', {bodyLimit: BIG, schema: {body: FILE}}, async req => {
    const b = req.body as {file?: string; text?: string}, r = b.file ? await fromFile(Buffer.from(b.file, 'base64')) : b.text?.trim() ? readResume(b.text) : fail('Choose a file or paste the text.');
    if (!r.jobs.length && !r.projects.length && !r.education.length) fail('Studio couldn’t find jobs, projects or education in that. Its headings may be pictures. Paste the text with a heading such as “Experience” on its own line, or add your jobs by hand in the next step.', 422);
    const proposal = merge(state().proposal || currentFacts(), r); setState({read: r, proposal}); did('resume');
    return {jobs: r.jobs.length, projects: r.projects.length, education: r.education.length, lines: [...r.jobs, ...r.projects].reduce((n, e) => n + e.lines.length, 0), left: r.left};
  });
  app.put('/api/v1/setup/facts', {schema: {body: O({version: S(64), facts: FACTS}, ['version', 'facts'])}}, async req => {
    const {version, facts} = req.body as {version: string; facts: Facts};
    if (version !== factsVersion()) fail('Your facts changed somewhere else since you opened this. Reload to see them.', 409);
    saveFacts(facts); const p = structuredClone(kbJson('profile.json')); lastJob(p); put(join(KB, 'profile.json'), p);
    setState({proposal: null}); did('facts'); return {ok: true};
  });
  app.delete('/api/v1/setup/proposal', async () => { setState({proposal: null}); return {ok: true}; });
  app.put('/api/v1/setup/profile', {schema: {body: O({values: {type: 'object', maxProperties: 60, additionalProperties: {anyOf: [{type: 'null'}, S(300), A(S(60), 30)]}}}, ['values'])}}, async req => {
    const before = JSON.stringify(me()); saveProfile((req.body as any).values); if (JSON.stringify(me()) !== before) refit(); return {ok: true};
  });
  app.post('/api/v1/setup/model', async () => { void download(); return {ok: true}; });
  // Kept only in Keychain. The command's own error would repeat the key, so it is never passed on.
  app.put('/api/v1/setup/key', {schema: {body: O({key: {type: 'string', minLength: 8, maxLength: 300, pattern: '^\\S+$'}}, ['key'])}}, async req => {
    await run('security', ['add-generic-password', '-U', '-s', KEY_SERVICE, '-a', 'pollinations', '-w', (req.body as any).key], {timeout: 20000}).catch(() => fail('Keychain didn’t save the key. Unlock your Mac’s Keychain and try again.', 500));
    did('ai'); return {ok: true};
  });
  app.post('/api/v1/setup/done', {schema: {body: O({step: {enum: STEPS}}, ['step'])}}, async req => { did((req.body as any).step); return {ok: true}; });
  app.post('/api/v1/setup/preview', {schema: {body: O({look: {enum: LOOKS}}, ['look'])}}, async req => alongside('Making a sample résumé', () => preview((req.body as any).look)));
  app.get('/api/v1/setup/preview/:look', async (req, reply) => { const look = String((req.params as any).look);
    if (!LOOKS.includes(look) || !existsSync(shot(look))) return fail('Not made yet.', 404); return reply.type('application/pdf').header('Cache-Control', 'no-store').send(readFileSync(shot(look))); });
  app.post('/api/v1/setup/own', {bodyLimit: BIG, schema: {body: FILE}}, async req => {
    const b = req.body as {name?: string; file?: string}, pdf = Buffer.from(b.file || '', 'base64');
    if (kindOf(pdf) !== 'pdf') fail('It has to be a PDF, since it is sent exactly as it is. In Word: File → Save As → PDF.', 415);
    const {text, ...own} = await keepOwn((b.name || 'resume.pdf').slice(0, 120), pdf).catch(() => fail('Studio couldn’t open that PDF. Is it password-protected?', 422));
    const p = structuredClone(kbJson('profile.json')); p.resume.own = own; put(join(KB, 'profile.json'), p); did('look');
    const email = p.contact.email, warn = [text.trim().length < 100 && 'An employer’s system can’t read any text in this PDF: it looks like a scan. Export it again from Word or Docs.',
      email && text.trim().length >= 100 && !text.includes(email) && 'Your email isn’t in it, or can’t be read from it.', own.pages > 2 && `It is ${own.pages} pages long; most employers expect one or two.`].filter(Boolean);
    return {name: own.name, pages: own.pages, warnings: warn};
  });
  app.delete('/api/v1/setup/own', async () => { const p = structuredClone(kbJson('profile.json')); delete p.resume.own; put(join(KB, 'profile.json'), p); return {ok: true}; });
  app.get('/api/v1/setup/practice', async () => ({rows: (onForm(store, PRACTICE.map(([label, type, options], i) => ({id: `practice-${i}`, label, type, options, required: true})) as any) as any[])
    .map(r => ({label: r.label, status: r.status, value: r.value ?? null, note: r.note || ''}))}));
}
