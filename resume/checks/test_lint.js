#!/usr/bin/env node
// Self-check for every checked rule in ../kb/RULES.md: the gold example passes, and one broken copy per rule
// fails (or warns) with that rule's id. The last test fails when a checked rule has no case here.
// Usage: node test_lint.js   (NET=0 skips the one dead-link case that needs the network)
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

// The rules are checked on the made-up person, whoever's facts are in data/kb.
const KB = path.join(__dirname, "..", "kb"), SAMPLE = path.join(__dirname, "..", "..", "tests", "fixtures", "kb");
process.env.STUDIO_KB = SAMPLE;
const gold = fs.readFileSync(path.join(SAMPLE, "examples", "data_engineer_example.tex"), "utf8");
const JD = path.join(__dirname, "fixtures", "tidepool_jd.txt");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));
const covered = new Set();
let n = 0;

// shouldPass: true / false, or null when only the rule id matters (other rules may also fire).
function run(script, name, file, args, shouldPass, id, env = {}) {
  const r = spawnSync("node", [path.join(__dirname, script), file, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  const exitOk = shouldPass === null || (r.status === 0) === shouldPass;
  const idOk = !id || r.stdout.includes(`[${id}]`);
  const ok = exitOk && idOk;
  if (ok && id) covered.add(id);
  n++;
  console.log(`${ok ? "ok  " : "FAIL"} ${id ? `[${id}] ` : ""}${name}`);
  if (!ok) { console.log(r.stdout + r.stderr); process.exitCode = 1; }
  return r;
}
const write = (name, s) => { const f = path.join(tmp, name); fs.writeFileSync(f, s); return f; };
const swap = (a, b, src = gold) => { if (!src.includes(a)) throw new Error(`fixture missing: ${a}`); return src.replace(a, b); };
const dropLine = (marker, src = gold) => src.split("\n").filter((l) => !l.includes(marker)).join("\n");
const lint = (name, tex, shouldPass, id) => run("resume_lint.js", name, write("t.tex", tex), [], shouldPass, id);
const gap = (name, tex, shouldPass, id, env = { NO_NET: "1" }) => run("keyword_gap.js", name, write("g.tex", tex), [JD], shouldPass, id, env);

// ---- resume_lint: T, L, W, S ----
lint("gold example passes", gold, true);
lint("projects before experience passes", gold.replace(/\\section\{PROJECTS\}[\s\S]*?(?=\\section\{PUBLICATIONS\})/, "").replace("\\section{WORK EXPERIENCE}", gold.match(/\\section\{PROJECTS\}[\s\S]*?(?=\\section\{PUBLICATIONS\})/)[0] + "\\section{WORK EXPERIENCE}"), true);

lint("missing fact tag", swap(" % f:quillon.page-scans", ""), false, "T-01");
lint("unknown fact id", swap("% f:quillon.page-scans", "% f:quillon.nonexistent"), false, "T-02");
lint("fact from another role", swap("% f:quillon.page-scans", "% f:copperfern.scan-volume"), false, "T-03");
lint("invented number", swap("overnight batch \\textbf{35\\%}", "overnight batch \\textbf{45\\%}"), false, "T-04");
lint("stuffed keyword", swap("a finished report.", "a finished report on Kubernetes."), false, "T-05");
lint("number spelled out", swap("overnight batch \\textbf{35\\%}", "overnight batch by forty percent"), false, "T-06");
lint("leadership claim", swap("Queued \\textbf{2,500+} scanned pages", "Led the team that queued \\textbf{2,500+} scanned pages"), false, "T-06");
lint("product not in the fact", swap("a finished report.", "a finished report via Snowpipe."), false, "T-07");
lint("SIEM claim", swap("a box of newspapers", "a box of SIEM newspapers"), false, "T-08");
lint("production at Brightkelp", swap("Scheduled model updates with", "Scheduled production model updates with"), false, "T-08");
lint("invented tool in project stack line", swap("\\textit{Python, pandas, NumPy}", "\\textit{Python, pandas, NumPy, Kafka}"), false, "T-09");
lint("known gap in SKILLS", swap("Cloud & Azure, AWS. \\\\", "Cloud & Azure, AWS, Redshift. \\\\"), false, "T-10");
lint("Spark Streaming in SKILLS", swap("SQL, Python, PySpark, Bash.", "SQL, Python, PySpark, Spark Streaming, Bash."), false, "T-10");

lint("missing EDUCATION", gold.replace(/\\section\{EDUCATION\}[\s\S]*?(?=\\end\{document\})/, ""), false, "L-01");
// SUMMARY: only an approved role-family text, and only first.
const sums = write("sums.json", JSON.stringify({ data_engineer: { approved: true, text: "Data engineer who cut failed loads 31% at Copperfern." }, ml_engineer: { approved: false, text: "ML engineer." } }));
const lintSum = (name, tex, shouldPass, id) => run("resume_lint.js", name, write("t.tex", tex), [], shouldPass, id, { SUMMARIES: sums });
lintSum("approved SUMMARY first passes", swap("\\section{SKILLS}", "\\section{SUMMARY}\nData engineer who cut failed loads 31\\% at Copperfern.\n\\section{SKILLS}"), true);
lintSum("unapproved SUMMARY", swap("\\section{SKILLS}", "\\section{SUMMARY}\nML engineer.\n\\section{SKILLS}"), false, "L-02");
lintSum("SUMMARY below SKILLS", swap("\\section{WORK EXPERIENCE}", "\\section{SUMMARY}\nData engineer who cut failed loads 31\\% at Copperfern.\n\\section{WORK EXPERIENCE}"), false, "L-03");
lint("OBJECTIVE section", swap("\\section{SKILLS}", "\\section{OBJECTIVE}\nData engineer.\n\\section{SKILLS}"), false, "L-02");
lint("education not last", gold.replace(/\\section\{EDUCATION\}[\s\S]*?(?=\\end\{document\})/, "").replace("\\section{SKILLS}", gold.match(/\\section\{EDUCATION\}[\s\S]*?(?=\\end\{document\})/)[0] + "\\section{SKILLS}"), false, "L-03");
lint("phone missing from header", swap("+1 (555) 010-0100 \\,|\\, ", ""), false, "L-04");
lint("work authorization in header", swap("janedoe.github.io}}", "janedoe.github.io} \\,|\\, US Citizen}"), false, "L-05");
lint("relocation note in header", swap("janedoe.github.io}}", "janedoe.github.io} \\,|\\, Open to relocation}"), false, "L-06");
const headline = (h) => swap("\n\\end{center}", ` \\\\[1pt]\n{\\small ${h}} % headline\n\\end{center}`);
lint("a headline in the posting's words passes", headline("\\textbf{Data Engineer} \\,|\\, Python, SQL, Airflow"), true);
lint("headline title claims a level", headline("\\textbf{Senior Data Engineer} \\,|\\, Python, SQL"), false, "L-16");
lint("headline names a term no fact backs", headline("\\textbf{Data Engineer} \\,|\\, Python, Scala"), false, "L-16");
lint("GPA in education", swap("and Policy \\hfill \\textbf{Aug 2023", "and Policy (GPA 3.9) \\hfill \\textbf{Aug 2023"), false, "L-07");
lint("parenthetical on employer line", swap("\\textbf{Quillon} \\hfill Dayton", "\\textbf{Quillon} (AI research lab) \\hfill Dayton"), null, "L-08");
lint("Copperfern location changed", swap("\\hfill Toledo, OH", "\\hfill Boston, MA"), false, "L-09");
lint("wrong Quillon title", swap("\\textit{Backend Developer Intern}", "\\textit{Software Engineer Intern}"), false, "L-10");
lint("claim on the role line", swap("-- extended from Co-op", "-- promoted to team lead"), false, "L-10");
const volunteer = (label) => swap("\\textbf{Copperfern} --", "\\textbf{Mapleroot} \\hfill Remote \\\\\n\\textit{Web Developer}" + label
  + " \\hfill \\textbf{Sep 2026 -- Present}\n\\begin{itemize}\n"
  + "\\item Fixed a planting assistant that answered its own reminders by tagging what Claude wrote. % f:mapleroot.reminders\n"
  + "\\item Wrote a Python setup script that installs the map and its sample trees. % f:mapleroot.setup\n"
  + "\\end{itemize}\n\\textbf{Copperfern} --");
lint("a volunteer role that says so passes", volunteer(" -- Volunteer"), true);
lint("a volunteer role without its label", volunteer(""), false, "L-10");
lint("Quillon with one bullet", dropLine("% f:quillon.page-scans", dropLine("% f:quillon.captions")), false, "L-11");
lint("wrong Copperfern sub-block title", swap("\\textit{Data Platform Co-op}", "\\textit{Data Engineer}"), false, "L-10");
lint("unavailable project", swap("https://github.com/janedoe/kiln-lab", "https://github.com/janedoe/Mapbook").replace("\\textbf{Kiln Lab}", "\\textbf{Mapbook}"), false, "L-12");
lint("invented project subtitle", swap("\\textbf{LedgerLift} -- Agent for Old Invoice Portals", "\\textbf{LedgerLift} -- Kubernetes Platform"), false, "L-12");
lint("wrong project date", swap("\\hfill \\textbf{Aug 2026}", "\\hfill \\textbf{Jan 2024}"), false, "L-12");
lint("look-alike repo link", swap("https://github.com/janedoe/LedgerLift}", "https://github.com/janedoe/LedgerLift-Enterprise}"), false, "L-12");

lint("duty phrase", swap("a finished report.", "a finished report for the team."), false, "W-01");
lint("buzzword", swap("Shortened the overnight batch", "Streamlined the overnight batch"), false, "W-02");
lint("one fact behind 3 bullets", swap("% f:copperfern.route-model", "% f:copperfern.late-scan"), false, "W-24");
lint("same opening verb 3 times", swap("Wrote Great Expectations", "Cut Great Expectations", swap("Shortened the overnight", "Cut the overnight")), false, "W-03");
lint("three bold spans", swap("across 9 nightly Airflow workflows", "across \\textbf{9} nightly \\textbf{Airflow} workflows"), false, "W-04");
lint("entry must open with its story", (() => {
  const lines = gold.split("\n");
  const i = lines.findIndex((l) => l.includes("% f:copperfern.late-scan"));
  lines[i] = "\\item Linked Microsoft Fabric to the Databricks catalog, so planners can trace any of 60 governed tables back to the scanner it came from. % f:copperfern.lineage";
  return lines.join("\n");
})(), false, "W-05");
lint("thin bullet (warn)", swap("Queued \\textbf{2,500+} scanned pages a day through a Python service and an Airflow ETL job, so a box of newspapers is searchable overnight.", "Streamed posts through a Python collection service."), null, "W-06");
lint("tool-list bullet (warn)", swap("and an Airflow ETL job,", "and an Airflow ETL job with Python, SQL, ELT, data pipelines, and Docker,"), null, "W-07");
lint("no result or reason (warn)", swap("Queued \\textbf{2,500+} scanned pages a day through a Python service and an Airflow ETL job, so a box of newspapers is searchable overnight.", "Streamed pages through a Python scanning service into an Airflow ETL layer for the NLP classifier and its datasets."), null, "W-08");
lint("one term in 5 bullets (warn)", swap("Wrote Great Expectations tests", "Wrote Airflow and Great Expectations tests"), null, "W-09");
lint("too few hooked bullets (warn)", (() => {
  let s = gold;
  for (const id of ["copperfern.late-scan", "ledgerlift.ledger", "ledgerlift.no-double-pay", "quillon.captions", "brightkelp.model-release", "shelfwise.setups"]) s = s.split("\n").map((l) => l.includes(`% f:${id}`) ? "\\item Streamed records through a Python scanning service into an Airflow ETL layer for the classifier each day. % f:quillon.page-scans" : l).join("\n");
  return s;
})(), null, "W-10");
lint("templated endings (warn)", ["Chained \\textbf{2} Airflow DAGs", "Lined up kiln", "Estimated how heat", "Let \\textbf{2} workers"].reduce((s, start) => s.split("\n").map((l) => l.includes(start) ? l.replace(/\. % f:/, ", cutting runs 3. % f:") : l).join("\n"), gold), null, "W-11");
lint("AI-tell word", swap("Shortened the overnight batch", "Honed the overnight batch"), false, "W-02");
lint("AI-tell phrase", swap("with the routing and finance teams", "as a team player with the routing and finance teams"), false, "W-01");
lint("four bullets built the same way (warn)", gold.split("\n").map((l, i, all) => {
  const items = all.map((x, j) => (x.startsWith("\\item ") ? j : -1)).filter((j) => j >= 0).slice(0, 4);
  return items.includes(i) ? l.replace("\\item ", "\\item Switched the team to ") : l;
}).join("\n"), null, "W-23");
lint("same percentage twice (warn)", swap("cutting review \\textbf{18\\%}", "cutting review \\textbf{31\\%}"), null, "W-12");

lint("two SKILLS rows", dropLine("Databases & Snowflake", dropLine("Data Quality \\& Modeling", dropLine("Engineering Practices", dropLine("Cloud & Azure, AWS")))), false, "S-01");
lint("CS Foundations row", swap("Cloud & Azure, AWS. \\\\", "CS Foundations & Operating systems. \\\\"), false, "S-02");

// ---- keyword_gap: P, K (each case compiles a PDF) ----
gap("gold example passes", gold, true);
gap("compile error", swap("\\begin{document}", "\\begin{document}\\undefinedmacroxyz"), false, "P-01");
gap("two pages", gold.replace(/\\setstretch\{[\d.]+\}/, "\\setstretch{2.4}"), false, "P-02");
const loose = gold.replace(/\\setstretch\{[\d.]+\}/, "\\setstretch{1.1}"); // room on the page, so only the rule under test fires
gap("contact row wraps", swap("Columbus, OH \\,|\\, ", "Columbus, OH \\,|\\, open to a conversation any weekday afternoon or evening, in person or by phone \\,|\\, ", loose), false, "P-03");
gap("bullet wraps", swap("start the day with a finished report.", "start the day with a finished report, every single night of the quarter, without fail."), false, "P-04");
gap("short bullet", swap("Shortened the overnight batch \\textbf{35\\%} by running 10 Airflow DAGs side by side in Docker, so depot managers start the day with a finished report.", "Cut nightly overnight batch \\textbf{35\\%}."), false, "P-05");
gap("page under 90% full", gold.replace(/\\setstretch\{[\d.]+\}/, "\\setstretch{0.98}").replace(/\\textbf\{Kiln Lab\}[\s\S]*?\\end\{itemize\}/, "").replace(/\\section\{PUBLICATIONS\}\n.*\n/, ""), false, "P-06");
gap("entry header wraps", swap("\\textit{Python, SQLite, Playwright, pytest}", "\\textit{Python, SQLite, Playwright, pytest, GitHub Actions, CI, Claude}", loose), false, "P-07");
if (process.env.NET === "0") console.log("skip [P-08] dead link (NET=0)"), covered.add("P-08");
else {
  const r = gap("dead link", swap("https://example.com/ledgerlift-demo", "https://github.com/janedoe/no-such-repo-for-rules-test"), null, "P-08", {});
  if (/Unreachable/.test(r.stdout) && !/Dead:/.test(r.stdout)) console.log("     (offline: the dead link could not be confirmed)");
}
gap("misspelling (warn)", swap("Shortened the overnight batch", "Shortened the overnihgt batch"), true, "P-09");
gap("top terms missing from the first entry", gold.replace("Showed with Python that", "Showed that").replace("delivery tables in \\textbf{SQL} with", "delivery tables with"), false, "K-01");
gap("role must-have missing", gold.replace("Airflow, Databricks, Azure", "Airflow, Azure").replace("Azure Synapse and Databricks, taking", "Azure Synapse, taking"), false, "K-02");

// ---- ats_parse: A (one real compile; mutations run on its parsed text through ATS_TEXT) ----
{
  const tex = write("a.tex", gold);
  spawnSync("tectonic", [tex], { cwd: tmp });
  run("ats_parse.js", "gold PDF parses intact", tex, [], true);
  const parsed = spawnSync("pdftotext", [path.join(tmp, "a.pdf"), "-"], { encoding: "utf8" }).stdout;
  const ats = (name, text, id) => run("ats_parse.js", name, tex, [], false, id, { ATS_TEXT: write("a.txt", text) });
  const cut = (a, b) => { if (!parsed.includes(a)) throw new Error(`parsed text missing: ${a}`); return parsed.replace(a, b); };
  run("ats_parse.js", "no PDF", write("none.tex", gold), [], false, "A-01");
  // A-09: the same page in two columns. A line-based reader merges the columns, so headings and entry lines mix.
  {
    const a = gold.indexOf("\\section{SKILLS}"), b = gold.indexOf("\\section{PROJECTS}"), e = gold.indexOf("\\end{document}");
    const two = write("two.tex", gold.slice(0, a) + "\\noindent\\begin{minipage}[t]{0.49\\textwidth}\n" + gold.slice(a, b)
      + "\\end{minipage}\\hfill\\begin{minipage}[t]{0.49\\textwidth}\n" + gold.slice(b, e) + "\\end{minipage}\n" + gold.slice(e));
    spawnSync("tectonic", [two], { cwd: tmp });
    run("ats_parse.js", "two-column layout (second parser)", two, [], false, "A-09");
  }
  ats("image-only PDF", "JANE DOE\n", "A-01");
  ats("name not first", "Resume\n" + parsed, "A-02");
  ats("no email up top", cut("jane.doe@example.com |", ""), "A-02");
  ats("heading merged into text", cut("\nSKILLS\n", "\nSKILLS Languages\n"), "A-03");
  ats("ligature glyph", cut("workflows", "work\uFB02ows"), "A-04");
  ats("bullet text lost", cut("daylight-saving shift", "daylight shift"), "A-05");
  ats("date lost", cut("Jan 2024 – Jun 2024", "Jan 2024"), "A-06");
  ats("profile link hidden", cut("linkedin.com/in/janedoe", "LinkedIn"), "A-07");
  ats("word hyphenated across lines", cut("Databricks", "Data-\nbricks"), "A-08");
}

// ---- outreach_check: O ----
const goodOutreach = `## Hiring manager email
Hi Dana, your post on clock changes in Airflow hit close to home. At Copperfern I linked 31% of our failed loads to a daylight-saving shift and fixed them by storing scan times in UTC. I'm applying for the Data Engineer I role. Would you have 20 minutes in the next two weeks for a short call? github.com/janedoe

## Referral note
Hi Sam, I saw the Data Engineer I opening on your team and I'm applying. Would you be open to referring me, or pointing me to the right person? Happy to send details.`;
const out = (name, md, shouldPass, id) => run("outreach_check.js", name, write("o.md", md), [], shouldPass, id);
out("good messages pass", goodOutreach, true);
out("missing referral note", goodOutreach.split("## Referral note")[0], false, "O-01");
out("email over 120 words", goodOutreach.replace("github.com/janedoe", "I also built the alerting. ".repeat(25) + "github.com/janedoe"), false, "O-02");
out("long referral note", goodOutreach.replace("Happy to send details.", "Happy to send details. ".repeat(12)), false, "O-03");
out("templated opener", goodOutreach.replace("Hi Dana,", "Hi Dana, I hope this finds you well."), false, "O-04");
out("buzzword", goodOutreach.replace("I'm applying for the Data Engineer I role.", "I'm passionate about data and excited to leverage my skills."), false, "O-04");
out("placeholder left (warn)", goodOutreach.replace("your post on clock changes", "your post on {{their work}}"), true, "O-05");
out("em dash", goodOutreach.replace("hit close to home.", "hit close to home — it matched my work."), false, "O-06");
out("two exclamation marks", goodOutreach.replace("hit close to home.", "hit close to home! Truly!"), false, "O-07");
out("no contractions (warn)", goodOutreach.replace(/I'm/g, "I am"), true, "O-08");
out("long sentences", goodOutreach.replace(/(Hi Dana[\s\S]*?github)/, (m) => m.replace(/\. /g, ", and ")), false, "O-09");
out("no ask for a call", goodOutreach.replace("Would you have 20 minutes in the next two weeks for a short call?", "Would you consider my application?"), false, "O-10");
out("mentions an attachment", goodOutreach.replace("github.com/janedoe", "My resume is attached. github.com/janedoe"), false, "O-11");

// ---- role_profiles.json: every must-have word is truthful ----
{
  const { SKILL_DICT, withImplied } = require("../kb/skill_dict.js");
  const F = JSON.parse(fs.readFileSync(path.join(SAMPLE, "facts.json"), "utf8"));
  const RP = JSON.parse(fs.readFileSync(path.join(KB, "role_profiles.json"), "utf8"));
  const truthful = new Set([...withImplied(F.facts.flatMap((f) => f.skills)), ...F.skills_only.terms]);
  const bad = [];
  for (const [role, spec] of Object.entries(RP.profiles)) for (const t of spec.terms) if (!SKILL_DICT[t] || !truthful.has(t)) bad.push(`${role}:${t}`);
  console.log(`${bad.length ? "FAIL" : "ok  "} role must-haves are all truthful${bad.length ? ": " + bad.join(", ") : ""}`);
  if (bad.length) process.exitCode = 1;
}

// ---- coverage: every checked rule in RULES.md has a case above ----
{
  const rules = fs.readFileSync(path.join(KB, "RULES.md"), "utf8").split("\n")
    .map((l) => l.match(/^\|\s*([A-Z]-\d\d)\s*\|[^|]*\|\s*(resume_lint|keyword_gap|ats_parse|outreach_check)\b/)).filter(Boolean).map((m) => m[1]);
  const missing = rules.filter((id) => !covered.has(id));
  console.log(`${missing.length ? "FAIL" : "ok  "} every checked rule (${rules.length}) has a passing test${missing.length ? "; missing: " + missing.join(", ") : ""}`);
  if (missing.length) process.exitCode = 1;
  console.log(`\n${n} cases, ${process.exitCode ? "FAILED" : "all ok"}`);
}
