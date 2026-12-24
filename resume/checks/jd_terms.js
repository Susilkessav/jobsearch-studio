// JD term ranking shared by keyword_gap.js (the check) and ../generate.js (the writer), so the generator
// optimizes exactly what the check measures. Rules K-01, K-06 in ../kb/RULES.md.
const DICT = require("../kb/skill_dict.js"), { SKILL_DICT, skillsIn, withImplied } = DICT;
const KNOWN = () => DICT.KNOWN_GAPS; // read when asked: the server keeps this file loaded while your facts change

// Context terms (practices, domains) are real asks but never the JD's headline skill, so they
// don't compete for the top-3 slots; they still show up in the missing/search-only lists.
const CONTEXT = new Set(["cross-functional", "documentation", "agile", "sdlc", "on-call", "security", "compliance",
  "healthcare", "fintech", "debugging", "data analysis", "code review", "git"]);

// Rank JD terms: mentions under requirement/qualification/duty headings count 3x; the
// company blurb, benefits, and EEO boilerplate count once.
const REQ_HEADING = /(requirement|qualification|what you('|’)ll (bring|need|do)|must have|you have|you bring|skills|experience|responsibilit|duties)/i;
function rankTerms(jd) {
  const weight = {};
  let inReq = false;
  for (const line of jd.split(/\r?\n/)) {
    const t = line.trim();
    if (t && t.length < 60 && !/[.,;]$/.test(t)) inReq = REQ_HEADING.test(t); // short unpunctuated line = heading
    for (const term of skillsIn(line)) weight[term] = (weight[term] || 0) + (inReq ? 3 : 1);
  }
  const firstAt = (t) => { const i = jd.toLowerCase().indexOf(SKILL_DICT[t][0].replace(/\*$/, "")); return i === -1 ? Infinity : i; };
  const ranked = Object.keys(weight).sort((a, b) => weight[b] - weight[a] || firstAt(a) - firstAt(b));
  return { weight, ranked };
}

// Match the work described in a bullet. Two shared words with at least one outside the skill dictionary
// keep a stack mention from counting as proof of a responsibility.
const DUTIES = /^(?:key |job |primary |core )?(?:responsibilities(?: and duties)?|duties|what you(?:['’]ll| will) do|what you(?:['’]ll| will) work on|your impact|the work)\b/i;
const ACTION = /^(?:you (?:will|will also) )?(?:build|design|develop|own|maintain|monitor|deploy|evaluate|diagnose|debug|troubleshoot|automate|improve|implement|integrate|analy[sz]e|manage|write|test|scale|operate|partner|collaborate)\b/i;
const WORK_STOP = new Set("about across also based build could design develop from have help into maintain manage more other over support than that their them then these they this through using with work would your".split(" "));
const workWords = (text) => new Set((text.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !WORK_STOP.has(w)).map((w) => w.replace(/(?:ing|ed|s)$/, "")));
function responsibilities(jd) {
  const explicit = [], implicit = [];
  let inDuties = false;
  for (const source of jd.split(/\r?\n|(?<=[.!?])\s+|•/)) {
    const line = source.trim().replace(/^[-*]\s*/, "");
    if (!line) continue;
    const heading = DUTIES.exec(line);
    if (heading && (heading[0].length === line.length || line[heading[0].length] === ":")) {
      inDuties = true;
      const inline = line.slice(heading[0].length + 1).trim();
      if (inline) explicit.push(inline);
    } else if (/^[^:]{1,60}:$/.test(line) || (!ACTION.test(line) && line.length < 60 && (REQ_HEADING.test(line) || PERK.test(line)))) {
      inDuties = false;
    } else if (inDuties || ACTION.test(line)) {
      (inDuties ? explicit : implicit).push(line);
    }
  }
  // shortcut: use the first three distinct asks in posting order until hand-labelled responsibility matches are available.
  const seen = new Set();
  return [...explicit, ...implicit].map(workWords).filter((words) => {
    const key = [...words].sort().join(" ");
    if (words.size < 2 || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 3);
}

function responsibilityHits(text, asks) {
  const words = workWords(text);
  return asks.flatMap((ask, i) => {
    const shared = [...ask].filter((word) => words.has(word));
    return shared.length >= 2 && shared.some((word) => !skillsIn(word).size) ? [i] : [];
  });
}

// A soft selection preference, not a hiring score or a replacement for the truth checks.
function bulletEvidence(text, facts) {
  const words = workWords(text);
  const sharesDetail = (values) => values.filter(Boolean).some((value) =>
    [...workWords(value)].filter((word) => words.has(word)).length >= 2);
  const contribution = sharesDetail(facts.map((f) => f.my_part));
  const decision = sharesDetail(facts.flatMap((f) => f.decisions || []));
  const result = sharesDetail(facts.map((f) => f.why));
  const body = text.toLowerCase().replace(/,/g, "");
  const measurement = facts.some((f) => (f.numbers || []).some((n) => {
    const value = String(n.value || "").toLowerCase().replace(/,/g, "").trim();
    if (!/\d/.test(value) || ![...workWords(n.of || "")].some((word) => words.has(word))) return false;
    const pattern = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");
    return new RegExp(`(^|[^a-z0-9])${pattern}(?![a-z0-9])`).test(body);
  }));
  // One supported measurement is enough; a pile of numbers earns no extra preference.
  return {contribution, decision, result, measurement,
    score: 3 * (Number(contribution) + Number(decision) + Number(result) + Number(measurement))};
}

// Split ranked terms into honest gaps and the ones a fact or skills_only entry makes truthful.
function split(ranked, FACTS) {
  const truthful = new Set([...FACTS.facts.flatMap((f) => f.skills), ...FACTS.skills_only.terms]);
  const gaps = ranked.filter((t) => KNOWN().has(t) || !truthful.has(t));
  return { gaps, coverable: ranked.filter((t) => !gaps.includes(t)) };
}

// Everything you may name: what your facts show (and imply), plus the skills you listed, less those you never used.
const mayName = (FACTS) => { const gaps = KNOWN(); return new Set([...withImplied(FACTS.facts.flatMap((f) => f.skills)), ...FACTS.skills_only.terms].filter((t) => !gaps.has(t))); };
// A role's must-haves that you have (K-02): its terms, and its phrases ("data structures") you listed or a fact says.
function mustHaves(spec, FACTS) {
  const ok = mayName(FACTS), said = FACTS.facts.map((f) => f.how).join(" ").toLowerCase(), listed = FACTS.skills_only.phrases || [];
  return { terms: (spec?.terms || []).filter((t) => ok.has(t)), literal: (spec?.literal || []).filter((l) => listed.includes(l) || said.includes(l)) };
}
// SKILLS has at least 3 rows, or as many as you have skills for (S-01).
const CAT = require("../kb/skill_categories.json");
const fewestRows = (FACTS) => { const ok = mayName(FACTS); return Math.min(3, CAT.rows.filter((r) => r.terms.some((t) => ok.has(t))).length); };

// The JD's top 3 terms the lead entry's facts can prove (K-01).
function top3(coverable, FACTS, leadRoles) {
  const leadBacked = new Set(FACTS.facts.filter((f) => leadRoles.includes(f.role)).flatMap((f) => f.skills));
  return coverable.filter((t) => !CONTEXT.has(t) && leadBacked.has(t)).slice(0, 3);
}

// The posting's title in its own words, without level words a headline must not claim ("Senior", "Staff", "II") or
// the team after a comma, dash or bracket: "Senior Data Engineer, Platform" -> "Data Engineer" (L-16).
const LEVEL = /\b(senior|sr|junior|jr|staff|principal|lead|intern(ship)?|new grad(uate)?|entry[- ]level|early career|i{1,3}|iv|\d{4})\b\.?/gi;
// NFKC first: a posting may write its level as a compatibility character ("Software Engineer Ⅰ", Flexport) that the
// resume font has no glyph for, so the parser read "�" (A-04).
const titleCore = (title) => String(title || "").normalize("NFKC").split(/[,(|]|\s[-–—]\s/)[0].replace(LEVEL, " ").replace(/\s+/g, " ").trim();

// Does a bullet carry one of its facts' hooks (the specific problem, decision or surprise)? Two of the hook's longer
// words, by 5-letter stem, must be in the bullet. Shared by resume_lint.js (W-05, W-10), ../generate.js and the
// recruiter's 30-second check.
const HOOK_STOP = new Set("with that from into each every have their when before after only then than also this were been".split(" "));
const stem = (w) => w.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5);
function hookHit(text, facts) {
  const have = new Set(text.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length >= 3).map(stem));
  return facts.some((f) => (f.hook || []).some((h) => {
    const words = h.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length >= 4 && !HOOK_STOP.has(w)).map(stem);
    return words.filter((w) => have.has(w)).length >= Math.min(2, words.length);
  }));
}

// How often a posting talks about a project's subject (facts.json projects.<key>.subject, word starts), leaving out
// sentences about perks and benefits: "health and wellness benefits" says nothing about the work. At 5 or more the
// posting is about that subject (one employer's wellness perks stay at 3). Calibrated on
// every stored posting.
const PERK = /benefit|perk|employee|insurance|dental|vision|401|paid time|pto|well-?being|families|parental|leave|reimburse|stipend|gym|coverage|medical|spending|savings|accommodat|disabilit|equal opportunity/i;
function subjectHits(jd, words) {
  if (!words?.length) return 0;
  const re = new RegExp(`\\b(${words.join("|")})`, "gi");
  return String(jd).split(/(?<=[.!?;])\s+|\r?\n/).filter((s) => !PERK.test(s)).reduce((n, s) => n + (s.match(re) || []).length, 0);
}

// The role profile for a posting (../kb/role_profiles.json, shared with the Inbox): ROLE=<key> overrides, and a title
// no profile knows gets the software_engineer resume. When a title names two specialties ("Data Scientist (Agentic
// AI)") the posting's body decides: the profile whose must-haves it asks for clearly more (15 points of share) wins,
// else the first in order. The generic software_engineer profile never wins that way: a title that names a specialty
// gets the specialty's resume (in a trial on stored postings it took "Full Stack Software Engineer" from full_stack).
const RP = require("../kb/role_profiles.json");
function roleFor(title, jd = "") {
  if (process.env.ROLE) return process.env.ROLE;
  const hits = RP.order.filter((r) => r !== "software_engineer" && new RegExp(RP.profiles[r].match, "i").test(title));
  if (hits.length < 2 || !jd) return hits[0] || "software_engineer";
  const asked = skillsIn(jd), share = (r) => RP.profiles[r].terms.filter((t) => asked.has(t)).length / RP.profiles[r].terms.length;
  return hits.reduce((best, r) => (share(r) > share(best) + 0.15 ? r : best));
}

// F-02: the posting's top 3 asks (practices and domains aside) and the fact that proves each. A SKILLS-only term or a
// known gap proves nothing: there's no job or project behind it ("statistics" is tagged on a fact only by an alias).
function topAsks(jd, FACTS) {
  const factOf = (t) => KNOWN().has(t) ? null : FACTS.facts.find((f) => withImplied(f.skills).has(t))?.id || null;
  return rankTerms(jd).ranked.filter((t) => !CONTEXT.has(t)).slice(0, 3).map((term) => {
    const fact = factOf(term), alt = fact ? null : alternativeOf(jd, term, factOf);
    return alt ? { term, fact: factOf(alt), via: alt } : { term, fact };
  });
}
// "Java, C++, or Python": languages written as alternatives are one ask, met when one of them is proven. New-grad
// postings list languages this way, and Java and C++ were 231 of the 347 "reach out first" verdicts though Python is
// proven. Only languages, and only when nothing but commas, slashes and "or" stand between them ("Python
// through coursework, as well as C, C++, or C#" asks for Python and a C language: not alternatives).
const LANGS = ["python", "java", "c++", "c#", "go", "kotlin", "scala", "rust", "javascript", "typescript", "ruby"];
const LANG_WORD = /\b(python|java|c\+\+|c#|c|go|golang|kotlin|scala|rust|javascript|js|typescript|ts|ruby|swift|php|r)(?![\w+#])/g;
function alternativeOf(jd, term, factOf) {
  if (!LANGS.includes(term)) return null;
  for (const s of jd.split(/\r?\n|(?<=[.;])\s+/)) {
    const terms = [...skillsIn(s)];
    if (!terms.includes(term)) continue;
    const l = s.toLowerCase(), at = (t) => l.indexOf(SKILL_DICT[t][0]);
    for (const other of terms) {
      if (other === term || !LANGS.includes(other) || !factOf(other) || at(term) < 0 || at(other) < 0) continue;
      const [a, b] = [at(term), at(other)].sort((x, y) => x - y), last = b === at(term) ? term : other;
      const list = l.slice(a, b + SKILL_DICT[last][0].length), after = l.slice(b + SKILL_DICT[last][0].length);
      const gaps = list.replace(LANG_WORD, " ");
      if (!/^[\s,/]*((or|and\/or)[\s,/]*)?$/.test(gaps)) continue;
      // Joined by "or" (in the list or just after it: "Python, Java, or C++") or by slashes alone ("Java/Python").
      if (/\bor\b|\//.test(gaps) || /^[\s,]*(or|and\/or)\s+[a-z+#]+/.test(after.replace(LANG_WORD, "x"))) return other;
    }
  }
  return null;
}

// A role's section of ../kb/ROLE_GUIDES.md ("## <role>"), read for prompts: the general lines (Reader, Their words,
// Proof, Avoid), the quoted Avoid words, and the lines that name one fact. Used by ../generate.js (rewrites) and the
// hiring-manager read (apps/server/src/judge.ts).
function roleGuide(role) {
  const md = require("fs").readFileSync(require("path").join(__dirname, "..", "kb", "ROLE_GUIDES.md"), "utf8");
  // Lead options and Angles name one person's facts, so they come from that person's folder, when they wrote any.
  const angles = require("path").join(require("../kb/where.js").KB, "ROLE_ANGLES.md");
  const own = require("fs").existsSync(angles) ? require("fs").readFileSync(angles, "utf8") : "";
  const sec = [md, own].map((t) => t.split(/^## /m).find((s) => s.startsWith(`${role}\n`)) || "").join("\n");
  const readItems = (text) => {
    const items = []; // markdown list items, wrapped lines joined
    for (const l of text.split("\n")) {
      if (/^ {0,2}- /.test(l)) items.push(l.replace(/^ {0,2}- /, ""));
      else if (/^\s+\S/.test(l) && items.length) items[items.length - 1] += " " + l.trim();
    }
    return items;
  };
  const items = readItems(sec);
  const clean = (t) => t.replace(/\*\*|`/g, "");
  // Shared evidence rules reach both writer prompts and the hiring-manager review.
  const shared = readItems(md.split(/^## /m)[0]).filter((t) => t.startsWith("**Evidence**"));
  const general = [...shared, ...items.filter((t) => /^\*\*(Reader|Their words|Proof|Avoid)\*\*/.test(t))].map(clean);
  // Quoted Avoid words ("customer", "production") are refused in a rewrite unless the bullet's own fact says them.
  const avoid = [...(items.find((t) => t.startsWith("**Avoid**")) || "").matchAll(/"([^"]+)"/g)].map((m) => m[1].toLowerCase());
  const leadOptions = [...(items.find((t) => t.startsWith("**Lead options**")) || "").matchAll(/`([\w.-]+)`/g)].map((m) => m[1]);
  return { general, avoid, leadOptions, about: (id) => items.filter((t) => t.includes(`\`${id}\``) && !general.includes(clean(t))).map(clean) };
}

module.exports = { mayName, mustHaves, fewestRows, CONTEXT, rankTerms, split, top3, titleCore, RP, roleFor, topAsks, hookHit, roleGuide, subjectHits, responsibilities, responsibilityHits, bulletEvidence };
