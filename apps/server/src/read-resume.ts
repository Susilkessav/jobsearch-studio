// Reads a résumé you already have into jobs, projects, education and skills, for you to check on the setup page. By
// rule, on your Mac: every line is copied, never written, and nothing is used until you approve it. Layouts differ, so
// a wrong guess is expected now and then; it is a field you correct, not a fact.
import {createRequire} from 'node:module';

export type Line = {id?: string; text: string; problem?: string; my_part?: string; measured?: string};
export type JobEntry = {key?: string; employer: string; title: string; dates: string; location: string; volunteer?: boolean; lines: Line[]};
export type ProjectEntry = {key?: string; name: string; dates: string; repo: string; lines: Line[]};
export type School = {school: string; degree: string; dates: string};
export type Cert = {name: string; issuer: string; dates: string};
export type Person = {first: string; last: string; email: string; phone: string; linkedin: string; github: string; website: string; location: string};
// unknown: what your Skills section names that Studio's list doesn't have, so it can't be put on a résumé by itself.
export type Read = {person: Person; jobs: JobEntry[]; projects: ProjectEntry[]; education: School[]; certifications: Cert[]; skills: string[]; unknown: string[]; left: string[]}; // left: headings that had text Studio has no place for

const requireCjs = createRequire(import.meta.url);
const {skillsIn, SKILL_DICT} = requireCjs('../../../resume/kb/skill_dict.js') as {skillsIn: (t: string) => Set<string>; SKILL_DICT: Record<string, unknown>};
const SHOWN = Object.entries(requireCjs('../../../resume/kb/skill_categories.json').display as Record<string, string>);
// One item of a Skills list, by the name the list or the page uses ("Excel" alone is a verb in a sentence, not here).
export const skillNamed = (t: string) => { const w = t.trim().toLowerCase(); return w in SKILL_DICT ? w : SHOWN.find(([, n]) => n.toLowerCase() === w)?.[0] ?? [...skillsIn(t)][0]; };
const HEADS: [keyof Omit<Read, 'person' | 'unknown' | 'left'> | 'skip' | 'top', RegExp][] = [
  ['top', /^((contact|personal)( (info|information|details|me))?)$/], // a side column's own heading, not a name
  ['jobs', /^((work|professional|relevant|industry|research|teaching|volunteer|leadership|other|additional) )*(experiences?|employment( history)?|work history|career history|internships?|volunteering|volunteer work)( (and|&) (leadership|volunteering|internships?|employment))?$/],
  ['projects', /^((personal|academic|selected|key|technical|side|notable|course|relevant) )*(projects?)( experience| work)?$/],
  ['education', /^(education|academic background|academics?)( (and|&) (training|certifications?|honou?rs|awards))?$/],
  ['certifications', /^((professional|relevant) )?(certifications?|certificates|licen[sc]es)( (and|&) (certifications?|licen[sc]es|training|courses))?$/],
  ['skills', /^((technical|core|key|relevant|professional|computer) )*(skills?|competencies|technologies|tools|proficiencies|expertise)( (summary|and|&) ?(tools|technologies|interests|expertise)?)?$/],
  ['skip', /^(professional |career |executive )?(summary|profile|objective|about( me)?|awards?|honou?rs|activities|interests|hobbies|languages|references|publications?|coursework|relevant coursework|achievements|awards? (and|&) .*|honou?rs (and|&) .*)$/],
];
const headOf = (l: string) => { const t = l.replace(/[:•|_—–-]+\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  // "E X P E R I E N C E": a heading with its letters spaced out.
  const joined = /^(\S )+\S$/.test(t) ? t.replace(/ /g, '') : t;
  return t.length <= 48 ? HEADS.find(([, re]) => re.test(joined))?.[0] : undefined; };

const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|spring|summer|fall|autumn|winter)';
const DAY = `(?:${MON}\\.?,?\\s*(?:'\\d{2}|\\d{4})|\\d{1,2}/\\d{4}|(?:19|20)\\d{2})`;
const RANGE = new RegExp(`\\(?\\b(${DAY})\\s*(?:-{1,3}|–|—|to|until)\\s*(${DAY}|present|current|now|ongoing|today)\\)?`, 'i');
const ONE = new RegExp(`\\(?\\b(?:expected|graduated|graduation|class of)?:?\\s*(${DAY})\\)?\\s*$`, 'i');
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "06/2021", "June 2021" and "Jun '21" all become "Jun 2021", which forms and the résumé read the same way.
const day = (s: string) => { const t = s.trim();
  if (/present|current|now|ongoing|today/i.test(t)) return 'Present';
  const n = /^(\d{1,2})\/(\d{4})$/.exec(t); if (n && +n[1] >= 1 && +n[1] <= 12) return `${SHORT[+n[1] - 1]} ${n[2]}`;
  const m = /^([a-z]+)\.?,?\s*'?(\d{2,4})$/i.exec(t); if (!m) return t;
  const year = m[2].length === 2 ? `20${m[2]}` : m[2], mon = SHORT.find(x => m[1].toLowerCase().startsWith(x.toLowerCase()));
  return `${mon || m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()} ${year}`; };
function takeDates(s: string): [string, string] {
  const r = RANGE.exec(s); if (r) return [`${day(r[1])} -- ${day(r[2])}`, (s.slice(0, r.index) + '   ' + s.slice(r.index + r[0].length))];
  const o = ONE.exec(s); if (o) return [day(o[1]), s.slice(0, o.index)];
  return ['', s];
}
// A place ends in a state's code or name or a country; "Webmaster, Animal Shelter" doesn't.
const STATE = '(?:[A-Z]{2}|Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming)';
const COUNTRY = '(?:USA|U\\.S\\.|United States|India|Canada|Mexico|Brazil|United Kingdom|England|Scotland|Ireland|Germany|France|Spain|Portugal|Italy|Netherlands|Belgium|Switzerland|Austria|Sweden|Norway|Denmark|Finland|Poland|Ukraine|Israel|Turkey|Egypt|Nigeria|Kenya|Ghana|South Africa|Pakistan|Bangladesh|Nepal|Sri Lanka|China|Taiwan|Japan|South Korea|Singapore|Malaysia|Vietnam|Philippines|Indonesia|Australia|New Zealand|Colombia|Argentina|Chile|Peru)';
// City, state, country; or two of them. "Northwind Traders, Austin, TX" is a company and then a place.
const PLACE = new RegExp(`(?:^|[\\s,|(–—-])((?:[A-Z][\\w.'’-]+ ){0,2}[A-Z][\\w.'’-]+, (?:${STATE}(?:, ${COUNTRY})?|(?:[A-Z][\\w ]+, )?${COUNTRY})|Remote)\\)?\\s*$`);
const TITLE = /\b(engineer|developer|programmer|analyst|scientist|manager|director|intern|internship|co-?op|coordinator|specialist|teacher|tutor|assistant|associate|consultant|designer|administrator|architect|technician|lead|officer|representative|supervisor|researcher|fellow|instructor|clerk|nurse|accountant|editor|writer|president|founder|owner|head|trainee|apprentice|volunteer|mentor|advisor|strategist|operator|professor|lecturer|webmaster|cashier|server|driver|captain)s?\b/i;
const SCHOOL = /\b(university|college|institute|school|academy|polytechnic|universit\w+)\b/i;
const BULLET = /^\s*(?:[•●▪◦‣∙·○■□➢►»❖✓*§\uf0b7\uf0a7\u25aa]|[-–—](?=\s))\s*/;
const clean = (s: string) => s.replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').replace(/^[\s,|–—•-]+|[\s,|–—•-]+$/g, '').trim();
const words = (s: string) => s.split(/\s+/).filter(w => /[A-Za-z]/.test(w)).length;

// The lines of one section as entries: the lines above a run of bullets say where and when; the bullets say what.
type Raw = {head: string[]; lines: string[]};
function entries(sec: string[]): Raw[] {
  const out: Raw[] = [], marked = sec.some(l => BULLET.test(l)), width = Math.max(60, ...sec.map(l => l.trim().length));
  let cur: Raw | null = null, inBullet = false, before = '';
  for (const l of sec) {
    if (!l.trim()) { inBullet = false; continue; }
    const text = l.trim(), dated = RANGE.test(text);
    if (BULLET.test(l)) { (cur ||= (out.push({head: [], lines: []}), out.at(-1)!)).lines.push(l.replace(BULLET, '').trim()); inBullet = true; before = text; continue; }
    // A wrapped bullet: it goes on in lower case, or the line above ran to the page's edge without ending. A line with a
    // gap in the middle ("Employer        City") is the next header.
    if (inBullet && cur && !dated && !/\S\s{3,}\S/.test(text) && (/^[a-z0-9$%(&]/.test(text) || before.length > width * 0.8 && !/[.!?]$/.test(before) && !TITLE.test(text.split(/\s{3,}/)[0]) || /[-,]$/.test(before))) {
      cur.lines[cur.lines.length - 1] += (/[a-z]-$/.test(before) ? '' : ' ') + text; before = text; continue; }
    inBullet = false; before = text;
    // No bullet marks at all: a sentence under a header is a bullet.
    if (!marked && cur?.head.length && !dated && words(text) >= 8) { cur.lines.push(text); inBullet = true; continue; }
    if (!cur || cur.lines.length || dated && cur.head.some(h => RANGE.test(h))) { cur = {head: [], lines: []}; out.push(cur); }
    cur.head.push(text);
  }
  return out;
}
// A header's parts: its dates, its place, and what is left, split where the page left a gap or a mark.
function parts(head: string[]) {
  let dates = '', location = ''; const rest: string[] = [];
  for (const h of head) {
    let [d, left] = takeDates(h); if (d && !dates) dates = d; else if (d) left = h;
    const cells = left.split(/\s{3,}|\t|\s+[|•·]\s+/).map(c => c.trim()).filter(Boolean);
    for (const c of cells) {
      const m = PLACE.exec(c); let t = c;
      if (m && !location) {
        // "University of Example, Austin, United States": a name that would be cut short keeps its next word.
        const cut = /\b(?:of|at|the|and|for|&)$/i.test(c.slice(0, m.index).trim()) || SCHOOL.test(m[1].split(',')[0]), at = cut ? m[1].slice(m[1].indexOf(',') + 1).trim() : m[1];
        if (!cut || PLACE.test(at)) { location = at; t = c.slice(0, c.lastIndexOf(at)); }
      }
      if (clean(t)) rest.push(clean(t));
    }
  }
  return {dates, location, rest};
}

export function readResume(source: string): Read {
  const lines = source.replace(/\r/g, '').replace(/[\f\v\u2028\u2029]/g, '\n').split('\n'), sec: Record<string, string[]> = {top: [], jobs: [], projects: [], education: [], certifications: [], skills: [], skip: []};
  const volunteer = new Set<string>(); let at = 'top', unpaid = false; const left: string[] = [];
  for (const l of lines) {
    const h = headOf(l.trim());
    if (h && l.trim()) { at = h; if (h === 'skip' && !/summary|profile|objective|about|references/i.test(l)) left.push(clean(l).replace(/:$/, '')); unpaid = /volunteer/i.test(l); if (sec[at].length) sec[at].push(''); continue; }
    sec[at].push(l); if (unpaid && at === 'jobs') volunteer.add(l.trim());
  }
  const top = sec.top.join('\n'), all = lines.join('\n'), find = (re: RegExp, t = top) => (re.exec(t) || re.exec(all) || [])[0] || '';
  const link = (re: RegExp) => { const u = find(re).replace(/[.,;)]+$/, ''); return u ? (/^https?:/i.test(u) ? u : `https://${u}`) : ''; };
  const email = find(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/), linkedin = link(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w%-]+/i), github = link(/(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+/i);
  // The name is the first line, unless a side column comes first: then the line that shares a word with the email address.
  const names = (ls: string[]) => ls.map(l => clean(l.trim().split(/\s{3,}|[|•]/)[0])).filter(l => l && !/[@\d/]|resume|curriculum/i.test(l) && l.split(' ').length <= 5 && !PLACE.test(l));
  const box = email.split('@')[0].toLowerCase(), mine = (l: string) => l.includes(' ') && l.toLowerCase().split(' ').some(w => w.length > 2 && box.includes(w));
  const name = names(sec.top).find(mine) || names(sec.top)[0] || names(lines).find(mine) || '';
  const n = (name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s'’-])\p{L}/gu, c => c.toUpperCase()) : name).split(' ').filter(Boolean);
  const site = (top.match(/(?:https?:\/\/)?(?:www\.)?[\w-]+(?:\.[\w-]+)*\.(?:com|io|dev|me|net|org|ai|co|app)(?:\/[\w./-]*)?/gi) || []).find(u => !/linkedin|github\.com/i.test(u) && !email.includes(u.replace(/^www\./, '')));
  const place = sec.top.flatMap(l => l.split(/\s{3,}|[|•·]/)).map(c => PLACE.exec(clean(c).replace(/ \d{5}(-\d{4})?$/, ''))?.[1]).find(Boolean) || '';
  const person: Person = {first: n[0] || '', last: n.slice(1).join(' '), email, phone: find(/(?<!\d)(?:\+?\d{1,3}[ \u00a0.-]?)?\(?\d{3}\)?[ \u00a0.-]?\d{3}[ \u00a0.-]?\d{4}(?!\d)/).trim(), linkedin, github, website: site ? (/^https?:/i.test(site) ? site : `https://${site}`) : '', location: place};

  let last = '';
  const jobs: JobEntry[] = entries(sec.jobs).map(e => {
    let {dates, location, rest} = parts(e.head);
    // One line holds both: "Data Analyst, Acme", "Acme - Data Analyst", "Data Analyst at Acme".
    // "Acme, Columbus — Data Analyst", as Google Docs' own templates have it.
    const g = rest.length === 1 && /^([^,]+), (.+?)\s+[–—]\s+(.+)$/.exec(rest[0]);
    if (g && TITLE.test(g[3]) && !TITLE.test(g[1])) { rest = [g[1], g[3]]; location ||= g[2]; }
    if (rest.length === 1) rest = (rest[0].match(/^(.*?)(?:\s+(?:at|@)\s+|\s+[–—-]+\s+|,\s+)(.*)$/) || [0, rest[0]]).slice(1).map(x => clean(String(x))).filter(Boolean);
    const t = rest.findIndex(x => TITLE.test(x)), title = t >= 0 ? rest[t] : rest[1] || '', employer = rest.find((_, i) => i !== (t >= 0 ? t : 1)) || '';
    // A second job at the same employer carries only its title.
    const j = {employer: employer || last, title: title.replace(/\s*[(–—-]+\s*volunteer\)?$/i, ''), dates, location, ...(e.head.some(h => volunteer.has(h.trim())) || /volunteer/i.test(title) ? {volunteer: true} : {}), lines: e.lines.map(text => ({text: clean(text)})).filter(x => x.text)};
    last = j.employer; return j;
  }).filter(j => j.employer || j.title);
  for (let i = 1; i < jobs.length; i++) if (!jobs[i].location && jobs[i].employer === jobs[i - 1].employer) jobs[i].location = jobs[i - 1].location;

  const projects: ProjectEntry[] = entries(sec.projects).map(e => {
    const {dates, rest} = parts(e.head), repo = /(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+\/[\w.-]+/i.exec(e.head.join(' '))?.[0] || '';
    const name = clean((rest.find(r => !/github\.com|^https?:/i.test(r)) || '').split(/\s+[–—-]+\s+|:\s/)[0]);
    return {name, dates, repo: repo ? (/^https?:/.test(repo) ? repo : `https://${repo}`) : '', lines: e.lines.map(text => ({text: clean(text)})).filter(x => x.text)};
  }).filter(p => p.name);

  const DEGREE = /\b(bachelor|master|doctor|associate|diploma|ph\.?\s?d|mba|b\.?\s?(?:s|a|sc|tech|e|eng|com)\b|m\.?\s?(?:s|a|sc|tech|eng)\b|minor|major|certificate)/i;
  const education: School[] = [];
  for (const raw of sec.education) {
    const text = raw.replace(BULLET, '').trim(); if (!text || /^(gpa|relevant|coursework|honou?rs|dean|thesis|activities|awards?)\b/i.test(text)) continue;
    const {dates, rest} = parts([text]);
    for (const c of rest.flatMap(r => SCHOOL.test(r) && DEGREE.test(r) ? r.split(/\s+[–—-]+\s+|,\s+(?=[A-Z])/) : [r])) {
      const cell = clean(c.replace(/\(?\b(?:cum\.?\s*)?gpa\b.*$/i, '')); if (!cell) continue;
      let e = education.at(-1);
      if (SCHOOL.test(cell) && !/^(bachelor|master|associate)/i.test(cell)) { if (!e || e.school) education.push(e = {school: '', degree: '', dates: ''}); e.school = cell; }
      else if (DEGREE.test(cell)) { if (!e || e.degree) education.push(e = {school: '', degree: '', dates: ''}); e.degree = cell; }
      else if (e?.degree && !e.degree.includes(cell) && words(cell) <= 5 && rest.length > 1) e.degree += `, ${cell}`;
    }
    if (dates && education.length && !education.at(-1)!.dates) education.at(-1)!.dates = dates;
  }
  const certifications: Cert[] = sec.certifications.map(l => l.replace(BULLET, '').trim()).filter(Boolean).map(l => { const {dates, rest} = parts([l]);
    const [name = '', issuer = ''] = rest.length > 1 ? rest : (rest[0] || '').split(/\s+[–—-]+\s+|,\s+/); return {name: clean(name), issuer: clean(issuer), dates}; }).filter(c => c.name);
  const listed = sec.skills.flatMap(l => l.replace(BULLET, '').replace(/^[^:]{2,40}:/, '').split(/[,;|•·]|\s{3,}/)).map(clean).filter(x => x && x.length <= 40);
  const skills = new Set([...skillsIn(sec.skills.join('\n')), ...listed.map(skillNamed).filter(Boolean) as string[]]);
  return {person, jobs, projects, education: education.filter(e => e.school || e.degree), certifications, skills: [...skills], unknown: [...new Set(listed.filter(x => !skillNamed(x)))], left};
}
// How much was understood, to choose between readings of the same file. A job missing a part counts against: it is
// usually one job cut in two.
export const understood = (r: Read) => r.jobs.reduce((n, j) => n + (j.employer ? 2 : -2) + (j.title ? 2 : -2) + (j.dates ? 2 : -2) + j.lines.length, 0)
  + r.projects.reduce((n, p) => n + 1 + p.lines.length, 0) + r.education.reduce((n, e) => n + (e.school ? 1 : 0) + (e.degree ? 1 : 0) + (e.dates ? 1 : 0), 0) + (r.person.email ? 2 : 0) + (r.skills.length ? 2 : 0);
