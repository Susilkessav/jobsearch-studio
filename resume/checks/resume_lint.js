#!/usr/bin/env node
/*
 * resume_lint.js — the truth + readability gate. Exit 0 = deliverable, 1 = fix the ✗ lines.
 * Usage: node v2/resume_lint.js path/to/resume.tex
 *
 * Every rule traces to RULES.md. The big one: each \item binds to facts in facts.json
 * with a trailing comment (`% f:<fact id>`), and the bullet may only use
 * numbers and skill terms that those facts contain. That makes invented metrics and
 * keyword stuffing fail mechanically instead of relying on the writer's honesty.
 */

const fs = require("fs");
const path = require("path");
const { KNOWN_GAPS, skillsIn, withImplied } = require("../kb/skill_dict.js");
const { fewestRows } = require("./jd_terms.js");
const you = require("../kb/where.js");
const FACTS = you.facts();

const texPath = process.argv[2];
if (!texPath) {
  console.error("Usage: node resume_lint.js path/to/resume.tex");
  process.exit(2);
}

const failures = [];
const warnings = [];
const fail = (m) => failures.push(m);
const warn = (m) => warnings.push(m);
const shorten = (s) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > 70 ? t.slice(0, 67) + "..." : t; };

// Visible text of a LaTeX fragment (macros unwrapped, \% kept as %).
const plain = (s) => s
  .replace(/\\[a-zA-Z]+(?=\\)/g, " ") // bare macro glued to the next one: \Large\textbf{...}
  .replace(/\\%/g, "%")
  .replace(/\\&/g, "&")
  .replace(/\\_/g, "_") // escaped underscore in names like Health\_widgets
  .replace(/\\[a-zA-Z]+\{([^}]*)\}/g, "$1")
  .replace(/\\[a-zA-Z]+/g, " ")
  .replace(/[{}]/g, " ")
  .replace(/\s+/g, " ")
  .trim();

// Numbers as claims: "50M+", "99.9%", "sub-150ms", "1,000+", "0.6s", "80/10/10".
// Digits glued to letters (GPT-4o, S3, P95, qwen3:8b, Nova-3) are names, not claims.
function numberTokens(text) {
  const t = plain(text).replace(/\bsub-/gi, "sub ");
  const re = /(?<![A-Za-z0-9.:_-])(\d[\d,]*(?:\.\d+)?)(\s?(?:%|m\+|k\+|\+|ms|hz|s|x))?(?![A-Za-z0-9])/gi;
  const out = [];
  let m;
  while ((m = re.exec(t)) !== null) out.push((m[1].replace(/,/g, "") + (m[2] || "").replace(/\s/g, "")).toLowerCase());
  return out;
}

// Words that make a claim without a digit or a dictionary skill.
const CLAIM_WORDS = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|percent|dozens?|double[ds]?|tripled?|halved|production|led|lead|managed|mentored|supervised|headed|directed|owned|users|customers|clients|revenue)\b/g;
// Generic acronyms that are vocabulary, not product claims.
const ACRONYMS = new Set(["AI", "ML", "API", "APIs", "SQL", "CLI", "SLA", "P95", "LLM", "LLMs", "NLP", "CI", "CD", "CI/CD", "ETL", "ELT", "UI", "REST"]);

const factById = new Map(FACTS.facts.map((f) => [f.id, f]));
const factNumbers = (f) => new Set(f.numbers.flatMap((n) => numberTokens(n.value)));

// ---- Sections ----
const lines = fs.readFileSync(texPath, "utf8").split(/\r?\n/);
const sections = {};
const order = [];
let current = "__preamble__";
sections[current] = [];
for (const line of lines) {
  const m = line.match(/\\section\{([^}]*)\}/);
  if (m) { current = m[1].trim().toUpperCase(); order.push(current); sections[current] = []; continue; }
  if (/\\end\{document\}/.test(line)) continue;
  sections[current].push(line);
}
// Only what you have is required: a resume may have no projects, no jobs yet, or no degree.
const jobGroups = you.employers(FACTS), fewestProjects = you.fewestProjects(FACTS);
const has = { SKILLS: true, "WORK EXPERIENCE": jobGroups.length, PROJECTS: fewestProjects, EDUCATION: (FACTS.education || []).length };
for (const r of Object.keys(has)) if (has[r] && !sections[r]) fail(`[L-01] Missing section: ${r}`);
for (const b of ["OBJECTIVE", "PROFILE", "ABOUT", "ROLE ALIGNMENT", "KEY SKILLS", "PROJECT EXPERIENCE"]) {
  if (sections[b]) fail(`[L-02] Banned section heading: ${b}`);
}
// SUMMARY: optional, first, and exactly one role family's approved text in kb/summaries.json.
if (sections.SUMMARY) {
  const SUMS = process.env.SUMMARIES ? JSON.parse(fs.readFileSync(process.env.SUMMARIES, "utf8")) : you.readJson("summaries.json", {});
  const text = plain(sections.SUMMARY.join(" "));
  if (!Object.values(SUMS).some((x) => x?.approved && plain(x.text) === text)) fail(`[L-02] SUMMARY is not an approved summary from kb/summaries.json: "${text.slice(0, 60)}".`);
  if (order[0] !== "SUMMARY") fail("[L-03] SUMMARY, when present, comes first, above SKILLS.");
}
// Order: SKILLS first; then WORK EXPERIENCE and PROJECTS, whichever
// is more relevant to the JD leading; then PUBLICATIONS and CERTIFICATIONS (optional); EDUCATION last.
const ORDER = { SKILLS: 0, "WORK EXPERIENCE": 1, PROJECTS: 1, PUBLICATIONS: 2, CERTIFICATIONS: 3, EDUCATION: 4 };
const seen = order.filter((sec) => sec in ORDER);
if (new Set(seen).size !== seen.length || seen.some((sec, i) => i && ORDER[sec] < ORDER[seen[i - 1]])) {
  fail(`[L-03] Section order must be SKILLS, then WORK EXPERIENCE and PROJECTS (most relevant first), then PUBLICATIONS, CERTIFICATIONS, EDUCATION last; found ${seen.join(", ")}.`);
}

// ---- Header + EDUCATION are locked text (profile.json, and facts.json -> education) ----
{
  const head = plain((sections["__preamble__"] || []).join(" ").split("\\begin{document}")[1] || "");
  for (const { text: s } of you.contact()) if (!head.includes(s)) fail(`[L-04] Header is missing "${s}".`);
  if (/citizen|green card|authori[sz]ed to work|sponsorship|visa|\bOPT\b/i.test(head)) fail("[L-05] Header must not state work-authorization status.");
  if (/relocat/i.test(head)) fail("[L-06] Header is contact details only; no relocation note (user decision).");
  // L-16: at most one headline line (marked `% headline`): the posting's title with no level or team it claims,
  // then terms your facts back, as in a bullet (T-05); skills_only terms and known gaps never.
  const heads = (sections["__preamble__"] || []).filter((l) => /(?<!\\)%\s*headline\s*$/.test(l));
  if (heads.length > 1) fail(`[L-16] One headline line at most; found ${heads.length}.`);
  const backed = withImplied(FACTS.facts.flatMap((f) => f.skills));
  for (const l of heads) {
    const text = l.replace(/(?<!\\)%.*$/, ""), title = plain((text.match(/\\textbf\{([^}]*)\}/) || [])[1] || "");
    if (/\b(senior|sr|staff|principal|lead|head|director|manager|vp|chief|junior|jr)\b/i.test(title)) fail(`[L-16] The headline's title claims a level or a team: "${title}".`);
    for (const t of skillsIn(plain(text.replace(/\\textbf\{[^}]*\}/, " ")))) if (KNOWN_GAPS.has(t) || !backed.has(t)) fail(`[L-16] The headline names "${t}", which no fact backs.`);
  }
  const eduLines = (sections["EDUCATION"] || []).map(plain).map((l) => l.replace(/\s*\\\\\s*$/, "").trim()).filter(Boolean);
  const locked = (FACTS.education || []).map((e) => [e.school, e.degree].filter(Boolean).join(" -- ") + (e.dates ? ` ${e.dates}` : ""));
  for (const l of eduLines) if (!locked.includes(l)) fail(`[L-07] EDUCATION line is not the locked text (no GPA, honors, or coursework unless added to facts.json): "${shorten(l)}"`);
  if (sections["EDUCATION"] && eduLines.length !== locked.length) fail(`[L-07] EDUCATION must list exactly the ${locked.length} locked degrees.`);
}

// ---- Blocks: header lines + items (item text, bound fact ids) ----
function parseBlocks(secLines) {
  const blocks = [];
  let header = [];
  let items = null;
  for (const line of secLines) {
    if (/\\begin\{itemize\}/.test(line)) items = [];
    else if (/\\end\{itemize\}/.test(line)) { blocks.push({ header: header.join(" "), items: items || [] }); header = []; items = null; }
    else if (items !== null) {
      const im = line.match(/\\item\s*(.*)$/);
      if (!im) continue;
      const [body, comment = ""] = im[1].split(/(?<!\\)%/, 2);
      const ids = ((comment.match(/f:\s*([\w.,\s-]+)/) || [])[1] || "").split(",").map((s) => s.trim()).filter(Boolean);
      items.push({ tex: body.trim(), ids });
    } else if (line.trim()) header.push(line.trim());
  }
  return blocks;
}

// ---- WORK EXPERIENCE ----
const workLines = sections["WORK EXPERIENCE"] || [];
const workBlocks = parseBlocks(workLines);
for (const line of workLines) {
  if (!/\\item/.test(line) && /\\hfill/.test(line) && /\([^)]*[A-Za-z]{3}[^)]*\)/.test(line)) fail(`[L-08] Parenthetical descriptor on employer line: ${shorten(line)}`);
}
// Each employer has one header line, "\\textbf{Name} [-- \\textit{what it is}] \\hfill place", and its jobs stand under it.
const strip = (s) => plain(s).replace(/\s*\\\\\s*/g, " ").trim();
for (const e of jobGroups) {
  const at = workLines.filter((l) => !/\\item/.test(l) && plain((l.match(/^\\textbf\{([^}]*)\}/) || [])[1] || "") === e.employer);
  const groups = jobGroups.filter((x) => x.employer === e.employer).length;
  if (at.length > groups) fail(`[L-09] ${e.employer} needs exactly ONE employer header line; found ${at.length}.`);
  const r = FACTS.roles[e.roles[0]], want = `${e.employer}${r.employer_line ? ` -- ${r.employer_line}` : ""} ${r.location || ""}`.trim();
  if (at[0] && groups === 1 && strip(at[0]) !== want) fail(`[L-09] The ${e.employer} header line must read "${want}"; found "${strip(at[0])}".`);
}

const blockRole = new Map();
const entriesShown = workBlocks.length + parseBlocks(sections["PROJECTS"] || []).length;
const most = you.mostBullets(entriesShown);
const jobKeys = jobGroups.flatMap((e) => e.roles), shownJobs = [];
let employer = "";
for (const block of workBlocks) {
  // A block under its own employer line names it; the next jobs at that employer carry only their title line.
  const own = (block.header.match(/\\textbf\{([^}]*)\}[^\\]*(?:\\textit\{[^}]*\}\s*)?\\hfill[^\\]*\\\\/) || [])[1];
  if (own) employer = plain(own);
  const title = plain(([...block.header.matchAll(/\\textit\{([^}]*)\}/g)].pop() || [])[1] || "");
  const here = jobKeys.filter((k) => FACTS.roles[k].employer === employer && !shownJobs.includes(k));
  const key = here.find((k) => FACTS.roles[k].title === title && block.header.includes(FACTS.roles[k].dates))
    || here.find((k) => block.header.includes(FACTS.roles[k].dates)) || here.find((k) => FACTS.roles[k].title === title);
  if (!key) { fail(`[L-10] Unrecognized WORK EXPERIENCE block: ${shorten(block.header)}`); continue; }
  const meta = FACTS.roles[key], n = block.items.length, min = Math.min(2, you.lines(FACTS, key));
  blockRole.set(block, key); shownJobs.push(key);
  if (n < min || n > most) fail(`[L-11] ${meta.employer} ${meta.title} has ${n} bullets; allowed ${min}-${most}.`);
  if (title !== meta.title) fail(`[L-10] ${meta.employer} title must be exactly "${meta.title}"; found "${title || "(missing)"}".`);
  if (!block.header.includes(meta.dates)) fail(`[L-10] ${meta.employer} ${meta.title} dates must read "${meta.dates}".`);
  // Nothing may be appended to a title except the note in the job's own entry. A volunteer role must say so:
  // unpaid work never reads as a paid job.
  const suffix = plain((block.header.match(/.*\\textit\{[^}]*\}([^\\]*(?:\\&[^\\]*)*)\\hfill\s*\\textbf\{/) || [])[1] || "");
  const okSuffix = meta.volunteer ? ["-- Volunteer"] : ["", ...(meta.title_note ? [`-- ${meta.title_note}`] : [])];
  if (meta.volunteer && !suffix) fail(`[L-10] ${meta.employer} is volunteer work: the title line must read "${meta.title} -- Volunteer".`);
  else if (!okSuffix.includes(suffix)) fail(`[L-10] Text after the ${meta.title} title is not allowed: "${suffix}"`);
}
// Newest first, and the first entry's jobs always there: only older ones may be left off a full page.
const listed = jobKeys.filter((k) => shownJobs.includes(k));
if (listed.join() !== shownJobs.join()) fail(`[L-11] Jobs must be in your order, newest first: ${listed.join(", ")}; found ${shownJobs.join(", ")}.`);
for (const k of you.leadJobs(FACTS)) if (sections["WORK EXPERIENCE"] && !shownJobs.includes(k)) fail(`[L-11] ${FACTS.roles[k].employer} ${FACTS.roles[k].title} is missing: your newest employer's jobs are always listed.`);

// ---- PROJECTS ----
const projBlocks = parseBlocks(sections["PROJECTS"] || []);
if (projBlocks.length < fewestProjects || projBlocks.length > 4) fail(`[L-12] PROJECTS has ${projBlocks.length} projects; allowed ${fewestProjects}-4.`);
for (const block of projBlocks) {
  const repos = [...block.header.matchAll(/\\href\{(https:\/\/github\.com\/[^}]+)\}/g)].map((m) => m[1].replace(/\/$/, ""));
  // A project without a public repo is known by its name instead of its link.
  const head = plain((block.header.match(/\\textbf\{([^}]*)\}/) || [])[1] || "").trim();
  const entry = Object.entries(FACTS.projects).find(([, p]) => (p.repo && repos.includes(p.repo)) || (!p.repo && head.startsWith(p.name)));
  if (!entry) { fail(`[L-12] Project header names no project of yours (its repo link, or its name when it has none): ${shorten(block.header)}`); continue; }
  const [key, proj] = entry;
  blockRole.set(block, `project:${key}`);
  if (proj.status === "unavailable") fail(`[L-12] ${proj.name} is marked unavailable in facts.json (${proj.why}).`);
  const title = plain((block.header.match(/\\textbf\{([^}]*)\}/) || [])[1] || "").trim();
  if (!title.startsWith(proj.name)) fail(`[L-12] Project title must start with its real name "${proj.name}"; found "${title}".`);
  // Optional stack line \textit{Python, Playwright, ...}: every term must be backed by this project's facts.
  const stack = (block.header.match(/\\textit\{([^}]*)\}/) || [])[1];
  if (stack) {
    const projSkills = withImplied(FACTS.facts.filter((f) => f.role === `project:${key}`).flatMap((f) => f.skills));
    const projText = FACTS.facts.filter((f) => f.role === `project:${key}`).map((f) => f.how).join(" ").toLowerCase();
    for (const t of skillsIn(plain(stack))) if (!projSkills.has(t)) fail(`[T-09] ${proj.name} stack line lists "${t}", which its facts don't back.`);
    for (const tool of plain(stack).split(/,\s*/)) if (tool && !projText.includes(tool.toLowerCase()) && !skillsIn(tool).size) fail(`[T-09] ${proj.name} stack line lists "${tool}", not found in its facts.`);
    if (plain(stack).split(",").length > 6) warn(`[T-09] ${proj.name} stack line has more than 6 tools; keep the ones the JD asks for.`);
  }
  const desc = ((block.header.match(/\\textbf\{[^}]*\}\s*--\s*([^\\]+?)\s*\\;/) || [])[1] || "").trim();
  if (desc && desc !== proj.descriptor) fail(`[L-12] ${proj.name} subtitle must be "${proj.descriptor || "(none)"}" from facts.json; found "${desc}".`);
  const date = (block.header.match(/\\hfill\s*\\textbf\{([^}]*)\}\s*$/) || [])[1] || "";
  if (date !== (proj.dates || "")) fail(`[L-12] ${proj.name} date must be "${proj.dates || "(none)"}" from facts.json; found "${date || "(none)"}".`);
  if (block.items.length < 2 || block.items.length > most) fail(`[L-12] ${proj.name} has ${block.items.length} bullets; allowed 2-${most}.`);
}

// ---- Per-bullet: fact binding, number truth, keyword truth ----
const allBlocks = [...workBlocks, ...projBlocks];
const allItems = allBlocks.flatMap((b) => b.items.map((it) => ({ ...it, role: blockRole.get(b) })));
for (const it of allItems) {
  const text = plain(it.tex);
  if (!it.ids.length) { fail(`[T-01] Bullet has no fact tag (append "% f:<id>"): "${shorten(text)}"`); continue; }
  const facts = it.ids.map((id) => factById.get(id));
  it.ids.forEach((id, i) => { if (!facts[i]) fail(`[T-02] Unknown fact id "${id}" in: "${shorten(text)}"`); });
  const known = facts.filter(Boolean);
  if (!known.length) continue;
  for (const f of known) if (it.role && f.role !== it.role) fail(`[T-03] Fact ${f.id} belongs to ${f.role}, not ${it.role}: "${shorten(text)}"`);
  const nums = new Set(known.flatMap((f) => [...factNumbers(f)]));
  for (const n of numberTokens(it.tex)) if (!nums.has(n)) fail(`[T-04] Number "${n}" is not in fact(s) ${it.ids.join(", ")}: "${shorten(text)}"`);
  const allowed = withImplied(known.flatMap((f) => f.skills));
  const extra = [...skillsIn(text)].filter((s) => !allowed.has(s));
  if (extra.length) fail(`[T-05] Term(s) [${extra.join(", ")}] not backed by fact(s) ${it.ids.join(", ")}: "${shorten(text)}"`);
  // Claims that bypass the number/skill checks must also come from the fact text:
  // spelled-out numbers, leadership, and user/customer counts.
  const factText = known.map((f) => `${f.how} ${f.why} ${f.skills.join(" ")} ${f.numbers.map((n) => n.of).join(" ")}`).join(" ").toLowerCase();
  const low = text.toLowerCase();
  for (const m of low.matchAll(CLAIM_WORDS)) if (!factText.includes(m[0])) fail(`[T-06] "${m[0]}" is a claim that fact(s) ${it.ids.join(", ")} don't make: "${shorten(text)}"`);
  // Product/proper names (capitalized, not the opening verb) must appear in the fact text.
  for (const w of text.split(/\s+/).slice(1)) {
    const tok = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9+#.\/-]+$/g, "").replace(/[.,;:]+$/, "");
    if (!/^[A-Z]/.test(tok) || ACRONYMS.has(tok)) continue;
    if (!factText.includes(tok.toLowerCase())) fail(`[T-07] Name "${tok}" is not in fact(s) ${it.ids.join(", ")}: "${shorten(text)}"`);
  }
}

// ---- Words you said never to use: anywhere ("never_say" in _shared.json), or for one job or project (in its entry) ----
for (const it of allItems) {
  const text = plain(it.tex), entry = FACTS.roles[it.role] || FACTS.projects[(it.role || "").replace("project:", "")];
  for (const w of [...(FACTS.never_say || []), ...(entry?.never_say || [])])
    if (new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i").test(text)) fail(`[T-08] "${w}" is on your never-say list for ${it.role || "every entry"}: "${shorten(text)}"`);
}

// ---- Language: generic tails, empty words, duty phrasing ----
const BANNED = ["for downstream teams", "for analytics teams", "for downstream consumers", "for production teams", "for the team",
  "improving reliability", "improving efficiency", "enhancing performance", "ensuring quality", "supporting operations",
  "various tools", "multiple systems", "different sources", "end-to-end solution", "robust pipelines", "scalable solution",
  "real-world data", "ml-ready", "ai-ready", "worked on", "responsible for", "assisted with", "helped with", "involved in",
  "participated in", "work with", "deal with",
  // Stock phrases hiring managers name as AI tells (Resume Genius 2026: 51% say unnatural phrasing gives it away).
  "team player", "track record", "a testament to", "in today's", "key role", "played a pivotal"];
const EMPTY = ["efficiently", "seamlessly", "effectively", "effortlessly", "robust", "scalable", "cutting-edge", "state-of-the-art",
  "world-class", "best-in-class", "innovative", "leverage", "leveraged", "leveraging", "various", "numerous", "synergy", "holistic",
  "next-generation", "highly", "successfully", "significantly", "seamless", "utilize", "utilized", "utilizing", "spearheaded",
  "showcasing", "showcased", "underscoring", "delve", "realm", "tapestry", "plethora", "myriad", "meticulous", "fast-paced",
  "enhanced", "enhancing", "streamlined", "streamlining", "facilitated", "ensured", "ensuring", "comprehensive", "high-quality",
  "proactively", "impactful", "dynamic", "empowered", "empowering", "synergized", "orchestrated seamless", "best practices",
  // AI tells (none is in your facts' wording, checked against facts.json).
  "results-driven", "passionate", "detail-oriented", "instrumental", "pivotal", "transformative", "revolutionized",
  "revolutionizing", "game-changing", "harnessed", "harnessing", "elevated", "elevating", "fostered", "fostering", "honed",
  "adept", "unparalleled", "groundbreaking", "paramount", "invaluable", "exceptional"];
// A line of yours, word for word as you approved it, may keep its style: these warn. Any other wording is stopped.
const yours = (it) => it.ids.some((id) => (factById.get(id)?.bullets || []).some((b) => plain(b.text || b) === plain(it.tex)));
for (const it of allItems) {
  const low = plain(it.tex).toLowerCase(), say = yours(it) ? warn : fail;
  for (const p of BANNED) if (low.includes(p)) say(`[W-01] Generic/duty phrase "${p}": "${shorten(low)}"`);
  const padded = ` ${low.replace(/[^a-z0-9+#.\- ]/g, " ")} `;
  for (const w of EMPTY) if (padded.includes(` ${w} `)) say(`[W-02] Empty word "${w}" — name the specific thing: "${shorten(low)}"`);
}

// ---- Readability ----
const verbCounts = {}, verbOwn = {};
for (const it of allItems) {
  const v = (plain(it.tex).match(/^([A-Za-z-]+)/) || [])[1];
  if (v) { verbCounts[v.toLowerCase()] = (verbCounts[v.toLowerCase()] || 0) + 1; verbOwn[v.toLowerCase()] = (verbOwn[v.toLowerCase()] ?? true) && yours(it); }
}
for (const [v, c] of Object.entries(verbCounts)) if (c > 2) (verbOwn[v] ? warn : fail)(`[W-03] Bullet-start verb "${v}" used ${c} times (max 2).`);
// W-24: one fact backs at most 2 bullets; a third reads as the same story told again.
const factUse = {};
for (const it of allItems) for (const id of it.ids) factUse[id] = (factUse[id] || 0) + 1;
for (const [id, c] of Object.entries(factUse)) if (c > 2) fail(`[W-24] Fact ${id} backs ${c} bullets (max 2); use another fact of that role.`);
for (const it of allItems) {
  const bolds = (it.tex.match(/\\textbf\{/g) || []).length;
  if (bolds > 2) fail(`[W-04] ${bolds} bold spans (max 2): "${shorten(plain(it.tex))}"`);
  // Line length is measured on the rendered PDF by keyword_gap.js (fill 90-100%, no wraps).
  const words = plain(it.tex).split(" ").filter((w) => /[A-Za-z0-9]/.test(w)).length;
  if (words < 10) warn(`[W-06] ${words} words is too thin; name the artifact and the number: "${shorten(plain(it.tex))}"`);
}
// Strength: a bullet is a result, not a tool list. Warn on keyword piles and on bullets
// with neither a number nor a consequence ("so ...", "instead of ...", "cutting ...").
const RESULT = /\d|\b(so|because|instead of|without|before|letting|giving|feeding|cutting|reducing|saving|reaching|holding|stopping|stopped|prevented|blocked|cut|overturn\w*|correct\w*|disprov\w*|proved|proving|caught|catching|linking|turning|turns)\b/i;
const termUse = {};
for (const it of allItems) {
  const text = plain(it.tex);
  const terms = [...skillsIn(text)];
  if (terms.length > 5) warn(`[W-07] ${terms.length} keywords in one bullet reads like a tool list; keep the 2-4 the JD cares about: "${shorten(text)}"`);
  if (!RESULT.test(text)) warn(`[W-08] No result or reason: add what changed or who it helped: "${shorten(text)}"`);
  for (const t of terms) termUse[t] = (termUse[t] || 0) + 1;
}
for (const [t, c] of Object.entries(termUse)) if (c > 4) warn(`[W-09] "${t}" appears in ${c} bullets; 2-3 mentions plus SKILLS is enough, more reads stuffed.`);

// Anti-generic: a bullet is interesting when it carries its fact's hook (the specific problem,
// decision, or surprise). Each entry must open with a hooked bullet whenever its facts have one.
const { hookHit } = require("./jd_terms.js");
let hooked = 0;
for (const block of allBlocks) {
  const role = blockRole.get(block);
  if (!role || !block.items.length) continue;
  const roleHasHooks = FACTS.facts.some((f) => f.role === role && (f.hook || []).length);
  const first = block.items[0];
  const firstFacts = first.ids.map((id) => factById.get(id)).filter(Boolean);
  if (roleHasHooks && !hookHit(plain(first.tex), firstFacts)) fail(`[W-05] ${role}: open with a hooked bullet (the specific problem or decision), not "${shorten(plain(first.tex))}"`);
  if (!roleHasHooks) warn(`[W-05] ${role}: no fact has a hook yet, so its bullets read as activities; add the story to facts.json (see fact_interview.md).`);
}
for (const it of allItems) if (hookHit(plain(it.tex), it.ids.map((id) => factById.get(id)).filter(Boolean))) hooked += 1;
if (allItems.length && hooked / allItems.length < 0.4) warn(`[W-10] Only ${hooked}/${allItems.length} bullets carry a hook; the rest are activities. Lead with the stories.`);
const templated = allItems.filter((it) => /,\s*(cutting|reducing|lifting|saving|improving|boosting|raising)\b[^,]*\d/i.test(plain(it.tex)));
if (templated.length > 4) warn(`[W-11] ${templated.length} bullets end ", cutting/saving/lifting N%"; vary the shape (lead with the problem, or end on the consequence).`);

// Rhythm gives AI writing away as much as words: runs of bullets built the same way ("Built X to Y"), and three-item
// lists in most bullets. Thresholds sit above every draft written (at most 1 in a row, 5 of 17 with a list).
const SHAPE = /^[A-Z][a-z]+ed\b[^,]{0,80}\bto\b/;
let shapeRun = 0, shapeMax = 0;
for (const it of allItems) { shapeRun = SHAPE.test(plain(it.tex)) ? shapeRun + 1 : 0; shapeMax = Math.max(shapeMax, shapeRun); }
if (shapeMax >= 4) warn(`[W-23] ${shapeMax} bullets in a row are built the same way ("Verbed X to Y"); open some with the problem or the number.`);
const triplets = allItems.filter((it) => /, [^,]+, and /.test(plain(it.tex))).length;
if (triplets > 6) warn(`[W-23] ${triplets} bullets carry a three-item list; lists everywhere read machine-written. Keep the ones the posting asks for.`);

// Same headline percentage twice reads copy-pasted.
const pctUse = {};
for (const it of allItems) for (const n of new Set(numberTokens(it.tex).filter((x) => x.endsWith("%")))) pctUse[n] = (pctUse[n] || 0) + 1;
for (const [n, c] of Object.entries(pctUse)) if (c > 1) warn(`[W-12] ${n} appears in ${c} bullets — swap one so each number is distinct.`);

// ---- SKILLS ----
const skillLines = (sections["SKILLS"] || []).filter((l) => l.includes("&") && l.includes("\\\\"));
if (skillLines.length < fewestRows(FACTS) || skillLines.length > 6) fail(`[S-01] SKILLS has ${skillLines.length} rows; allowed ${fewestRows(FACTS)}-6.`);
const factSkills = withImplied(FACTS.facts.flatMap((f) => f.skills));
const skillsOnly = new Set(FACTS.skills_only.terms);
const unconfirmed = new Set(FACTS.skills_only.unconfirmed || []);
for (const l of skillLines) {
  const [label, row = ""] = l.split(/(?<!\\)&/);
  if (/cs foundations|debugging/i.test(plain(label))) fail(`[S-02] Banned SKILLS row "${plain(label)}" (table stakes; displaces real keywords).`);
  for (const s of skillsIn(plain(row))) {
    if (KNOWN_GAPS.has(s)) fail(`[T-10] SKILLS lists "${s}", a known gap with no truthful backing.`);
    else if (!factSkills.has(s) && !skillsOnly.has(s)) fail(`[T-10] SKILLS lists "${s}", which no fact or skills_only entry backs.`);
    else if (!factSkills.has(s) && unconfirmed.has(s)) warn(`[T-10] SKILLS lists "${s}", which was never explicitly confirmed by the user; ask before shipping.`);
  }
}

// ---- Report ----
console.log(`\nResume lint: ${texPath}`);
console.log(`  Roles: ${workBlocks.length}  Projects: ${projBlocks.length}  Bullets: ${allItems.length}`);
if (warnings.length) { console.log("\nWARNINGS:"); warnings.forEach((w) => console.log("  ! " + w)); }
if (failures.length) {
  console.log(`\nFAILED (${failures.length}):`);
  failures.forEach((f) => console.log("  ✗ " + f));
  console.log("\nNot deliverable. Fix every ✗ and re-run.\n");
  process.exit(1);
}
console.log("\n✓ All hard rules passed.\n");
