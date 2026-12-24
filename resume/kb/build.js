#!/usr/bin/env node
/**
 * The KB you edit is one file per job or project in data/kb/entries/ (plus entries/_shared.json for education,
 * publications, certifications, SKILLS-only terms and the order). facts.json is rebuilt from them for every reader (the generator, the checks and
 * Studio), so those keep one shape while the entry files grow richer (reports/Experience and projects KB rebuild.md).
 * Run `npm run kb` after editing an entry; kb-entries.test.ts fails while facts.json is stale.
 */
const fs = require("fs");
const path = require("path");

const { KB, lines } = require("./where.js"); // your own folder: data/kb
const DIR = path.join(KB, "entries");
const OUT = path.join(KB, "facts.json");

// Every entry file, in the order _shared.json lists them (newest role first, then projects).
function entries(kb = KB) {
  const dir = path.join(kb, "entries"), read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const shared = read("_shared.json");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "_shared.json").map((f) => f.slice(0, -5));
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

function build(kb = KB) {
  const { shared, list } = entries(kb);
  const out = { _readme: shared._readme, education: shared.education || [], publications: shared.publications || [], certifications: shared.certifications || [],
    never_say: shared.never_say || [], roles: {}, employer_notes: {}, projects: {}, facts: [] };
  const ids = new Set();
  for (const e of list) {
    if (e.kind === "role") out.roles[e.key] = e.entry;
    else if (e.kind === "project") out.projects[e.key] = e.entry;
    else throw new Error(`entries/${e.key}.json: kind must be "role" or "project"`);
    // Two jobs at one employer both carry the employer's note; they must agree.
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
  out.skills_only = { terms: [], ...shared.skills_only };
  return out;
}

const text = (kb = KB) => JSON.stringify(build(kb), null, 2) + "\n";
module.exports = { build, text, entries, DIR, OUT };

if (require.main === module) {
  fs.writeFileSync(OUT + ".tmp", text());
  fs.renameSync(OUT + ".tmp", OUT);
  const F = build(), quiet = Object.keys(F.roles).filter((k) => !lines(F, k));
  console.log(`facts.json rebuilt from ${entries().list.length} entries`);
  // The resume never uses a line that names a skill its own work item doesn't list (T-05), so say it here.
  const { skillsIn, withImplied } = require("./skill_dict.js");
  for (const f of F.facts) for (const b of f.bullets || []) {
    const ok = withImplied((b.tag || f.id).split(",").flatMap((id) => F.facts.find((x) => x.id === id)?.skills || [])), extra = [...skillsIn(b.text || b)].filter((t) => !ok.has(t));
    if (extra.length) console.log(`${f.id}: a line names ${extra.join(", ")}, which isn't in its "skills", so it won't be used. Add it there if it's true.`);
  }
  if (quiet.length) console.log(`No approved_lines yet, so not on a resume: ${quiet.join(", ")}`);
}
