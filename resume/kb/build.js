#!/usr/bin/env node
/**
 * The KB you edit is one file per job or project in entries/ (plus entries/_shared.json for the header, education,
 * SKILLS-only terms and the order). facts.json is rebuilt from them for every reader (the generator, the checks and
 * Studio), so those keep one shape while the entry files grow richer (reports/Experience and projects KB rebuild.md).
 * Run `npm run kb` after editing an entry; kb-entries.test.ts fails while facts.json is stale.
 */
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "entries");
const OUT = path.join(__dirname, "facts.json");
const read = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));

// Every entry file, in the order _shared.json lists them (newest role first, then projects).
function entries() {
  const shared = read("_shared.json");
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".json") && f !== "_shared.json").map((f) => f.slice(0, -5));
  const missing = files.filter((k) => !shared.order.includes(k));
  if (missing.length) throw new Error(`entries/_shared.json "order" doesn't list: ${missing.join(", ")}`);
  return { shared, list: shared.order.map((key) => ({ key, ...read(`${key}.json`) })) };
}

// A work item as the readers know a fact: its role key, and its approved lines as `bullets`.
function fact(item, e) {
  const { approved_lines, status, ...rest } = item;
  const f = { id: rest.id, role: e.kind === "role" ? e.key : `project:${e.key}`, ...rest };
  if (approved_lines) f.bullets = approved_lines;
  return f;
}

function build() {
  const { shared, list } = entries();
  const out = { _readme: shared._readme, header: shared.header, education: shared.education, roles: {}, employer_notes: {}, projects: {}, facts: [] };
  const ids = new Set();
  for (const e of list) {
    if (e.kind === "role") out.roles[e.key] = e.entry;
    else if (e.kind === "project") out.projects[e.key] = e.entry;
    else throw new Error(`entries/${e.key}.json: kind must be "role" or "project"`);
    // Both Copperfern roles carry the employer's note; they must agree.
    if (e.employer_note) {
      const prev = out.employer_notes[e.entry.employer];
      if (prev && prev !== e.employer_note) throw new Error(`entries/${e.key}.json: employer_note differs from another ${e.entry.employer} entry`);
      out.employer_notes[e.entry.employer] = e.employer_note;
    }
    for (const item of e.items || []) {
      if (ids.has(item.id)) throw new Error(`work item ${item.id} appears twice`);
      ids.add(item.id);
      out.facts.push(fact(item, e));
    }
  }
  out.skills_only = shared.skills_only;
  return out;
}

const text = () => JSON.stringify(build(), null, 2) + "\n";
module.exports = { build, text, entries, DIR, OUT };

if (require.main === module) {
  fs.writeFileSync(OUT + ".tmp", text());
  fs.renameSync(OUT + ".tmp", OUT);
  console.log(`facts.json rebuilt from ${entries().list.length} entries`);
}
