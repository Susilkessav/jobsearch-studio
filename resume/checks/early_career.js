// Does a job's level fit you? The title, the years and the graduation window a posting asks for, against your own
// (kb/where.js me()). One reader for the Jobs list, the fit check and Auto-apply.
const seniorTitle = (title) => /\bsenior\b|\bsr\b|\bstaff\b|\bprincipal\b|(?<![a-z])lead(?![a-z])|\bleader\b|\bmanager\b|\bmgr\b|\bdirector\b|\bhead of\b|\b[sea]?vp\b|\bchief\b|\barchitect\b|\bexpert\b|\bdistinguished\b|\bconfirm[eé]\b|\biii\b|\blevel [3-9]\b|post-?doc/i.test(title.normalize('NFKC'));

const {me} = require('../kb/where.js');

// A title's level against your years (profile.json jobSearch.years). Years you left out never rule a job out.
//   0 no level, or junior   1 "II"   2 senior, "III"   3 staff, lead, manager, "IV" and up
const SENIOR = /\b(?:senior|sr|expert|iii|level 3)\b|\bconfirm[eé]\b/i;
const levelOf = (title) => {
  const n = LEVEL.exec(title)?.[1].toLowerCase(), more = title.replace(new RegExp(SENIOR, 'gi'), ' ');
  if (n && !['ii', '2', 'iii', '3'].includes(n) || seniorTitle(more)) return 3;
  return SENIOR.test(title) || n === 'iii' || n === '3' ? 2 : n ? 1 : 0;
};
const JUNIOR = /\b(?:junior|jr|entry[- ]level|new grad(?:uate)?|graduate|early[- ]career)\b/i;
function titleStatus(title, years) {
  const level = levelOf(title);
  if (years === null) return 'target';
  if (level === 3) return years >= 8 && !/manager|mgr|director|head of|\bvp\b|chief/i.test(title) ? 'target' : years >= 5 ? 'stretch' : 'out';
  if (level === 2) return years >= 5 ? 'target' : years >= 4 ? 'stretch' : 'out';
  if (level === 1) return years >= 3 ? 'target' : 'stretch';
  return years >= 5 && JUNIOR.test(title) ? 'stretch' : 'target';
}
// Years asked for against yours: up to yours fits (a first job may ask for one), a little more is a stretch.
function yearsStatus(asked, years) {
  if (years === null) return 'target';
  const over = asked - Math.max(years, 1);
  return over <= 0 ? 'target' : over < Math.max(2, Math.ceil(years / 3)) ? 'stretch' : 'out';
}

const INTERN = /\b(?:intern(?:ships?)?|co[\s-]?op)\b/i;
const LEVEL = /\b(?:engineer|engr|developer|sde|swe|mts|analyst|scientist|programmer|trainer|consultant)\s+(ii|iii|iv|v|vi|[2-9])\b/i;
const YEARS = /\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*\d{1,2}|\s*\+)?\s*(?:years?|yrs?)\b/i;
const DEGREE = /\b(?:bachelor|master)(?:['’]s)?\b|\b(?:BS|B\.S\.|MS|M\.S\.|MSc)\b/i;
const EXPERIENCE = /\bexperience\b/i;
const PREFERRED = /\b(?:prefer(?:red)?|nice.to.have|bonus|ideal(?:ly)?|desired|a plus)\b/i;

function earlyCareer(title, description = '', you = me()) {
  const result = (status, evidence, requiredYears = null) => ({status, evidence, requiredYears});
  title = title.normalize('NFKC');
  const now = new Date(), {years, graduated} = you, early = years !== null && years <= 3; // early: your years may include internships
  const student = graduated !== null && graduated > now.getFullYear() * 12 + now.getMonth();
  const byTitle = titleStatus(title, years);
  if (INTERN.test(title)) return result(student ? 'target' : 'out', title);
  if (byTitle === 'out') return result('out', title);

  const acceptsInternships = /\b(?:internships?|co[\s-]?ops?)\b.{0,40}\b(?:may count|counts?|accepted|considered|qualify)\b|\b(?:including|accepts?)\s+(?:internships?|co[\s-]?ops?)\b/i.test(description);
  let section = '', strongest = null;
  const rank = {target: 0, stretch: 1, out: 2};
  for (const raw of description.split(/\n|(?<=[.!?])\s+(?=[A-Z0-9])/)) {
    const line = raw.trim().replace(/^[\s•*-]+/, '');
    const heading = /^(?:(preferred|desired|nice.to.have|bonus|minimum|required|basic)\s+)?(?:qualifications|requirements|skills)\s*:?(.*)$/i.exec(line);
    if (heading && (!heading[2] || /^[:\s]/.test(heading[2]))) {
      section = PREFERRED.test(heading[1] || '') ? 'preferred' : 'requirements';
      if (!heading[2].replace(/^[:\s]+/, '')) continue;
    } else if (/^(?:responsibilities|about us|about the company|benefits|compensation)\s*:?[\s]*$/i.test(line)) section = '';
    if (section === 'preferred') continue;

    if (/\b(?:this (?:is (?:an? )?|paid )|employment type:\s*)(?:paid |unpaid )?(?:internship|co[\s-]?op)\b/i.test(line))
      return result(student ? 'target' : 'out', line);
    if (!student && /\b(?:must be|currently) enrolled\b|\bmust (?:be )?(?:currently )?pursu(?:e|ing)\b.{0,35}\bdegree\b/i.test(line)) return result('out', line);
    const window = /\b(?:must graduate\s+(?:in|by|after|between)|graduat(?:e|ing|ion date)\s+(?:in|by|after|between)|class of)\b(.*)/i.exec(line);
    if (window && graduated !== null) {
      const months = 'january february march april may june july august september october november december'.split(' ');
      const dates = [...window[1].matchAll(/\b(?:(january|february|march|april|may|june|july|august|september|october|november|december)\s+)?(20\d\d)\b/gi)];
      const first = dates[0], last = dates.at(-1);
      const value = (d, end) => Number(d[2]) * 12 + (d[1] ? months.indexOf(d[1].toLowerCase()) : end ? 11 : 0);
      const qualifier = window[0].slice(0, window[0].length - window[1].length);
      const deadline = /\bby$/i.test(qualifier);
      const lowerOnly = /\bafter$/i.test(qualifier);
      if (first && ((!deadline && graduated < value(first, false)) || (!lowerOnly && graduated > value(last, true))))
        return result('out', line);
    }

    // These subjects describe the business rather than a candidate's experience.
    if (/^(?:with over|with more than|about us|founded|our (?:company|team)|we (?:have|bring))\b/i.test(line)) continue;
    // Also the company's own years or customers ("For over 50 years, organizations have trusted SAP…"), unless the
    // sentence speaks to the candidate.
    const toCandidate = /\b(?:you|your|candidates?|applicants?|required|requirements?|must|minimum|qualifications?)\b/i.test(line);
    if (!toCandidate && (/^(?:(?:for|since|over|with)\s+(?:over\s+|more than\s+)?\d|for (?:over|more than)\s+\d)/i.test(line)
      || /\b(?:customers|clients|organizations|companies|businesses|brands|partners)\b/i.test(line))) continue;
    for (const clause of line.split(/;|,\s*(?=but\b|preferred\b|with\b|\d)/i)) {
      if (!(EXPERIENCE.test(clause) || section === 'requirements' && YEARS.test(clause)) || PREFERRED.test(clause) || /\b(?:no experience|not required)\b/i.test(clause)) continue;
      const alternatives = clause.split(/\bor\s+(?=(?:a\s+)?(?:master|bachelor|MS\b|BS\b)|\d)/i);
      const degreePaths = alternatives.length > 1 && alternatives.some(x => DEGREE.test(x));
      for (const path of degreePaths ? [alternatives.find(x => /\bmaster|\bMS\b/i.test(x)) || alternatives[0]] : alternatives) {
        const m = YEARS.exec(path);
        if (!m || /\b(?:degree|diploma)\b.*\b(?:or|equivalent)\b/i.test(path.slice(0, m.index))) continue;
        const asked = Number(m[1]), restricted = /\b(?:post[- ]graduation|post[- ]degree|full[- ]time|excluding internships?|not (?:include|count|including) internships?)\b/i.test(path);
        const ambiguous = early && asked === 2 && years <= 2 && /\bprofessional experience\b/i.test(path) && !acceptsInternships && !/\bequivalent\b/i.test(line);
        const fits = yearsStatus(asked, years), status = restricted && early && asked > 0 ? 'out' : fits === 'target' && ambiguous ? 'stretch' : fits;
        if (!strongest || rank[status] > rank[strongest.status]
          || status === strongest.status && asked > strongest.requiredYears) {
          strongest = result(status, clause.trim(), asked);
        }
      }
    }
  }
  if (strongest && (rank[strongest.status] || byTitle === 'target' || strongest.requiredYears <= years && !JUNIOR.test(title))) return strongest;
  return byTitle === 'stretch' ? result('stretch', title, strongest?.requiredYears ?? null) : result('target', '');
}

module.exports = {seniorTitle, earlyCareer};
