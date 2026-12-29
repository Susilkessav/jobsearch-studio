#!/usr/bin/env node
/*
 * generate.js — writes a tailored resume for one JD, with no hand edits.
 * Usage: node resume/generate.js <jd.txt> <outdir> [--no-polish]
 * Writes <outdir>/main.tex, main.pdf and checks.json; prints a JSON summary as the last stdout line.
 *
 * 1. Draft (no model): pick proven bullets for the posting's work and terms, choose the lead section
 *    (K-01), build SKILLS from truthful JD terms + the
 *    role's must-haves, and render the template you chose.
 * 2. Fit loop: compile + run every check; react to each failure by its rule id (swap a bullet, drop a
 *    term, move \setstretch, add or drop a bullet) until all pass or attempts run out.
 * 3. Polish (local model, optional): for lead-entry bullets missing a JD term their fact backs, ask
 *    Ollama to swap in the JD's words. A rewrite is kept only if every check still passes.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { SKILL_DICT, KNOWN_GAPS, skillsIn, withImplied } = require("./kb/skill_dict.js");
const { rankTerms, split, top3: topTerms, RP, roleFor, hookHit, roleGuide, subjectHits, responsibilities, responsibilityHits, bulletEvidence, CONTEXT, mayName, mustHaves, fewestRows } = require("./checks/jd_terms.js");
const { fitResumeSpacing } = require("./spacing.js");
const { lineFill } = require("./line-width.js");
const you = require("./kb/where.js");
const FACTS = you.facts();
const CAT = require("./kb/skill_categories.json");
const SUMMARIES = you.readJson("summaries.json", {});

const [jdPath, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const POLISH = !process.argv.includes("--no-polish");
const OLLAMA = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const MODEL = process.env.RESUME_MODEL || "qwen3:14b";
if (!jdPath || !outDir) { console.error("Usage: node resume/generate.js <jd.txt> <outdir> [--no-polish]"); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
const TEX = path.join(outDir, "main.tex");
const jd = fs.readFileSync(jdPath, "utf8");
const t0 = Date.now();

// ---- shared helpers (same unwrapping as resume_lint.js) ----
const plain = (s) => s.replace(/\\[a-zA-Z]+(?=\\)/g, " ").replace(/\\%/g, "%").replace(/\\&/g, "&").replace(/\\_/g, "_")
  .replace(/\\[a-zA-Z]+\{([^}]*)\}/g, "$1").replace(/\\[a-zA-Z]+/g, " ").replace(/[{}]/g, " ").replace(/\s+/g, " ").trim();
const { highlight } = require("./highlight");
const texEsc = (s) => s.replace(/&/g, "\\&").replace(/%/g, "\\%").replace(/_/g, "\\_").replace(/#/g, "\\#");

// ---- JD analysis ----
const { weight, ranked } = rankTerms(jd);
const { gaps, coverable } = split(ranked, FACTS);
const title = jd.split(/\r?\n/).slice(0, 4).join(" ");
const roleType = roleFor(title, jd);
const { terms: mustHave, literal: mustLiteral } = mustHaves(RP.profiles[roleType], FACTS); // literal: phrases like "data structures" that aren't skill_dict terms (K-02)
// Keywords you ticked in the resume studio (must.json beside the JD). Only terms your facts prove can be placed;
// they lead the ranking, so bullets that carry them are picked first and they head their SKILLS row.
const MUST_FILE = path.join(path.dirname(jdPath), "must.json");
const mustAsked = fs.existsSync(MUST_FILE) ? JSON.parse(fs.readFileSync(MUST_FILE, "utf8")).filter((t) => typeof t === "string") : [];
const mustPicked = mustAsked.filter((t) => coverable.includes(t));
for (const t of mustPicked) weight[t] = (weight[t] || 0) + 50;
coverable.sort((a, b) => mustPicked.includes(b) - mustPicked.includes(a));
const W = (t) => weight[t] || 0;
// How far the draft may reword your proven bullets toward the posting (mode.json beside the JD; the resume studio sets
// it). truthful: bullets exactly as facts.json words them. balanced (the default, as before): the lead entry's bullets
// take up to 3 of the posting's terms their own fact backs. aggressive: every entry's bullets take every posting term
// their fact backs, and bullets are picked for coverage. In every mode a bullet names only what its fact backs (T-05).
const MODE = (() => { try { const m = JSON.parse(fs.readFileSync(path.join(path.dirname(jdPath), "mode.json"), "utf8"));
  return ["truthful", "balanced", "aggressive"].includes(m) ? m : "balanced"; } catch { return "balanced"; } })();
const AGGRESSIVE = MODE === "aggressive";

// The job's role guide (kb/ROLE_GUIDES.md): who reads this resume, their words, the proof they want, what to avoid, and
// how each fact is told for them. Each rewrite gets the general lines plus the lines naming its own fact. The guide
// picks which true details lead; it is never a fact, so the checks still hold every word to the fact.
const GUIDE = roleGuide(roleType);
const asks = responsibilities(jd);
const roleProof = (id) => GUIDE.leadOptions.includes(id) ? 8 : GUIDE.about(id).length ? 5 : 0;

// ---- candidates: every proven bullet in facts.json ----
const factById = new Map(FACTS.facts.map((f) => [f.id, f]));
// A bullet is a string, or {text, tag} when it proves two facts (tag = "a,b").
const cands = FACTS.facts.flatMap((f) => (f.bullets || []).map((b, i) => {
  const tex = b.text || b, tag = b.tag || f.id;
  const text = plain(tex);
  const terms = skillsIn(text);
  const hooked = hookHit(text, [f]);
  const backed = withImplied(f.skills);
  // Repeating a tool in the posting must not drown out proof of the actual work.
  const keywordMatch = [...terms].reduce((s, t) => s + Math.min(W(t), 3), 0)
    + (AGGRESSIVE ? 1 : 0.25) * coverable.filter((t) => backed.has(t))
      .reduce((s, t) => s + Math.min(W(t), 3), 0);
  const requested = mustPicked.reduce((s, t) => s + (terms.has(t) ? 50 : 0)
    + (backed.has(t) ? (AGGRESSIVE ? 50 : 12.5) : 0), 0);
  return { key: `${f.id}#${i}`, id: f.id, tag, role: f.role, tex, text, terms, hooked,
    asks: responsibilityHits(text, asks), roleProof: Math.max(...tag.split(",").map(roleProof)),
    evidence: bulletEvidence(text, tag.split(",").map((id) => factById.get(id)).filter(Boolean)),
    verb: (text.match(/^([A-Za-z-]+)/) || [])[1]?.toLowerCase(),
    score: keywordMatch + requested + (hooked ? 2 : 0) + (f.resume_priority || 0) * 8 };
}))
  // A bullet naming a term its facts aren't tagged with always fails T-05, so it is never planned with: the lead was
  // chosen for such bullets, which were then swapped out along with its K-01 terms (Plaud).
  .filter((c) => { const ok = withImplied(c.tag.split(",").flatMap((id) => factById.get(id)?.skills || [])); return [...c.terms].every((t) => ok.has(t)); });
const banned = new Set();
const STOP = new Set("with from into that then each than over their this were been after before only also across".split(" "));
const wordSet = (t) => new Set((t.toLowerCase().match(/[a-z0-9]{4,}/g) || []).filter((w) => !STOP.has(w)));
// Two phrasings of one fact ("Wrote Python log parsing..." twice) read as padding; distinct stories from one fact don't.
const similar = (a, b) => { const A = wordSet(a.text), B = wordSet(b.text); let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size) > 0.4; };
// Separate facts can describe the same measured result with different words; show it once per role.
const sameResult = (a, b) => a.role === b.role && (
  (similar(a, b) && (a.text.match(/\d+%/g) || []).some((n) =>
    (b.text.match(/\d+%/g) || []).includes(n)))
  || (a.id !== b.id && (factById.get(a.id)?.numbers || []).some((n) =>
    /%/.test(n.value) && (factById.get(b.id)?.numbers || []).some((m) =>
      n.value === m.value && [...wordSet(n.of)].filter((w) => wordSet(m.of).has(w)).length >= 2))));
// May c join the bullets already picked? No near-duplicate of the same fact, and W-24: one fact behind at most 2 bullets (a third tells the same story again).
const factsOf = (c) => c.tag.split(",");
const allowed = (c, picked) => !picked.some((p) => p.key === c.key || (p.id === c.id && similar(p, c)) || sameResult(p, c))
  && factsOf(c).every((id) => picked.filter((p) => factsOf(p).includes(id)).length < 2);
// Soft preferences: distinct percentages (W-12), no term in too many bullets (W-09), no verb opening more than two.
function penalty(c, picked) {
  const pcts = new Set(picked.flatMap((p) => p.text.match(/\d+%/g) || []));
  const use = {}; for (const p of picked) for (const t of p.terms) use[t] = (use[t] || 0) + 1;
  const repeated = factsOf(c).some((id) => picked.some((p) => factsOf(p).includes(id)));
  return (repeated ? 5 + (factById.get(c.id)?.resume_priority || 0) * 8 : 0)
    + ((c.text.match(/\d+%/g) || []).some((x) => pcts.has(x)) ? 3 : 0)
    + [...c.terms].filter((t) => (use[t] || 0) >= 3).length
    + (picked.filter((p) => p.verb === c.verb).length >= 2 ? 60 : 0); // W-03: a third "Developed" only when nothing else is left
}
const byRole = (role) => cands.filter((c) => c.role === role && !banned.has(c.key));
const roleHasHooks = (role) => FACTS.facts.some((f) => f.role === role && (f.hook || []).length);
const NEW_TERM = 8;
const evidenceScore = (c, covered) => c.asks.reduce((n, id) => n + (covered.has(id) ? 6 : 18), 0)
  + c.evidence.score + c.roleProof + c.score;

// A bullet that says a main term of the posting no picked bullet says yet comes first: otherwise bullets repeat the same
// tools while others your facts prove go unsaid. Practices ("cross-functional") don't count: filler.
const TOP = new Set(ranked.filter((t) => !CAT.never.includes(t) && !CONTEXT.has(t)).slice(0, 20));
const newTerms = (c, picked) => NEW_TERM * [...c.terms].filter((t) => TOP.has(t) && !picked.some((p) => p.terms.has(t))).length;

function entryScore(pool) {
  const chosen = [], covered = new Set();
  let score = 0;
  for (let i = 0; i < 3; i++) {
    const rank = (c) => evidenceScore(c, covered) - penalty(c, chosen);
    const next = pool.filter((c) => allowed(c, chosen)).sort((a, b) => rank(b) - rank(a))[0];
    if (!next) break;
    score += rank(next);
    next.asks.forEach((id) => covered.add(id));
    chosen.push(next);
  }
  return score;
}

// Bullets per entry follow how much you have. A full history: 4 for your newest job, 3 for the others, 2 for volunteer
// work, 3 a project. A short one gets more in each, and the fit loop adds or removes to fill one page. Jobs are listed
// your newest paid employer first, volunteer work last, so the paid work picks its verbs first; the page is newest first.
const LEAD = you.leadJobs(FACTS), jobs = you.employers(FACTS).flatMap((e) => e.roles);
const projectKeys = you.projects(FACTS).filter((k) => byRole(`project:${k}`).length >= 2);
const short = jobs.length + Math.min(2, projectKeys.length) <= 4;
const WORK = [...LEAD, ...jobs.filter((r) => !LEAD.includes(r) && !FACTS.roles[r].volunteer), ...jobs.filter((r) => !LEAD.includes(r) && FACTS.roles[r].volunteer)]
  .map((role) => ({ role, n: (FACTS.roles[role].volunteer ? 2 : role === LEAD[0] ? 4 : 3) + (short ? 1 : 0) }));
const PER_PROJECT = 3;
if (!WORK.length && !projectKeys.length) { console.error("Your facts have no approved lines yet, so there is nothing to put on a resume."); process.exit(2); }
// Prefer a project that proves the posting's breadth over unrelated accomplishments with many measurements.
const projScore = (k) => entryScore(byRole(`project:${k}`)) + 3 * new Set(FACTS.facts
  .filter((f) => f.role === `project:${k}`).flatMap((f) => f.skills).filter((t) => W(t) > 0)).size;
// The projects you marked for this role ("roles" in the project's entry) come first, the posting ordering them; others fill only after. Scored by
// the posting's words alone, an iPhone app with many generic terms outranked the forecasting projects on a data
// scientist resume. A project from outside the pool joins it when the posting is about that project's subject:
// a health company's product analyst page shows the health app, not only the role's forecasting projects.
const PROFILE = RP.profiles[roleType] || {};
const onSubject = (k) => subjectHits(jd, FACTS.projects[k].subject) >= 5;
const prefRank = (k) => ((FACTS.projects[k].roles || []).includes(roleType) || onSubject(k) ? 0 : Infinity);
// ---- choose the lead, keeping the first entry's required keyword coverage (K-01) ----
const reach = (roles) => {
  if (!roles[0]) return { t3: [], hits: 0 };
  const t3 = topTerms(coverable, FACTS, roles);
  const can = new Set(cands.filter((c) => c.role === roles[0]).flatMap((c) => [...c.terms]));
  if (roles[0].startsWith("project:")) for (const f of FACTS.facts.filter((x) => x.role === roles[0])) for (const s of f.skills) if (CAT.tools.includes(s)) can.add(s);
  return { t3, hits: t3.filter((t) => can.has(t)).length };
};
// A highly scored project is a poor lead when its approved wording cannot pass K-01.
const projOrder = () => [...projectKeys].sort((a, b) => prefRank(a) - prefRank(b)
  || reach([`project:${b}`]).hits - reach([`project:${a}`]).hits || projScore(b) - projScore(a));
const bestProject = projOrder()[0];
const workReach = reach(LEAD), projReach = reach(bestProject ? [`project:${bestProject}`] : []);
const workScore = entryScore(LEAD.flatMap(byRole)), projLeadScore = bestProject ? projScore(bestProject) : 0;
const projectsFirstByType = RP.profiles[roleType]?.lead === "projects";
const both = WORK.length && bestProject;
let lead = !both ? (bestProject ? "projects" : "work") : projReach.hits !== workReach.hits ? (projReach.hits > workReach.hits ? "projects" : "work")
  : projLeadScore !== workScore ? (projLeadScore > workScore ? "projects" : "work") : projectsFirstByType ? "projects" : "work";

// ---- display spelling: a curated name per term (kb/skill_categories.json), in the JD's own casing when
// the JD writes that same name (S-03). Raw aliases ("microservice", "warehouse") never reach the page.
const factText = FACTS.facts.map((f) => `${f.how} ${(f.bullets || []).map((b) => b.text || b).join(" ")}`).join(" \n ");
function display(term) {
  const name = CAT.display[term] || term;
  const m = new RegExp(`(?<![A-Za-z0-9+#/.])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9+#/])`, "i").exec(jd);
  return m ? m[0] : name;
}

// ---- pick bullets ----
let plan; // {work: {role: [cand]}, projects: [{key, bullets:[cand], stack:[term]}]}
const leftOut = new Set(); // your oldest jobs, when they don't fit one page
function pick(firstProject) {
  const picked = [], leadPicked = []; // leadPicked: bullets already in the K-01 first entry
  const choose = (role, n, t3) => {
    const pool = byRole(role);
    const out = [];
    const hits = (c) => (t3 || []).filter((t) => c.terms.has(t) && ![...out, ...leadPicked].some((o) => o.terms.has(t))).length;
    const rank = (c, covered) => hits(c) * 10 + newTerms(c, picked) + evidenceScore(c, covered) - penalty(c, picked);
    const best = (pred) => {
      const covered = new Set(picked.flatMap((c) => c.asks));
      return pool.filter((c) => pred(c) && allowed(c, picked)).sort((a, b) => rank(b, covered) - rank(a, covered))[0];
    };
    if (roleHasHooks(role)) { const first = best((c) => c.hooked); if (first) { out.push(first); picked.push(first); } }
    while (out.length < n) { const next = best(() => true); if (!next) break; out.push(next); picked.push(next); }
    if (t3) leadPicked.push(...out);
    return out;
  };
  const prev = plan;
  const work = {}, projects = [];
  // Two relevant projects leave room for the work history and readable spacing.
  const order = projOrder();
  const projKeys = prev ? prev.projects.map((p) => p.key)
    : (firstProject ? [firstProject, ...order.filter((k) => k !== firstProject)] : order).slice(0, 2);
  const leadT3 = lead === "work" || !projKeys.length ? workReach.t3 : topTerms(coverable, FACTS, [`project:${projKeys[0]}`]);
  const fill = () => {
    const shown = WORK.filter((w) => !leftOut.has(w.role));
    if (lead === "work") for (const w of shown) if (LEAD.includes(w.role)) work[w.role] = choose(w.role, w.n, leadT3);
    projKeys.forEach((k, i) => projects.push({ key: k, bullets: choose(`project:${k}`, PER_PROJECT, i === 0 && lead === "projects" ? leadT3 : null) }));
    for (const w of shown) if (!work[w.role]) work[w.role] = choose(w.role, w.n, null);
  };
  fill();
  for (const p of projects) p.stack = stackFor(p.key, prev?.projects.find((q) => q.key === p.key)?.stack?.length);
  plan = { work, projects };
}
function stackFor(key, n = 4) {
  const facts = FACTS.facts.filter((f) => f.role === `project:${key}`);
  const freq = {};
  for (const f of facts) for (const s of f.skills) if (CAT.tools.includes(s)) freq[s] = (freq[s] || 0) + 1;
  return Object.keys(freq).sort((a, b) => W(b) - W(a) || freq[b] - freq[a]).slice(0, n);
}

function pickFeasibleLead() {
  pick();
  if (lead !== "projects") return;
  const initial = plan;
  const usable = () => {
    const p = plan.projects[0], wanted = topTerms(coverable, FACTS, [`project:${p.key}`]);
    const shown = new Set([...p.stack, ...p.bullets.flatMap((c) => [...c.terms])]);
    return wanted.length < 2 || wanted.filter((t) => shown.has(t)).length >= 2;
  };
  if (usable()) return;
  // Hooks, verb limits and fitting alternatives can prevent the theoretical coverage from being selected.
  for (const key of projOrder().filter((k) => k !== initial.projects[0].key
    && prefRank(k) === prefRank(initial.projects[0].key))) {
    plan = undefined; pick(key);
    if (usable()) return;
  }
  plan = initial;
}

// Keep SKILLS focused on the posting and role; secondary bullets already show their own tools.
// ---- SKILLS rows ----
const dropped = new Set(), mine = mayName(FACTS);
function skillRows() {
  const terms = [...new Set([...coverable, ...mustHave])].filter((t) => !KNOWN_GAPS.has(t) && !CAT.never.includes(t) && !dropped.has(t));
  let rows = CAT.rows.map((r) => ({ label: r.label, into: r.into, terms: terms.filter((t) => r.terms.includes(t)) })).filter((r) => r.terms.length);
  // A posting that asks for little you have still gets a full SKILLS section: your own most-used skills fill it.
  if (rows.length < fewestRows(FACTS)) {
    const uses = (t) => FACTS.facts.filter((f) => f.skills.includes(t)).length;
    rows.push(...CAT.rows.filter((r) => !rows.some((x) => x.label === r.label))
      .map((r) => ({ label: r.label, into: r.into, terms: r.terms.filter((t) => mine.has(t) && !CAT.never.includes(t) && !dropped.has(t)).sort((a, b) => uses(b) - uses(a)).slice(0, 6) }))
      .filter((r) => r.terms.length).sort((a, b) => b.terms.length - a.terms.length).slice(0, fewestRows(FACTS) - rows.length));
  }
  const uncategorized = terms.filter((t) => !CAT.rows.some((r) => r.terms.includes(t)));
  if (uncategorized.length) (rows.find((r) => r.label === "Software Engineering") || rows[rows.length - 1]).terms.push(...uncategorized);
  // Merge small groups rather than spend a full row on one or two terms.
  while (rows.length > 4) {
    const small = rows.filter((r) => r.label !== "Languages").sort((a, b) => a.terms.length - b.terms.length)[0];
    const target = rows.find((r) => r.label === small.into && r !== small)
      || rows.find((r) => r.label === "Software Engineering" && r !== small)
      || rows.find((r) => r.label === "Cloud & DevOps" && r !== small)
      || rows.find((r) => r !== small && r.label !== "Languages");
    target.terms.push(...small.terms); rows = rows.filter((r) => r !== small);
  }
  // Languages first, then the role's rows (a pool: an analyst's Analytics and Databases before Cloud & DevOps), the
  // posting's weight ordering them, then the rest by the posting's weight.
  const rank = (t) => -W(t), roleRow = (r) => ((PROFILE.rows || []).includes(r.label) ? 0 : 1);
  rows.sort((a, b) => (a.label === "Languages" ? -1 : b.label === "Languages" ? 1 : roleRow(a) - roleRow(b) || Math.min(...a.terms.map(rank)) - Math.min(...b.terms.map(rank))));
  const lit = mustLiteral.filter((l) => !rows.some((r) => r.terms.some((t) => display(t).toLowerCase() === l.toLowerCase())));
  return rows.map((r, i) => {
    const names = [...new Set([...r.terms.sort((a, b) => W(b) - W(a)).map(display), ...(r.label === (rows.find((x) => x.label === "Software Engineering") || rows[rows.length - 1]).label ? lit : [])])];
    names[0] = names[0].charAt(0).toUpperCase() + names[0].slice(1);
    // \mbox keeps each name whole: TeX would otherwise hyphenate "algo-rithms" or break "object-\noriented design" (A-08, K-02).
    return `${texEsc(r.label)} & ${names.map((n) => `\\mbox{${texEsc(n)}}`).join(", ")}. \\\\`;
  });
}

// ---- render ----
const template = you.template().replace("%%HEADER%%", () => you.headerTex());
const page = you.layout(template);
let stretch = page.stretch; // the template's own; lowered only when the page runs over
const items = (list) => ["\\begin{itemize}", ...list.map((c) => `\\item ${highlight(c.tex)} % f:${c.tag}`), "\\end{itemize}"];
function render() {
  const work = [];
  // Newest first, one header line per employer with each job there under it.
  for (const e of you.employers(FACTS)) {
    const roles = e.roles.filter((r) => plan.work[r]?.length);
    if (!roles.length) continue;
    const about = FACTS.roles[roles[0]].employer_line;
    work.push(work.length ? "\\vspace{0pt}" : "\\section{WORK EXPERIENCE}\n\\vspace{1pt}",
      `\\textbf{${texEsc(e.employer)}}${about ? ` -- \\textit{${texEsc(about)}}` : ""} \\hfill ${texEsc(FACTS.roles[roles[0]].location || "")} \\\\`);
    for (const role of roles) {
      const r = FACTS.roles[role], note = r.volunteer ? "Volunteer" : r.title_note;
      work.push(`\\textit{${texEsc(r.title)}}${note ? ` -- ${texEsc(note)}` : ""} \\hfill \\textbf{${r.dates}}`, ...items(plan.work[role]));
    }
  }
  const projects = plan.projects.length ? ["\\section{PROJECTS}"] : [];
  plan.projects.forEach((p, i) => {
    const P = FACTS.projects[p.key];
    const parts = [`\\textbf{${texEsc(P.name)}}${P.descriptor ? ` -- ${texEsc(P.descriptor)}` : ""}`];
    if (p.stack.length) parts.push(`\\textit{${p.stack.map((t) => texEsc(display(t))).join(", ")}}`);
    if (P.repo) parts.push(`\\href{${P.repo}}{\\textbf{\\color{blue}GitHub}}`); // a private project has no link
    if (P.demo) parts.push(`\\href{${P.demo}}{\\textbf{\\color{blue}Demo Video}}`);
    if (P.live) parts.push(`\\href{${P.live}}{\\textbf{\\color{blue}Live}}`);
    if (i) projects.push("\\vspace{0pt}");
    projects.push(parts.join(" \\;|\\; ") + (P.dates ? ` \\hfill \\textbf{${P.dates}}` : ""), ...items(p.bullets));
  });
  const skills = ["\\section{SKILLS}", "\\begin{tabularx}{\\textwidth}{@{} >{\\itshape}l @{\\hspace{5pt}:\\hspace{5pt}} X @{}}", ...skillRows(), "\\end{tabularx}"];
  // SUMMARY above SKILLS: the role family's fixed text, only once you approved it (L-02).
  const sum = SUMMARIES[roleType];
  const summary = sum?.approved && sum.text ? ["\\section{SUMMARY}", texEsc(sum.text)] : [];
  const body = [...summary, ...(lead === "work" ? [...skills, ...work, ...projects] : [...skills, ...projects, ...work])];
  // No headline under the contact line (L-16).
  return template.replace(/\\setstretch\{[\d.]+\}/, `\\setstretch{${stretch.toFixed(2)}}`).replace("%%SECTIONS%%", () => [...body, ...closing()].join("\n"));
}
// The last sections, each only when you have it: a line per item, as your entries/_shared.json words it.
function closing() {
  const row = (name, rest, dates) => `\\textbf{${texEsc(name)}}${rest ? ` -- ${texEsc(rest)}` : ""}${dates ? ` \\hfill \\textbf{${dates}}` : ""}`;
  const section = (title, rows) => (rows.length ? [`\\section{${title}}`, rows.join(" \\\\\n")] : []);
  return [
    ...section("PUBLICATIONS", (FACTS.publications || []).map((p) => `\\textbf{${texEsc(p.title)}} --- ${texEsc(p.venue)} (${p.year})`)),
    ...section("CERTIFICATIONS", (FACTS.certifications || []).map((c) => row(c.name, c.issuer, c.dates))),
    ...section("EDUCATION", (FACTS.education || []).map((e) => row(e.school, e.degree, e.dates))),
  ];
}

// ---- checks ----
function checks(net = false) {
  const node = (script, ...args) => spawnSync(process.execPath, [path.join(__dirname, "checks", script), ...args], { encoding: "utf8", env: { ...process.env, ...(net ? {} : { NO_NET: "1" }) } });
  const lint = node("resume_lint.js", TEX), gap = node("keyword_gap.js", TEX, jdPath), ats = node("ats_parse.js", TEX);
  const out = lint.stdout + gap.stdout + ats.stdout;
  const fails = out.split("\n").filter((l) => /✗ \[[A-Z]-\d\d\]/.test(l)).map((l) => l.trim());
  const pageFill = Number((out.match(/Page fill: (\d+)%|Page is (\d+)% full/) || []).slice(1).find(Boolean) || 0);
  const pages = Number((out.match(/Pages: (\d+)/) || [])[1] || 0);
  return { ok: lint.status === 0 && gap.status === 0 && ats.status === 0, fails, out, pageFill, pages,
    warnings: out.split("\n").filter((l) => /^\s*!/.test(l)).map((l) => l.trim()) };
}
const ids = (fails) => new Set(fails.map((f) => (f.match(/\[([A-Z]-\d\d)\]/) || [])[1]).filter(Boolean));
const allPicked = () => [...Object.values(plan.work).flat(), ...plan.projects.flatMap((p) => p.bullets)];
const findBullet = (line) => {
  const q = (line.match(/"([^"]{20,})"/g) || [])
    .map((s) => s.slice(1, -1).replace(/\.\.\.$/, "").replace(/^•\s*/, "")).pop();
  return q && allPicked().find((c) => c.text.startsWith(q) || plain(c.tex).toLowerCase().startsWith(q.toLowerCase()) || c.text.includes(q.slice(0, 50)));
};
const entries = () => [...WORK.filter((w) => plan.work[w.role]).map((w) => ({ list: plan.work[w.role], role: w.role, lead: lead === "work" && w.role === LEAD[0] })),
  ...plan.projects.map((p, i) => ({ list: p.bullets, role: `project:${p.key}`, lead: lead === "projects" && i === 0 }))];
// Too long at the tightest spacing: the last project goes first, then the last bullet of the longest entry, then your
// oldest job outside the first entry.
function shorten() {
  if (plan.projects.length > you.fewestProjects(FACTS) && plan.projects.length > (lead === "projects" ? 1 : 0)) { plan.projects.pop(); return true; }
  const long = entries().filter((e) => e.list.length > 3).sort((a, b) => b.list.length - a.list.length)[0];
  if (long) { long.list.pop(); return true; }
  const old = jobs.filter((r) => plan.work[r] && !LEAD.includes(r)).pop();
  if (!old || jobs.filter((r) => plan.work[r]).length <= 3) return false;
  leftOut.add(old); delete plan.work[old];
  return true;
}
// Too short at the loosest: the best bullet not used yet goes to the entry that can take one more.
function lengthen() {
  const all = entries(), picked = allPicked(), covered = new Set(picked.flatMap((x) => x.asks)), most = you.mostBullets(all.length);
  const next = all.filter((e) => e.list.length < most).flatMap((e) => byRole(e.role).filter((c) => allowed(c, picked)).map((c) => ({ e, c, s: evidenceScore(c, covered) - penalty(c, picked) - 4 * e.list.length })))
    .sort((a, b) => b.s - a.s)[0];
  if (next) next.e.list.push(next.c);
  return !!next;
}
const leadRoles = () => (lead === "work" ? LEAD : [`project:${plan.projects[0].key}`]);
const leadBullets = () => entries().filter((e) => leadRoles().includes(e.role)).flatMap((e) => e.list);
function replaceBullet(c) {
  banned.add(c.key);
  const e = entries().find((x) => x.list.includes(c));
  const i = e.list.indexOf(c);
  const picked = allPicked().filter((x) => x !== c);
  const pool = byRole(e.role).filter((x) => allowed(x, picked) && (i > 0 || !roleHasHooks(e.role) || x.hooked));
  // In the first entry, a replacement that keeps its top terms (K-01) comes before a better-scored one.
  const rest = leadBullets().filter((x) => x !== c);
  const keeps = leadRoles().includes(e.role) ? topTerms(coverable, FACTS, leadRoles()).filter((t) => !rest.some((x) => x.terms.has(t))) : [];
  const covered = new Set(picked.flatMap((x) => x.asks));
  const rank = (x) => keeps.filter((t) => x.terms.has(t)).length * 1000 + newTerms(x, picked) + evidenceScore(x, covered) - penalty(x, picked);
  const next = pool.sort((a, b) => rank(b) - rank(a))[0];
  // Nothing left to swap in: the entry goes on without it, as long as two bullets stay.
  if (!next) { if (e.list.length <= 2) return false; e.list.splice(i, 1); return true; }
  e.list[i] = next;
  return true;
}

// ---- fit loop ----
pickFeasibleLead();
const log = [];
const leadHits = {}; // top terms found with each lead tried (K-01)
let good = null; // the last page that passed every check
let res, attempt = 0, triedOtherLead = false, leadSettled = false;
const switchLead = () => { lead = lead === "work" ? "projects" : "work"; plan = undefined; pickFeasibleLead(); };
for (; attempt < 24; attempt++) {
  fs.writeFileSync(TEX, render());
  res = checks();
  const f = ids(res.fails);
  log.push({ attempt, stretch: +stretch.toFixed(2), pages: res.pages, pageFill: res.pageFill, fails: [...f] });
  if (res.ok) {
    // One page that passes. Room left and more to tell: try one more bullet, keeping this page in case it doesn't fit.
    good = { stretch, lead, work: Object.fromEntries(Object.entries(plan.work).map(([k, v]) => [k, [...v]])), projects: plan.projects.map((p) => ({ ...p, bullets: [...p.bullets], stack: [...p.stack] })) };
    if (res.pageFill < 90 && lengthen()) continue;
    break;
  }
  if (good) break;
  let acted = false;
  // Content first: a bullet the checks reject is swapped for the next best proven one.
  for (const line of res.fails) {
    const id = (line.match(/\[([A-Z]-\d\d)\]/) || [])[1];
    if (/^(T-0[1-8]|W-0[1-5]|P-0[45]|A-05)$/.test(id)) { const c = findBullet(line); if (c && replaceBullet(c)) acted = true; }
    if (id === "T-10") { const term = (line.match(/SKILLS lists "([^"]+)"/) || [])[1]; if (term) { dropped.add(term); acted = true; } }
    if (id === "T-09" || id === "P-07") { const p = plan.projects.filter((x) => x.stack.length > 2).sort((a, b) => b.stack.length - a.stack.length)[0]; if (p) { p.stack.pop(); acted = true; } }
  }
  // K-01: try the other lead once. If it fails too, go back unless it shows more of the top terms: the first choice
  // matches the posting better, and it is picked again without the bullets rejected meanwhile.
  if (f.has("K-01") && both && !leadSettled) {
    leadHits[lead] = ((res.out.match(/-> found \[([^\]]*)\]/) || [])[1] || "").split(",").filter((t) => t.trim()).length;
    const other = lead === "work" ? "projects" : "work";
    const could = { work: workReach.hits, projects: projReach.hits };
    // K-01 asks less of an entry that could never show two top terms, so that one would pass while saying less: stay
    // with this lead and pick it again without the rejected bullets.
    if (!triedOtherLead && could[other] < 2 && could[lead] >= 2) { leadSettled = true; plan = undefined; pickFeasibleLead(); acted = true; }
    else if (!triedOtherLead) { triedOtherLead = true; switchLead(); acted = true; }
    else { leadSettled = true; if (leadHits[other] >= leadHits[lead]) { switchLead(); acted = true; } }
  }
  if (acted) continue;
  // Then fit: one page (P-02), 90%+ full (P-06).
  if (f.has("P-02") || res.pages > 1) { if (stretch > page.min + 0.02) stretch = Math.max(page.min, stretch - 0.08); else if (!shorten()) break; continue; }
  if (f.has("P-06") && stretch < page.max) { stretch = Math.min(page.max, stretch + 0.06); continue; }
  if (f.has("P-06") && lengthen()) continue;
  break; // a failure the loop has no move for (e.g. P-03, A-02): report it
}

if (good && !res.ok) {
  ({ stretch, lead } = good); plan = { work: good.work, projects: good.projects };
  fs.writeFileSync(TEX, render()); res = checks();
}

function improveSpacing() {
  const fit = fitResumeSpacing(stretch, res, (candidate) => {
    stretch = candidate;
    fs.writeFileSync(TEX, render());
    const trial = checks();
    log.push({ phase: "spacing", stretch, pages: trial.pages, pageFill: trial.pageFill, fails: [...ids(trial.fails)] });
    return trial;
  }, page.max);
  if (stretch !== fit.stretch) {
    stretch = fit.stretch;
    fs.writeFileSync(TEX, render());
  }
  res = fit.result;
}

// ---- polish (optional): bullets that miss a JD term their fact backs (the lead entry; every entry when aggressive) ----
const polish = { model: MODEL, tried: 0, accepted: 0, ms: 0, skipped: null, results: [] };
async function ollama(prompt) {
  written.calls++;
  const token = process.env.STUDIO_RESUME_WRITER;
  const headers = { "content-type": "application/json", ...(token ? { "x-studio-resume-writer": token } : {}) };
  const r = await fetch(`${OLLAMA}/api/chat`, { method: "POST", headers, signal: AbortSignal.timeout(120000),
    // Same keep_alive and context size as Studio's model calls (models.ts OLLAMA_OPTIONS): a different context size
    // makes Ollama load a second copy, which waits for the first to unload (a writer run sat 15 minutes on it).
    body: JSON.stringify({ model: MODEL, stream: false, think: false, keep_alive: "5m", options: { temperature: 0.2, num_ctx: 16384 }, messages: [{ role: "user", content: prompt }] }) });
  if (!r.ok) throw new Error(`Ollama ${r.status}`);
  return (await r.json()).message.content.trim().split("\n").map((l) => l.trim()).filter(Boolean);
}
// What a rewrite must not do, read without building the page: the reasons the checks rejected almost every aggressive
// rewrite (lines that wrap or fall short, invented numbers, "Python-based", a dropped term, a lost opening).
// Said back to the model at once, so a round costs one model call instead of a TeX build. Every rewrite that passes
// still goes through all the checks.
const digits = (t) => (t.match(/\d[\d,]*(?:\.\d+)?/g) || []).map((d) => d.replace(/,/g, ""));
// The room a rewrite of this bullet has: the printed lines it takes now, at most what the template allows, so a rewrite
// never makes the page longer. In characters too, the only length a model can work with.
function roomFor(c, t = c.text) {
  const now = lineFill(plain(c.tex), page), rows = page.oneLine || now <= 1 ? 1 : 2;
  const fill = lineFill(t, page) / (rows === 1 ? 1 : 1.96); // a line break wastes part of a word
  const most = Math.floor(t.length / fill);
  return { rows, fill, now: rows === 1 ? now : now / 1.96, most, lo: page.oneLine ? Math.ceil(most * 0.92) : Math.min(c.text.length - 8, most - 20), hi: most - 2 };
}
const printed = (rows) => (rows === 1 ? "one printed line" : "two printed lines");
function precheck(c, t, want, fact, backed) {
  const why = [], terms = skillsIn(t), had = new Set(digits(c.text)), extra = [...new Set(digits(t).filter((d) => !had.has(d)))];
  // Measured as printed. The estimate can be 2% off, so a line that close, or no longer than the approved one it
  // replaces, is built and the page decides (P-04). Only a one-line layout asks for a full line (P-05).
  const { fill, now, most, rows } = roomFor(c, t);
  if (fill > Math.max(1.02, now)) why.push(`it is ${t.length} characters; at most ${most} fit ${printed(rows)}, so cut ${Math.max(1, t.length - most)}`);
  if (page.oneLine && fill < 0.9) why.push(`it is ${t.length} characters; it needs at least ${Math.ceil(most * 0.9)} to fill the line, so bring in one more true detail of the fact`);
  if (extra.length) why.push(`it adds the number(s) ${extra.join(", ")}; use only ${[...had].join(", ") || "no numbers"}`);
  if (/\b[\w.+#]+-(based|driven|powered|enabled|backed)\b/i.test(t)) why.push('never write "X-based" or "X-driven"; say "in X" or "with X"');
  const unbacked = [...terms].filter((x) => !backed.has(x));
  if (unbacked.length) why.push(`it names ${unbacked.map(display).join(", ")}, which this work's facts don't show`);
  if (want.length && !want.some((w) => terms.has(w))) why.push(`it does not use ${want.map(display).join(" or ")}`);
  const elsewhere = new Set(allPicked().filter((x) => x.key !== c.key).flatMap((x) => [...x.terms]));
  const lost = [...c.terms].filter((x) => !terms.has(x) && !elsewhere.has(x));
  if (lost.length) why.push(`it drops ${lost.map(display).join(", ")}, which no other bullet names`);
  if (c.hooked && !hookHit(t, [fact])) why.push("it loses the opening about the problem or decision; keep that clause");
  const said = `${fact.how} ${fact.why} ${(fact.numbers || []).map((n) => n.of).join(" ")} ${(fact.bullets || []).map((b) => b.text || b).join(" ")}`.toLowerCase();
  const avoided = GUIDE.avoid.filter((a) => t.toLowerCase().includes(a) && !said.includes(a));
  if (avoided.length) why.push(`it says ${avoided.map((a) => `"${a}"`).join(", ")}, which this work's fact doesn't say and this role's reader would take as a claim`);
  return why;
}
// The model's versions, one a line, without its numbering or a "% f:" tag. A plain "30%" is a percentage, not the start
// of a LaTeX comment: read as one, it cut "cutting deployment time 30% and ..." off at the 30.
const versions = (lines, least) => lines.map((l) => l.replace(/(\d)%/g, "$1\\%").replace(/^\s*(\d+[.)]\s*)?(\\item\s*)?[-•*]?\s*/, "").replace(/\s*(?<!\\)%.*$/, "").trim())
  .filter((l) => !/:\s*$/.test(l) && l.length > least);
// Too long and nothing else wrong: ask for the same sentence cut down, which models do far better than a new try. The
// cuts come back checked, first in line.
async function cutLong(tried, c, check) {
  if (tried.some((x) => !x.why.length)) return tried;
  const long = tried.filter((x) => x.why.length === 1 && /at most \d+ fit/.test(x.why[0])).sort((a, b) => a.o.length - b.o.length)[0];
  if (!long) return tried;
  const t = plain(long.o), { most } = roomFor(c, t), words = Math.floor(t.split(/\s+/).length * most * 0.97 / t.length);
  try {
    const cut = versions(await ollama(`Shorten this resume bullet to ${words - 2} to ${words} words (${Math.ceil(most * 0.91)} to ${most - 2} characters) by removing the least important clause or detail. Add nothing. Keep every number, keep the opening verb, keep LaTeX as written. Write 3 shortened versions, one per line, nothing else.\n\n${long.o}`), 40).slice(0, 8);
    return [...cut.map((o) => ({ o, why: check(o) })), ...tried];
  } catch { return tried; } // keep the long ones; the round reports why
}
async function polishLead() {
  if (MODE === "truthful") { polish.skipped = "truthful mode: bullets as your facts word them"; return; }
  if (!POLISH) { polish.skipped = "--no-polish"; return; }
  if (!res.ok) { polish.skipped = "draft did not pass the checks"; return; }
  const up = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok).catch(() => false);
  if (!up) { polish.skipped = "Ollama not running"; return; }
  const p0 = Date.now();
  // Balanced: the lead entry's bullets take up to 3 weighty terms their fact backs. Aggressive: every entry, aiming
  // only at posting terms its fact backs that no bullet says yet (the ones that change coverage), two at a time,
  // at most 14 bullets. In both, a keyword you ticked that no bullet says yet goes into the bullet whose fact backs
  // it, in any entry (a project's RAG or AI agents, not only the lead job), not only into SKILLS.
  // Practices ("cross-functional") are aimed at only when you ticked them: they read as filler in a bullet.
  for (const e of entries()) for (let i = 0; i < e.list.length; i++) {
    const c = e.list[i], fact = factById.get(c.id);
    const backed = withImplied(String(c.tag).split(",").map((id) => factById.get(id)).filter(Boolean).flatMap((f) => f.skills)), said = new Set(allPicked().flatMap((x) => [...x.terms]));
    const ticked = mustPicked.filter((t) => backed.has(t) && !said.has(t) && !CAT.never.includes(t));
    if (!AGGRESSIVE && !e.lead && !ticked.length) continue;
    const want = [...new Set([...ticked, ...(AGGRESSIVE ? coverable.filter((t) => backed.has(t) && !said.has(t) && !CAT.never.includes(t) && !CONTEXT.has(t))
      : e.lead ? coverable.filter((t) => backed.has(t) && !c.terms.has(t) && W(t) >= 3 && !CONTEXT.has(t)) : [])])].slice(0, AGGRESSIVE ? 2 : 3);
    if (!want.length || polish.tried >= 14) continue;
    polish.tried++;
    const elsewhere = new Set(allPicked().filter((x) => x.key !== c.key).flatMap((x) => [...x.terms]));
    // "Azure Synapse" already says Azure: asked for both, a model writes "on Azure Synapse and Azure".
    const names = [...c.terms].filter((t) => !elsewhere.has(t)).map(display);
    const keep = [...new Set([...(c.text.match(/\d[\d,.]*\+?%?/g) || []), ...names.filter((n) => !names.some((m) => m !== n && ` ${m} `.includes(` ${n} `)))])];
    const { lo, hi, rows } = roomFor(c), check = (o) => precheck(c, plain(o), want, fact, backed);
    let feedback = "";
    for (let round = 0; round < (AGGRESSIVE || ticked.length ? 3 : 2); round++) { // retries are told why the last rewrite failed; a ticked keyword gets the third try too
      // The parts the same for every bullet in this draft come first (the task, then who reads it), the bullet's own
      // details after: Ollama reuses a prompt start it just processed (~0.9 s of each call's ~1.5 s).
      const prompt = [
        "Rewrite one resume bullet so it uses the job description's wording. Write 3 different versions, one per line, nothing else. Keep LaTeX as written (\\textbf{...}, \\% for percent).",
        GUIDE.general.length ? `Who reads this resume (use it to choose which true details of the fact to bring forward and in whose words; it is not a fact):\n${GUIDE.general.map((t) => `- ${t}`).join("\n")}` : "",
        `Current bullet: ${c.tex}`,
        `The fact behind it (add nothing that is not here):\n${story(fact)}`,
        `Work in ${AGGRESSIVE ? "at least one of" : ""} these exact JD terms where the fact supports them: ${want.map(display).join(", ")}.`,
        keep.length ? `Must still contain: ${keep.join(", ")}.` : "",
        GUIDE.about(c.id).length ? `More about who reads this work:\n${GUIDE.about(c.id).map((t) => `- ${t}`).join("\n")}` : "",
        `Rules: add no new numbers, tools, names or claims; never "X-based" or "X-driven"; start with a strong past-tense verb; between ${lo} and ${hi} characters of visible text, about ${c.text.split(/\s+/).length} words like the current bullet (it must fit ${printed(rows)}: swap words, never add them); no buzzwords (leverage, robust, scalable, seamless, streamlined, enhanced, ensured).`,
        "Keep the specific technique that made the work succeed. When relevant, include the recorded validation or constraint. Keep test measurements, production outcomes and usage distinct.",
        feedback,
      ].filter(Boolean).join("\n");
      // Three versions asked per call; up to 8 lines are tried (a hosted model may write notes before them), and the
      // first that passes the pre-check is built and checked.
      let outs;
      try { outs = versions(await ollama(prompt), 40).filter((l) => l !== c.tex).slice(0, 8); } catch { round = 3; break; }
      if (!outs.length) break;
      const tried = await cutLong(outs.map((o) => ({ o, why: check(o) })), c, check);
      const pass = tried.find((x) => !x.why.length), out = (pass || tried[0]).o, quick = pass ? [] : tried[0].why;
      if (quick.length) {
        polish.results.push({ fact: c.id, round, before: c.text, after: plain(out), kept: false, why: quick.map((w) => `precheck: ${w}`) });
        feedback = `Your last attempt was rejected: ${quick.join("; ")}. Last attempt: ${out}`;
        continue;
      }
      const trial = { ...c, key: `${c.key}~polish`, tex: out, text: plain(out), terms: skillsIn(plain(out)), verb: (plain(out).match(/^([A-Za-z-]+)/) || [])[1]?.toLowerCase() };
      e.list[i] = trial;
      fs.writeFileSync(TEX, render());
      const r = checks();
      // Kept only if every check passes AND it adds no warning (a rewrite that reads like a tool list warns W-07).
      const newWarn = r.warnings.filter((w) => !res.warnings.includes(w));
      const kept = r.ok && !newWarn.length;
      polish.results.push({ fact: c.id, round, before: c.text, after: trial.text, kept, why: kept ? [] : [...r.fails, ...newWarn].map((f) => f.slice(0, 140)) });
      if (kept) { polish.accepted++; res = r; break; }
      e.list[i] = c;
      feedback = `Your last attempt failed these checks, fix them: ${[...r.fails, ...newWarn].map((f) => f.replace(/^[✗!] /, "").slice(0, 160)).join(" | ")}. Last attempt: ${out}`;
    }
  }
  fs.writeFileSync(TEX, render());
  polish.ms = Date.now() - p0;
}

// ---- write (KB rebuild phase 3, --write): every bullet written fresh from its work item's whole story ----
// The slots are the ones pick() chose (which work, how many per entry, at most 2 per item); the model writes each
// line from the item's problem, steps, decisions, numbers and limits instead of rewording an approved line. Each
// version is pre-checked, then the page is built and every check run; a slot whose versions all fail keeps its
// approved line (the fallback). Off unless --write: Studio's drafts switch only after the benchmark (phase 4).
const WRITE = process.argv.includes("--write");
const written = { model: MODEL, tried: 0, kept: 0, fallback: 0, calls: 0, ms: 0, skipped: null, results: [] };
const list = (xs) => (xs || []).filter(Boolean).join("; ");
function story(f) {
  return [`What you did: ${f.how}`, f.why && `Why it mattered: ${f.why}`, f.problem && `The problem: ${f.problem}`,
    f.my_part && `Your part: ${f.my_part}`, f.steps?.length && `Steps: ${list(f.steps)}`, f.decisions?.length && `Decisions: ${list(f.decisions)}`,
    f.measured && `How it was measured: ${f.measured}`, f.users && `Who used it: ${f.users}`,
    (f.numbers || []).length && `Numbers (the only ones you may use): ${f.numbers.map((n) => `${n.value} ${n.of}`).join("; ")}`,
    (f.hook || []).length && `What makes it worth telling: ${list(f.hook)}`, f.note && `Limit: ${f.note}`].filter(Boolean).join("\n");
}
// Standing limits for the entry: the employer's note (no SIEM, pilot only) or the project's status (no production).
function limits(role) {
  if (role.startsWith("project:")) return FACTS.projects[role.slice(8)]?.status || "";
  return FACTS.employer_notes[FACTS.roles[role]?.employer] || "";
}
async function writeFresh() {
  if (MODE === "truthful") { written.skipped = "truthful mode: bullets as your facts word them"; return; }
  if (!res.ok) { written.skipped = "draft did not pass the checks"; return; }
  const up = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok).catch(() => false);
  if (!up) { written.skipped = "Ollama not running"; return; }
  const p0 = Date.now();
  for (const e of entries()) for (let i = 0; i < e.list.length; i++) {
    const c = e.list[i], facts = String(c.tag).split(",").map((id) => factById.get(id)).filter(Boolean), fact = facts[0];
    const backed = withImplied(facts.flatMap((f) => f.skills));
    const said = new Set(allPicked().filter((x) => x !== c).flatMap((x) => [...x.terms]));
    // The posting's terms this line already carries, then weighty ones this work backs that no other bullet says.
    // Practices ("cross-functional") are never forced into a bullet: they read as filler there.
    const want = [...new Set([...[...c.terms].filter((t) => W(t) > 0), ...coverable.filter((t) => backed.has(t) && !said.has(t) && W(t) >= 2 && !CAT.never.includes(t))])]
      .filter((t) => !CONTEXT.has(t)).slice(0, 3);
    written.tried++;
    // Numbers allowed: the approved line's and the item's own (precheck reads them from .text).
    const allowed = { ...c, text: `${c.text} ${facts.flatMap((f) => (f.numbers || []).map((n) => n.value)).join(" ")}` };
    const { lo, hi, rows } = roomFor(c), check = (o) => precheck(allowed, plain(o), want, fact, backed);
    // Models keep to a word count far better than a character count (every version ran 30-50 characters long).
    const words = c.text.split(/\s+/).length; // the approved line's own count fills the line
    const sibling = e.list.filter((x, j) => j !== i && x.id === c.id).map((x) => x.text);
    const first = i === 0 && roleHasHooks(e.role);
    let feedback = "", kept = false;
    for (let round = 0; round < 3 && !kept; round++) {
      const prompt = [
        "Write one resume bullet about the work below, for this job posting. Write 3 different versions, one per line, nothing else. Use LaTeX: \\textbf{...} for at most 2 key numbers or terms, \\% for percent.",
        GUIDE.general.length ? `Who reads this resume (it decides which true details to bring forward and in whose words; it is not a fact):\n${GUIDE.general.map((t) => `- ${t}`).join("\n")}` : "",
        `The work (everything you may say comes from here; add nothing):\n${facts.map(story).join("\n\n")}`,
        limits(e.role) ? `Never contradict this: ${limits(e.role)}` : "",
        want.length ? `Use the posting's exact words for at least one of: ${want.map(display).join(", ")}.` : "",
        first ? "This is the first bullet of the entry: open with the problem or decision (what made it hard), then what you built and the result." : "",
        sibling.length ? `Another bullet already tells this work: "${sibling.join('" and "')}". Tell a different part of it, with a different opening and a different detail.` : "",
        `A line you approved for this work, for tone and density only (write a new one, don't reuse its wording): ${c.text}`,
        GUIDE.about(c.id).length ? `More about who reads this work:\n${GUIDE.about(c.id).map((t) => `- ${t}`).join("\n")}` : "",
        `Rules: one sentence in the past tense that starts with a strong verb (not "Worked", "Helped", "Responsible"); what you built, its scale or setting, how it worked, and the result or the reason; no new numbers, tools, names or claims; never "X-based" or "X-driven"; exactly ${words - 1} to ${words} words (${lo} to ${hi} characters), so it ${page.oneLine ? "fills one printed line and doesn't wrap" : `fits ${printed(rows)}`}. Pick the 2 or 3 details that matter most; leave the rest out.`,
        "Keep the specific technique that made the work succeed. When relevant, include the recorded validation or constraint. Keep test measurements, production outcomes and usage distinct.",
        feedback,
      ].filter(Boolean).join("\n\n");
      let outs;
      try { outs = versions(await ollama(prompt), 60).slice(0, 8); } catch { break; }
      if (!outs.length) break;
      const tried = await cutLong(outs.map((o) => ({ o, why: check(o) })), c, check);
      const pass = tried.find((x) => !x.why.length);
      if (!pass) {
        written.results.push({ fact: c.id, round, after: plain(tried[0].o), kept: false, why: tried[0].why.map((w) => `precheck: ${w}`) });
        feedback = `Your last versions were rejected: ${tried[0].why.join("; ")}. Last attempt: ${tried[0].o}`;
        continue;
      }
      const trial = { ...c, key: `${c.key}~write`, tex: pass.o, text: plain(pass.o), terms: skillsIn(plain(pass.o)), verb: (plain(pass.o).match(/^([A-Za-z-]+)/) || [])[1]?.toLowerCase() };
      e.list[i] = trial;
      fs.writeFileSync(TEX, render());
      const r = checks();
      const newWarn = r.warnings.filter((w) => !res.warnings.includes(w));
      kept = r.ok && !newWarn.length;
      written.results.push({ fact: c.id, round, before: c.text, after: trial.text, kept, why: kept ? [] : [...r.fails, ...newWarn].map((f) => f.slice(0, 140)) });
      if (kept) { written.kept++; res = r; break; }
      e.list[i] = c;
      feedback = `Your last version failed these checks, fix them: ${[...r.fails, ...newWarn].map((f) => f.replace(/^[✗!] /, "").slice(0, 160)).join(" | ")}. Last attempt: ${pass.o}`;
    }
    if (!kept) written.fallback++;
  }
  fs.writeFileSync(TEX, render());
  written.ms = Date.now() - p0;
}

// How many of the posting's 20 most-weighted skill terms the page carries anywhere (SKILLS included), how many are in
// the work and project sentences themselves (what the modes change), and which the page misses.
function coverage() {
  const top = ranked.filter((t) => !CAT.never.includes(t)).slice(0, 20), onPage = skillsIn(plain(fs.readFileSync(TEX, "utf8")));
  const said = new Set(allPicked().flatMap((c) => [...c.terms]));
  return { of: top.length, onPage: top.filter((t) => onPage.has(t)).length, inBullets: top.filter((t) => said.has(t)).length, missing: top.filter((t) => !onPage.has(t)) };
}
(async () => {
  if (WRITE) await writeFresh(); else await polishLead();
  improveSpacing();
  res = checks(true); // final run includes the dead-link check (P-08)
  const summary = {
    ok: res.ok, fails: res.fails, warnings: res.warnings, roleType, lead, stretch: +stretch.toFixed(2), attempts: attempt + 1,
    pages: res.pages, pageFill: res.pageFill, topTerms: (lead === "work" ? workReach.t3 : projReach.t3), gaps, mode: MODE, coverage: coverage(),
    bullets: allPicked().map((c) => ({ id: c.id, polished: c.key.endsWith("~polish"), written: c.key.endsWith("~write"),
      evidence: bulletEvidence(c.text, factsOf(c).map((id) => factById.get(id)).filter(Boolean)) })),
    polish, ...(WRITE ? { written } : {}), ms: Date.now() - t0, log,
  };
  if (mustAsked.length) {
    const onPage = skillsIn(plain(fs.readFileSync(TEX, "utf8")));
    summary.must = { asked: mustAsked, used: mustAsked.filter((t) => onPage.has(t)), missing: mustAsked.filter((t) => !onPage.has(t)),
      unproven: mustAsked.filter((t) => !mustPicked.includes(t)) };
  }
  fs.writeFileSync(path.join(outDir, "checks.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ok: summary.ok, fails: summary.fails.length, attempts: summary.attempts, polish: { ...polish, results: undefined }, ...(WRITE ? { written: { ...written, results: undefined } } : {}), ms: summary.ms, lead, roleType }));
  process.exit(res.ok ? 0 : 1);
})();
