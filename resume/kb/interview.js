#!/usr/bin/env node
/**
 * KB rebuild phase 2: the question sheets. One markdown file per job or project in interview/, one section per work
 * item, with the same questions every time. You answer in the file (or in chat); this script reads your answers back
 * into the entry files, then rewrites every sheet from the entries, so running it twice changes nothing and an answer
 * is never lost. Steps start from the KB's own words for you to edit; nothing else is filled in for you.
 *
 * Usage: npm run kb:interview   (reads answers, updates entries/ and facts.json, rewrites interview/)
 */
const fs = require("fs");
const path = require("path");
const { entries, text, DIR, OUT } = require("./build.js");

const { KB } = require("./where.js");
const SHEETS = path.join(KB, "interview");
const MINED = path.join(KB, "mined");
const SCALAR = ["problem", "before", "my_part", "team", "measured", "users"];
const LISTS = ["steps", "decisions"];
const QUESTIONS = {
  problem: "What was broken, slow, risky or missing before you started?",
  before: "The number before your work (failure rate, runtime, hours), with its unit. Blank if you don't know.",
  my_part: "What you did yourself.",
  team: "Who else worked on it and what they did; who you reported to.",
  steps: "What you did, in order. These start from the KB's words: fix, add or delete lines.",
  decisions: "What you chose, and what you considered instead.",
  measured: "How you knew it worked: the test, the comparison, the time window.",
  users: "Who used the result.",
  confirmed: "yes when everything in this item is right. A blank answer changes nothing; write none to clear one.",
};
// Generic words a README mentions that say nothing about the project (git, bash): not worth asking about.
const NOISE = new Set(["git", "bash", "linux", "documentation", "cross-functional", "debugging", "agile"]);

// The KB's own `how`, split into steps at sentence and semicolon breaks, as a starting point to edit.
const draftSteps = (how = "") => how.split(/;\s+|\.\s+(?=[A-Z])/).map((s) => s.trim().replace(/\.$/, "")).filter((s) => s.length > 3);

function sheet(e, mined) {
  const head = e.kind === "role" ? `${e.entry.title}, ${e.entry.employer} · ${e.entry.dates} · ${e.entry.location}` : `${e.entry.name}${e.entry.descriptor ? ` (${e.entry.descriptor})` : ""} · ${e.entry.dates || "no dates"} · ${e.entry.repo || "private, no link"}`;
  const L = [`# ${e.kind === "role" ? e.entry.employer : e.entry.name}: question sheet`, "", head, "",
    "Answer after each `name:` (lists as `- ` lines). Leave anything you don't know blank; nothing is guessed.",
    "Set `confirmed: yes` when an item is right, then run `npm run kb:interview` (or tell Claude you've answered).", "",
    ...Object.entries(QUESTIONS).map(([k, q]) => `- **${k}**: ${q}`), ""];
  if (mined) {
    L.push("## What the code shows", "",
      `- ${mined.commits} commits, ${mined.first} to ${mined.last}${mined.co_authored_by_ai ? `; ${mined.co_authored_by_ai} co-authored by an AI coding agent` : ""}`,
      `- ${mined.code_files} code files (${mined.languages.join(", ")}); about ${mined.test_cases} test cases in ${mined.test_files} test files`);
    for (const c of mined.ci) L.push(`- CI "${c.name}": ${c.runs.slice(0, 4).join("; ") || "no run steps"}`);
    const only = mined.readme_only.filter((t) => !NOISE.has(t));
    if (only.length) L.push(`- The README names these, the code doesn't show them: ${only.join(", ")}. Say which are real, and where.`);
    if (mined.readme_numbers.length) L.push("- Numbers in the README, each a claim to confirm or drop:", ...mined.readme_numbers.slice(0, 12).map((n) => `  - ${n}`));
    L.push("");
  }
  for (const it of e.items) {
    L.push(`## ${it.id}`, "", `KB today (${it.status}; ${it.source || "no source"}): ${it.how}${it.why ? `. So: ${it.why}` : ""}`);
    if ((it.numbers || []).length) L.push(`Numbers: ${it.numbers.map((n) => `${n.value} ${n.of}`).join("; ")}`);
    if ((it.hook || []).length) L.push(`Hooks: ${it.hook.join("; ")}`);
    if (it.note) L.push(`Note: ${it.note}`);
    L.push("");
    for (const k of SCALAR.slice(0, 4)) L.push(`${k}: ${it[k] || ""}`);
    for (const k of LISTS) { L.push(`${k}:`); for (const s of it[k] || (k === "steps" ? draftSteps(it.how) : [])) L.push(`- ${s}`); if (!(it[k] || []).length && k === "decisions") L.push("- "); }
    for (const k of SCALAR.slice(4)) L.push(`${k}: ${it[k] || ""}`);
    L.push(`confirmed: ${it.confirmed ? "yes" : "no"}`, "");
  }
  return L.join("\n");
}

// Reads one sheet's answers: { itemId: { problem, steps: [...], confirmed: true, ... } }.
function answers(md) {
  const out = {};
  let cur = null, list = null;
  for (const line of md.split("\n")) {
    const h = /^## ([a-z][\w-]*\.[\w.-]+)\s*$/.exec(line);
    if (h) { cur = out[h[1]] = {}; list = null; continue; }
    if (/^## /.test(line)) { cur = null; continue; }
    if (!cur) continue;
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (kv && (SCALAR.includes(kv[1]) || LISTS.includes(kv[1]) || kv[1] === "confirmed")) {
      list = LISTS.includes(kv[1]) ? (cur[kv[1]] = []) : null;
      if (kv[1] === "confirmed") cur.confirmed = /^y(es)?$/i.test(kv[2].trim());
      else if (!list) cur[kv[1]] = kv[2].trim();
      continue;
    }
    const li = /^\s*-\s+(.*)$/.exec(line);
    if (list && li && li[1].trim()) list.push(li[1].trim());
  }
  return out;
}

// Puts a sheet's answers into the entry's items; returns how many items changed.
function apply(entry, got, today) {
  let changed = 0;
  for (const it of entry.items) {
    const a = got[it.id]; if (!a) continue;
    const before = JSON.stringify(it);
    // A blank answer leaves the KB as it is (a sheet written before an entry changed can't erase it); `none` clears.
    for (const k of [...SCALAR, ...LISTS]) {
      const v = a[k]; if (v === undefined || !v.length) continue;
      if ((Array.isArray(v) ? v.join(" ") : v).trim().toLowerCase() === "none") delete it[k]; else it[k] = v;
    }
    if (a.confirmed && !it.confirmed) it.confirmed = today;
    if (a.confirmed === false) delete it.confirmed;
    if (JSON.stringify(it) !== before) changed++;
  }
  return changed;
}

// Your local date (en-CA prints YYYY-MM-DD); UTC would date an evening answer tomorrow.
function run(today = new Date().toLocaleDateString("en-CA")) {
  fs.mkdirSync(SHEETS, { recursive: true });
  let changed = 0;
  for (const e of entries().list) {
    const file = path.join(SHEETS, `${e.key}.md`), entryFile = path.join(DIR, `${e.key}.json`);
    if (fs.existsSync(file)) {
      const entry = JSON.parse(fs.readFileSync(entryFile, "utf8"));
      const n = apply(entry, answers(fs.readFileSync(file, "utf8")), today);
      if (n) { fs.writeFileSync(entryFile, JSON.stringify(entry, null, 2) + "\n"); changed += n; }
    }
  }
  fs.writeFileSync(OUT, text());
  for (const e of entries().list) {
    if (e.entry.status === "unavailable") continue;
    const m = path.join(MINED, `${e.key}.json`);
    fs.writeFileSync(path.join(SHEETS, `${e.key}.md`), sheet(e, fs.existsSync(m) ? JSON.parse(fs.readFileSync(m, "utf8")) : null));
  }
  return changed;
}

module.exports = { sheet, answers, apply, run, draftSteps };

if (require.main === module) {
  const n = run();
  const list = entries().list.flatMap((e) => e.items), done = list.filter((i) => i.confirmed).length;
  console.log(`${n} work item(s) updated from your answers; ${done} of ${list.length} confirmed. Sheets in resume/kb/interview/.`);
}
