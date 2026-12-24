const seniorTitle = (title) => /\bsenior\b|\bsr\b|\bstaff\b|\bprincipal\b|(?<![a-z])lead(?![a-z])|\bleader\b|\bmanager\b|\bmgr\b|\bdirector\b|\bhead of\b|\b[sea]?vp\b|\bchief\b|\barchitect\b|\bexpert\b|\bdistinguished\b|\bconfirm[eé]\b|\biii\b|\blevel [3-9]\b|post-?doc/i.test(title.normalize('NFKC'));

const INTERN = /\b(?:intern(?:ships?)?|co[\s-]?op)\b/i;
const LEVEL = /\b(?:engineer|engr|developer|sde|swe|mts|analyst|scientist|programmer|trainer|consultant)\s+(ii|iii|iv|v|vi|[2-9])\b/i;
const YEARS = /\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*\d{1,2}|\s*\+)?\s*(?:years?|yrs?)\b/i;
const DEGREE = /\b(?:bachelor|master)(?:['’]s)?\b|\b(?:BS|B\.S\.|MS|M\.S\.|MSc)\b/i;
const EXPERIENCE = /\bexperience\b/i;
const PREFERRED = /\b(?:prefer(?:red)?|nice.to.have|bonus|ideal(?:ly)?|desired|a plus)\b/i;

function earlyCareer(title, description = '') {
  const result = (status, evidence, requiredYears = null) => ({status, evidence, requiredYears});
  title = title.normalize('NFKC');
  const level = LEVEL.exec(title)?.[1].toLowerCase();
  if (INTERN.test(title)) return result('out', title);
  if (seniorTitle(title) || (level && !['ii', '2'].includes(level))) return result('out', title);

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
      return result('out', line);
    if (/\b(?:must be|currently) enrolled\b|\bmust (?:be )?(?:currently )?pursu(?:e|ing)\b.{0,35}\bdegree\b/i.test(line)) return result('out', line);
    const window = /\b(?:must graduate\s+(?:in|by|after|between)|graduat(?:e|ing|ion date)\s+(?:in|by|after|between)|class of)\b(.*)/i.exec(line);
    if (window) {
      const months = 'january february march april may june july august september october november december'.split(' ');
      const dates = [...window[1].matchAll(/\b(?:(january|february|march|april|may|june|july|august|september|october|november|december)\s+)?(20\d\d)\b/gi)];
      const first = dates[0], last = dates.at(-1), graduated = 2025 * 12 + 11;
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
        const years = Number(m[1]), restricted = /\b(?:post[- ]graduation|post[- ]degree|full[- ]time|excluding internships?|not (?:include|count|including) internships?)\b/i.test(path);
        const ambiguous = years === 2 && /\bprofessional experience\b/i.test(path) && !acceptsInternships && !/\bequivalent\b/i.test(line);
        const status = years >= 4 || (restricted && years > 0) ? 'out' : years === 3 || ambiguous ? 'stretch' : 'target';
        if (!strongest || rank[status] > rank[strongest.status]
          || status === strongest.status && years > strongest.requiredYears) {
          strongest = result(status, clause.trim(), years);
        }
      }
    }
  }
  if (strongest) return strongest;
  return level ? result('stretch', title) : result('target', '');
}

module.exports = {seniorTitle, earlyCareer};
