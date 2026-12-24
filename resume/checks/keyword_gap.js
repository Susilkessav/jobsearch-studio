#!/usr/bin/env node
/*
 * keyword_gap.js — compiles the resume, then reports what a recruiter's keyword search
 * would miss. No score: no ATS computes one, so neither do we. Keyword overlap is only a
 * missing-word detector.
 *
 * Usage: node v2/keyword_gap.js resume.tex jds/company_jd.txt   (NO_NET=1 skips the link check)
 * Exit 1 when: compile fails, the PDF is not one page, a link is dead (4xx/5xx), or fewer
 * than 2 of the JD's top-3 provable terms appear in the first evidence entry (what gets read).
 */

const fs = require("fs");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { SKILL_DICT, KNOWN_GAPS, skillsIn } = require("../kb/skill_dict.js");
const FACTS = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "kb", "facts.json"), "utf8"));

const [texArg, jdArg] = process.argv.slice(2);
if (!texArg || !jdArg) {
  console.error("Usage: node keyword_gap.js resume.tex jd.txt");
  process.exit(2);
}
const tex = path.resolve(texArg);
const dir = path.dirname(tex);
const pdf = path.join(dir, path.basename(tex, ".tex") + ".pdf");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const plain = (s) => s.replace(/\\[a-zA-Z]+(?=\\)/g, " ").replace(/\\%/g, "%").replace(/\\&/g, "&")
  .replace(/\\[a-zA-Z]+\{([^}]*)\}/g, "$1").replace(/\\[a-zA-Z]+/g, " ").replace(/[{}]/g, " ").replace(/\s+/g, " ").trim();

let exit = 0;
try { run("tectonic", [tex]); } catch (e) {
  // Checks are stored one line per rule; keep the compiler's location and reason on that line.
  const reason = String(e.stderr || e.message).replace(/\s+/g, " ").trim().slice(0, 800);
  console.log(`✗ [P-01] Compile failed: ${reason}`);
  process.exit(1);
}
const pages = Number((run("pdfinfo", [pdf]).match(/^Pages:\s+(\d+)/m) || [])[1] || 0);
const text = run("pdftotext", ["-layout", pdf, "-"]);
const src = fs.readFileSync(tex, "utf8");
const jd = fs.readFileSync(path.resolve(jdArg), "utf8");

const { rankTerms, split, top3: topTerms } = require("./jd_terms.js");
const bulletBacked = new Set(FACTS.facts.flatMap((f) => f.skills));
const { ranked } = rankTerms(jd);

// The first evidence entry after SKILLS: the whole Copperfern block (one employer header, Intern then
// Co-op) when WORK EXPERIENCE leads, or the lead project when PROJECTS comes first. Read from the source
// so the boundary is exact. Both Copperfern roles count because leadRoles below credits both roles' facts.
const firstEntry = (() => {
  const at = Math.min(...["\\section{WORK EXPERIENCE}", "\\section{PROJECTS}"].map((h) => src.indexOf(h)).filter((i) => i >= 0));
  if (!Number.isFinite(at)) return "";
  const rest = src.slice(at);
  // Work first: everything down to the end of the Copperfern Co-op block, so Mapleroot above it (newest first) counts too.
  const coop = rest.startsWith("\\section{WORK EXPERIENCE}") ? rest.indexOf(`\\textit{${FACTS.roles["copperfern-coop"].title}}`) : -1;
  const end = rest.indexOf("\\end{itemize}", coop === -1 ? 0 : coop);
  return plain(rest.slice(0, end === -1 ? undefined : end).replace(/(?<!\\)%.*$/gm, ""));
})();

const onPage = skillsIn(text);
const skillsSection = (text.match(/SKILLS([\s\S]*?)(?:WORK EXPERIENCE|PROJECTS)/) || [])[1] || "";
const inBullets = skillsIn(text.replace(skillsSection, " "));
const lead = skillsIn(firstEntry);

const { gaps, coverable } = split(ranked, FACTS);
const missing = coverable.filter((t) => !onPage.has(t));
const searchOnly = coverable.filter((t) => onPage.has(t) && !inBullets.has(t) && bulletBacked.has(t));
// Only expect terms the lead entry's facts can prove: Copperfern when WORK EXPERIENCE leads,
// the lead project when PROJECTS leads.
const leadRoles = (() => {
  const w = src.indexOf("\\section{WORK EXPERIENCE}");
  const p = src.indexOf("\\section{PROJECTS}");
  if (p !== -1 && (w === -1 || p < w)) {
    const lead = Object.entries(FACTS.projects).find(([, proj]) => proj.repo ? firstEntry.includes(proj.repo.replace("https://", "")) : proj.private && firstEntry.includes(proj.name));
    return lead ? [`project:${lead[0]}`] : [];
  }
  return ["copperfern-intern", "copperfern-coop"];
})();
const top3 = topTerms(coverable, FACTS, leadRoles);
const top3Hit = top3.filter((t) => lead.has(t));

console.log(`\nKeyword gap: ${path.basename(tex)} vs ${path.basename(jdArg)}`);
console.log(`  Pages: ${pages}${pages === 1 ? "" : "  ✗ [P-02] must be one page (lower \\setstretch, then trim the weakest bullet)"}`);
if (pages !== 1) exit = 1;
// Contact line must render on one row (user decision).
const contactRows = text.split("\n").filter((l) => /010-0100|janedoe\.github\.io|github\.com\/janedoe/.test(l));
if (contactRows.length !== 1) { console.log("  ✗ [P-03] Contact details wrap onto more than one line; shorten the header line."); exit = 1; }
// Bullets must fit one line: in -layout text a wrapped bullet continues on an indented line.
{
  const lines = text.split("\n");
  const wrapped = lines.filter((l, i) => i > 0 && /•/.test(lines[i - 1]) && /^\s{2,}\S/.test(l) && !/•/.test(l)).length;
  if (wrapped) {
    const first = lines.find((l, i) => i + 1 < lines.length && /•/.test(l) && /^\s{2,}\S/.test(lines[i + 1]) && !/•/.test(lines[i + 1]));
    console.log(`  ✗ [P-04] ${wrapped} bullet(s) wrap to a second line, e.g. "${first.trim().slice(0, 70)}..."; cut words until each fits one line.`);
    exit = 1;
  }
}
// Line fill: measure each bullet's real rendered width from the PDF word boxes. A bullet that
// ends well short of the right margin wastes the most-read space on the page (user rule:
// fill each line with the missing STAR piece, never with filler).
const fills = (() => {
  const xml = run("pdftotext", ["-bbox-layout", pdf, "-"]);
  const right = 612 - 0.45 * 72; // letter width minus the 0.45in margin
  const out = [];
  for (const line of xml.split("<line").slice(1)) {
    const words = [...line.matchAll(/<word xMin="([\d.]+)"[^>]*xMax="([\d.]+)"[^>]*>([^<]*)<\/word>/g)].map((m) => ({ x0: +m[1], x1: +m[2], w: m[3] }));
    if (words.length < 2 || words[0].w !== "•") continue;
    const start = words[1].x0;
    out.push({ text: words.slice(1).map((w) => w.w).join(" "), fill: (words[words.length - 1].x1 - start) / (right - start) });
  }
  return out;
})();
const short = fills.filter((f) => f.fill < 0.9);
if (short.length) {
  console.log(`  Line fill: ${short.length} of ${fills.length} bullets end short (target 90-100% of the line):`);
  for (const f of short) console.log(`    ${f.fill < 0.8 ? "✗" : "!"} [P-05] ${Math.round(f.fill * 100)}% "${f.text.slice(0, 60)}..."`);
  if (short.some((f) => f.fill < 0.8)) exit = 1;
} else {
  console.log(`  Line fill: all ${fills.length} bullets fill 90-100% of the line`);
}
// Vertical fill: the last line should sit near the bottom margin (0.25in). A short page
// looks empty; the generator can increase line spacing up to 1.5.
{
  const ys = [...run("pdftotext", ["-bbox", pdf, "-"]).matchAll(/yMax="([\d.]+)"/g)].map((m) => +m[1]);
  const pageFill = (Math.max(...ys) - 21.6) / (792 - 18 - 21.6);
  if (pageFill < 0.9) { console.log(`  ✗ [P-06] Page is ${Math.round(pageFill * 100)}% full; raise \\setstretch (max 1.5) until it's 90%+.`); exit = 1; }
  else console.log(`  Page fill: ${Math.round(pageFill * 100)}%`);
}
// An entry header that wraps leaves a date or year alone on the next line.
const orphan = text.split("\n").filter((l) => /^\s*(?:[A-Z][a-z]{2}\s+)?\d{4}\s*$/.test(l));
if (orphan.length) { console.log(`  ✗ [P-07] An entry header wraps (date "${orphan[0].trim()}" on its own line); shorten its stack line or subtitle.`); exit = 1; }
console.log(`  JD terms: ${ranked.length} (${coverable.length} truthful, ${gaps.length} gaps)`);
console.log(`\n1. Missing everywhere (you have these; write them, in the JD's words):\n   ${missing.join(", ") || "none"}`);
console.log(`\n2. Search-only (only in SKILLS, but a fact backs them; prove one in a bullet if it matters):\n   ${searchOnly.join(", ") || "none"}`);
console.log(`\n3. First entry: JD's top provable terms [${top3.join(", ")}] -> found [${top3Hit.join(", ")}]`);
if (top3.length >= 2 && top3Hit.length < 2) {
  console.log("   ✗ [K-01] Fewer than 2 of the JD's top 3 provable terms are in the first entry. Lead the first entry with them, or put the more relevant section (WORK EXPERIENCE or PROJECTS) first.");
  exit = 1;
}

// Links: a dead GitHub or demo link is worse than none.
if (process.env.NO_NET) {
  console.log("\n4. Links: skipped (NO_NET)");
} else {
  const urls = [...new Set((run("pdfinfo", ["-url", pdf]).match(/https?:\/\/\S+/g) || []))];
  const bad = [];
  const unknown = [];
  for (const u of urls) {
    const r = spawnSync("curl", ["-sIL", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "10", u], { encoding: "utf8" });
    const code = Number(r.stdout || 0);
    if (code === 404 || code === 410) bad.push(`${u} (${code})`);
    else if (!code || code >= 400) unknown.push(`${u}${code ? ` (${code})` : ""}`);
  }
  console.log(`\n4. Links: ${urls.length} checked${bad.length ? `\n   ✗ [P-08] Dead: ${bad.join(", ")}` : ", none dead"}${unknown.length ? `\n   ! [P-08] Unreachable from here (check by hand): ${unknown.join(", ")}` : ""}`);
  if (bad.length) exit = 1;
}

// Spelling: words not in the system dictionary, the facts, or the skill aliases (warning only).
const dict = new Set(fs.readFileSync("/usr/share/dict/words", "utf8").toLowerCase().split("\n"));
const vocab = (fs.readFileSync(path.join(__dirname, "..", "kb", "facts.json"), "utf8") + JSON.stringify(SKILL_DICT)).toLowerCase();
const ALSO_OK = new Set(["frontend", "classifying", "databases", "diff", "resubmitting", "dockerized", "upserts", "workflows"]);
const known = (w) => dict.has(w) || ALSO_OK.has(w) || vocab.includes(w) ||
  [["ying", "y"], ["ies", "y"], ["es", ""], ["s", ""], ["ed", ""], ["ed", "e"], ["ing", ""], ["ing", "e"], ["ly", ""], ["er", ""], ["d", ""]]
    .some(([a, b]) => w.endsWith(a) && dict.has(w.slice(0, -a.length) + b));
const typos = [...new Set((text.match(/\b[a-z]{4,}\b/g) || []).filter((w) => !known(w)))];
console.log(`\n5. Spelling: ${typos.length ? `! [P-09] check these: ${typos.join(", ")}` : "no unknown words"}`);

// Role must-haves (role_profiles.json): every resume for this role type carries these words.
{
  const { RP, roleFor } = require("./jd_terms.js");
  const role = roleFor(jd.split(/\r?\n/).slice(0, 4).join(" "), jd);
  const spec = RP.profiles[role];
  if (!spec) {
    console.log(`\n6. Role must-haves: unknown ROLE=${role}; use one of ${RP.order.join("|")}`);
    exit = 1;
  } else {
    const low = text.toLowerCase();
    const missingRole = [...spec.terms.filter((t) => !onPage.has(t)), ...spec.literal.filter((l) => !low.includes(l.toLowerCase()))];
    console.log(`\n6. Role must-haves (${role}): ${missingRole.length ? `✗ [K-02] missing ${missingRole.join(", ")}` : `all ${spec.terms.length + spec.literal.length} present`}`);
    if (missingRole.length) exit = 1;
  }
}

console.log(`\nHonest gaps (never write these; name them in the delivery):\n   ${gaps.join(", ") || "none"}\n`);
process.exit(exit);
