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
const you = require("../kb/where.js");
const FACTS = you.facts();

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

// The first entry, read from the source so the boundary is exact: down to the end of your newest paid employer's jobs
// when WORK EXPERIENCE leads (a volunteer role above it counts too), or the lead project when PROJECTS does.
const LEAD = you.leadJobs(FACTS);
const firstEntry = (() => {
  const at = Math.min(...["\\section{WORK EXPERIENCE}", "\\section{PROJECTS}"].map((h) => src.indexOf(h)).filter((i) => i >= 0));
  if (!Number.isFinite(at)) return "";
  const rest = src.slice(at);
  const last = rest.startsWith("\\section{WORK EXPERIENCE}") ? Math.max(...LEAD.map((k) => rest.indexOf(`\\textit{${you.texEsc(FACTS.roles[k].title)}}`))) : -1;
  const end = rest.indexOf("\\end{itemize}", Math.max(0, last));
  return plain(rest.slice(0, end === -1 ? undefined : end).replace(/(?<!\\)%.*$/gm, ""));
})();

const onPage = skillsIn(text);
const skillsSection = (text.match(/SKILLS([\s\S]*?)(?:WORK EXPERIENCE|PROJECTS)/) || [])[1] || "";
const inBullets = skillsIn(text.replace(skillsSection, " "));
const lead = skillsIn(firstEntry);

const { gaps, coverable } = split(ranked, FACTS);
const missing = coverable.filter((t) => !onPage.has(t));
const searchOnly = coverable.filter((t) => onPage.has(t) && !inBullets.has(t) && bulletBacked.has(t));
// Only expect terms the first entry's facts can prove.
const leadRoles = (() => {
  const w = src.indexOf("\\section{WORK EXPERIENCE}");
  const p = src.indexOf("\\section{PROJECTS}");
  if (p !== -1 && (w === -1 || p < w)) {
    const lead = Object.entries(FACTS.projects).find(([, proj]) => proj.repo ? firstEntry.includes(proj.repo.replace("https://", "")) : firstEntry.includes(proj.name));
    return lead ? [`project:${lead[0]}`] : [];
  }
  return LEAD;
})();
const top3 = topTerms(coverable, FACTS, leadRoles);
const top3Hit = top3.filter((t) => lead.has(t));
// Two of the three, or as many as that entry's approved lines and tools can show at all.
const showable = new Set(FACTS.facts.filter((f) => leadRoles.includes(f.role)).flatMap((f) => [...(f.bullets || []).flatMap((b) => [...skillsIn(plain(b.text || b))]), ...(f.role.startsWith("project:") ? f.skills : [])]));
const need = Math.min(2, top3.filter((t) => showable.has(t)).length);

console.log(`\nKeyword gap: ${path.basename(tex)} vs ${path.basename(jdArg)}`);
console.log(`  Pages: ${pages}${pages === 1 ? "" : "  ✗ [P-02] must be one page (lower \\setstretch, then trim the weakest bullet)"}`);
if (pages !== 1) exit = 1;
// Your contact details: one row in a one-line layout, two at most in the others.
const { oneLine } = you.layout(src);
const rows = oneLine ? 1 : 2;
const contactRows = text.split("\n").slice(0, 8).filter((l, i, top) => !top.slice(0, i + 1).some((x) => /^\s*(SKILLS|SUMMARY)\s*$/.test(x))).filter((l) => you.contact().some((c) => l.includes(c.text)));
if (!contactRows.length || contactRows.length > rows) { console.log(`  ✗ [P-03] Contact details take ${contactRows.length} lines (at most ${rows}); shorten the header line.`); exit = 1; }
// How long a bullet may run is the template's: one line, or two. In -layout text a wrapped bullet continues on an
// indented line.
{
  const lines = text.split("\n");
  const more = (i) => i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/•/.test(lines[i]);
  const wrapped = lines.filter((l, i) => /•/.test(l) && Array.from({ length: rows }, (_, k) => i + 1 + k).every(more));
  if (wrapped.length) {
    console.log(`  ✗ [P-04] ${wrapped.length} bullet(s) wrap past ${oneLine ? "one line" : "two lines"}, e.g. "${wrapped[0].trim().slice(0, 70)}..."; cut words until each fits.`);
    exit = 1;
  }
}
// Line fill: measure each bullet's real rendered width from the PDF word boxes. A bullet that
// ends well short of the right margin wastes the most-read space on the page: fill the line with the missing STAR
// piece, never with filler. Only in a one-line layout; elsewhere a bullet may be any length up to two lines.
const margin = (side) => Number((src.match(new RegExp(`${side}=([\\d.]+)in`)) || [])[1] || 0.5);
const fills = !oneLine ? [] : (() => {
  const xml = run("pdftotext", ["-bbox-layout", pdf, "-"]);
  const right = 612 - margin("right") * 72; // letter width minus the margin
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
} else if (oneLine) {
  console.log(`  Line fill: all ${fills.length} bullets fill 90-100% of the line`);
}
// Vertical fill: the last line should sit near the bottom margin. A page that ends early fails while the entries on it
// have more to tell (facts with an approved line, not used yet); when they don't, a short page is simply your history.
{
  const ys = [...run("pdftotext", ["-bbox", pdf, "-"]).matchAll(/yMax="([\d.]+)"/g)].map((m) => +m[1]);
  const top = margin("top") * 72, pageFill = (Math.max(...ys) - top) / (792 - margin("bottom") * 72 - top);
  const used = new Set([...src.matchAll(/^\\item .*% f:(\S+)/gm)].flatMap((m) => m[1].split(",")));
  const shown = [...new Set(FACTS.facts.filter((f) => used.has(f.id)).map((f) => f.role))], most = you.mostBullets(shown.length);
  const spare = shown.reduce((n, role) => {
    const of = FACTS.facts.filter((f) => f.role === role && (f.bullets || []).length), on = [...src.matchAll(/^\\item .*% f:([\w.-]+)/gm)].filter((m) => of.some((f) => f.id === m[1])).length;
    return n + Math.max(0, Math.min(most - on, of.filter((f) => !used.has(f.id)).length));
  }, 0);
  if (pageFill >= 0.9) console.log(`  Page fill: ${Math.round(pageFill * 100)}%`);
  else if (spare < 3) console.log(`  ! [P-06] Page is ${Math.round(pageFill * 100)}% full: everything you have is on it. Add work items, or pick the roomy template.`);
  else { console.log(`  ✗ [P-06] Page is ${Math.round(pageFill * 100)}% full; raise \\setstretch, add bullets, or pick the classic template, which takes lines of any length.`); exit = 1; }
}
// An entry header that wraps leaves a date or year alone on the next line.
const orphan = text.split("\n").filter((l) => /^\s*(?:[A-Z][a-z]{2}\s+)?\d{4}\s*$/.test(l));
if (orphan.length) { console.log(`  ✗ [P-07] An entry header wraps (date "${orphan[0].trim()}" on its own line); shorten its stack line or subtitle.`); exit = 1; }
console.log(`  JD terms: ${ranked.length} (${coverable.length} truthful, ${gaps.length} gaps)`);
console.log(`\n1. Missing everywhere (you have these; write them, in the JD's words):\n   ${missing.join(", ") || "none"}`);
console.log(`\n2. Search-only (only in SKILLS, but a fact backs them; prove one in a bullet if it matters):\n   ${searchOnly.join(", ") || "none"}`);
console.log(`\n3. First entry: JD's top provable terms [${top3.join(", ")}] -> found [${top3Hit.join(", ")}]`);
if (top3.length >= 2 && top3Hit.length < need) {
  console.log(`   ✗ [K-01] Fewer than ${need} of the JD's top 3 provable terms are in the first entry. Lead the first entry with them, or put the more relevant section (WORK EXPERIENCE or PROJECTS) first.`);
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
const vocab = (JSON.stringify(FACTS) + JSON.stringify(SKILL_DICT)).toLowerCase();
const ALSO_OK = new Set(["frontend", "classifying", "databases", "diff", "resubmitting", "dockerized", "upserts", "workflows"]);
const known = (w) => dict.has(w) || ALSO_OK.has(w) || vocab.includes(w) ||
  [["ying", "y"], ["ies", "y"], ["es", ""], ["s", ""], ["ed", ""], ["ed", "e"], ["ing", ""], ["ing", "e"], ["ly", ""], ["er", ""], ["d", ""]]
    .some(([a, b]) => w.endsWith(a) && dict.has(w.slice(0, -a.length) + b));
const typos = [...new Set((text.match(/\b[a-z]{4,}\b/g) || []).filter((w) => !known(w)))];
console.log(`\n5. Spelling: ${typos.length ? `! [P-09] check these: ${typos.join(", ")}` : "no unknown words"}`);

// Role must-haves (role_profiles.json): every resume for this role type carries the ones you have.
{
  const { RP, roleFor, mustHaves } = require("./jd_terms.js");
  const role = roleFor(jd.split(/\r?\n/).slice(0, 4).join(" "), jd);
  const spec = RP.profiles[role];
  if (!spec) {
    console.log(`\n6. Role must-haves: unknown ROLE=${role}; use one of ${RP.order.join("|")}`);
    exit = 1;
  } else {
    const low = text.toLowerCase();
    const must = mustHaves(spec, FACTS);
    const missingRole = [...must.terms.filter((t) => !onPage.has(t)), ...must.literal.filter((l) => !low.includes(l.toLowerCase()))];
    console.log(`\n6. Role must-haves (${role}): ${missingRole.length ? `✗ [K-02] missing ${missingRole.join(", ")}` : `all ${must.terms.length + must.literal.length} present`}`);
    if (missingRole.length) exit = 1;
  }
}

console.log(`\nHonest gaps (never write these; name them in the delivery):\n   ${gaps.join(", ") || "none"}\n`);
process.exit(exit);
