// Your own files (jobs, projects, profile) live in data/kb, never beside the code: git ignores data/, and an update
// can't overwrite them. STUDIO_KB points somewhere else (the tests use the made-up people in tests/fixtures).
// Tests set STUDIO_PROFILE to another made-up profile.json.
// me() is what the resume and the fit check need to know about you, read from profile.json. Anything you left out is
// null, and a null never counts for or against you.
const fs = require("fs");
const path = require("path");

const KB = path.resolve(process.env.STUDIO_KB || path.join(__dirname, "..", "..", "data", "kb"));
const cache = new Map(); // by file, read again only when it changes: the server asks for every job it lists
function readJson(name, fallback) {
  const file = (name === "profile.json" && process.env.STUDIO_PROFILE) || path.join(KB, name), st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st) { if (fallback !== undefined) return fallback; throw new Error(`${name} is missing from ${KB}. Run npm run sample to try the made-up person, or see "Use your own history" in docs/USING-STUDIO.md.`); }
  const stamp = `${st.mtimeMs}:${st.size}`, hit = cache.get(file);
  if (hit?.stamp === stamp) return hit.value;
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  cache.set(file, { stamp, value });
  return value;
}
const facts = () => readJson("facts.json");
const profile = () => readJson("profile.json", {});
// Every part of the profile a reader may look into, so a part you left out reads as "not said" and never as a crash.
const PARTS = { name: {}, contact: {}, location: {}, links: {}, education: { latest: {} }, workAuthorization: { sensitive: true }, experience: {}, preferences: { sensitive: true }, eeo: { sensitive: true }, jobSearch: {}, resume: {} };
const whole = (p = {}) => ({ ...p, ...Object.fromEntries(Object.entries(PARTS).map(([k, v]) => [k, { ...structuredClone(v), ...p[k] }])) });
// Your folder before you have filled it in: valid and empty, so every screen opens. Never written over anything.
function startEmpty(kb = KB) {
  const put = (f, v) => fs.writeFileSync(path.join(kb, f), JSON.stringify(v, null, 2) + "\n", { mode: 0o600 });
  if (fs.existsSync(path.join(kb, "facts.json"))) return false;
  // Entry files you copied in by hand: only facts.json is left to build (npm run kb says what is wrong with one).
  if (fs.existsSync(path.join(kb, "entries"))) { try { put("facts.json", require("./build.js").build(kb)); } catch {} return false; }
  fs.mkdirSync(path.join(kb, "entries"), { recursive: true });
  put("entries/_shared.json", { order: [], education: [], skills_only: { terms: [] } });
  if (!fs.existsSync(path.join(kb, "profile.json"))) put("profile.json", whole());
  put("facts.json", require("./build.js").build(kb));
  return true;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const yesNo = (v) => (/^\s*(yes|true)\b/i.test(String(v ?? "")) ? true : /^\s*(no|false)\b/i.test(String(v ?? "")) ? false : null);
const number = (v) => { const n = parseFloat(String(v ?? "").replace(/[^\d.]*/, "")); return Number.isFinite(n) ? n : null; };
function me(p = profile()) {
  const j = p.jobSearch || {}, edu = p.education?.latest || {};
  const year = number(edu.graduationYear || (String(edu.end || "").match(/\d{4}/) || [])[0]);
  const month = MONTHS.indexOf(String(edu.graduationMonth || edu.end || "").slice(0, 3).toLowerCase());
  return {
    years: number(j.years ?? p.experience?.yearsProfessional), // in the work you're applying for
    graduated: year ? year * 12 + (month < 0 ? 11 : month) : null,
    phd: /ph\.?\s?d|doctor/i.test(`${edu.degreeLevel || ""} ${edu.degree || ""}`),
    needsSponsorship: yesNo(p.workAuthorization?.sponsorshipNowOrFuture),
    usPerson: ["citizen", "permanent resident", "no"].includes(j.usPerson) ? j.usPerson : null,
    clearance: yesNo(j.clearance),
    regulated: j.regulated === true, // your work was in health, finance, energy or another regulated field
    countries: Array.isArray(j.countries) && j.countries.length ? j.countries : ["US"],
    families: Array.isArray(j.families) && j.families.length ? j.families : null, // the kinds of work you want; null: all
  };
}

// ---- your details at the top of the page (resume and cover letter), from profile.json ----
const texEsc = (s) => String(s).replace(/([&%_#$])/g, "\\$1");
const bare = (url) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
function contact(p = profile()) {
  const c = p.contact || {}, l = p.links || {}, us = /^\+?1?\D*(\d{3})\D*(\d{3})\D*(\d{4})$/.exec(c.phone || "");
  return [
    p.location?.display && { text: p.location.display },
    c.phone && { text: us ? `+1 (${us[1]}) ${us[2]}-${us[3]}` : c.phone },
    c.email && { text: c.email, href: `mailto:${c.email}` },
    ...[l.linkedin, l.github, l.website].filter(Boolean).map((u) => ({ text: bare(u), href: u })),
  ].filter(Boolean);
}
function headerTex(p = profile()) {
  const name = p.name?.full || [p.name?.first, p.name?.last].filter(Boolean).join(" ");
  if (!name) throw new Error("Your name is missing from profile.json.");
  return `\\begin{center}\n{\\Large\\textbf{${texEsc(name.toUpperCase())}}}\\\\[1.5pt]\n{\\footnotesize\\spaceskip=0pt ${
    contact(p).map((x) => (x.href ? `\\href{${x.href}}{${texEsc(x.text)}}` : texEsc(x.text))).join(" \\,|\\, ")}}\n\\end{center}`;
}

// Your own LaTeX (template.tex beside your facts, with %%HEADER%% and %%SECTIONS%% where those go), or a built-in one.
function template() {
  const own = path.join(KB, "template.tex"), name = process.env.STUDIO_TEMPLATE || profile().resume?.template || "classic"; // STUDIO_TEMPLATE: the setup page's previews
  const file = fs.existsSync(own) && !process.env.STUDIO_TEMPLATE ? own : path.join(__dirname, "..", "templates", `${name}.tex`);
  if (!fs.existsSync(file)) throw new Error(`No resume template called "${name}". Built in: compact, classic, roomy.`);
  const tex = fs.readFileSync(file, "utf8");
  for (const m of ["%%HEADER%%", "%%SECTIONS%%"]) if (!tex.includes(m)) throw new Error(`${file} needs a line with ${m}.`);
  return tex;
}
// The layout facts the checks and the writer need, read from the TeX itself: line spacing that may be used to fill the
// page, whether a bullet must be one printed line, and that line's type size and width in points (line-width.js).
const layout = (tex) => {
  const m = /\\setstretch\{([\d.]+)\}(?:[^\n]*?knob: ([\d.]+)-([\d.]+))?/.exec(tex) || [], s = Number(m[1]) || 1;
  const size = Number((/\\normalsize\}\{\\@setfontsize\\normalsize\{([\d.]+)\}/.exec(tex) || /\\documentclass\[[^\]]*?\b(1[0-2])pt/.exec(tex) || [])[1]) || 10;
  const side = (name) => Number((new RegExp(`${name}=([\\d.]+)in`).exec(tex) || [])[1] || 0.5) * 72;
  return { stretch: s, min: Number(m[2]) || s, max: Number(m[3]) || s, oneLine: /^% bullets: one line/m.test(tex),
    size, line: 612 - side("left") - side("right") - size, wideSpaces: /^\\spaceskip=1\.5/m.test(tex) }; // a bullet is indented 1em
};

// ---- what a resume may leave out, and how many bullets each entry takes: by what you have ----
const lines = (F, role) => F.facts.filter((f) => f.role === role).reduce((n, f) => n + (f.bullets || []).length, 0);
// Jobs with at least one approved line, newest first, in runs of the same employer (one header line each).
function employers(F) {
  const out = [];
  for (const [key, r] of Object.entries(F.roles)) {
    if (!lines(F, key)) continue;
    if (out.at(-1)?.employer === r.employer) out.at(-1).roles.push(key);
    else out.push({ employer: r.employer, roles: [key], volunteer: !!r.volunteer });
  }
  return out;
}
// The jobs that open the resume: your newest paid employer's, else the newest of any kind.
const leadJobs = (F) => { const e = employers(F); return (e.find((x) => !x.volunteer) || e[0])?.roles || []; };
const projects = (F) => Object.keys(F.projects).filter((k) => F.projects[k].status !== "unavailable" && lines(F, `project:${k}`) >= 2);
// Projects must be on the page until you have five years of work: then the jobs say enough.
const fewestProjects = (F) => (me().years >= 5 && employers(F).length ? 0 : Math.min(2, projects(F).length));
// Few entries leave room for more bullets in each.
const mostBullets = (entries) => (entries <= 2 ? 8 : entries <= 4 ? 6 : 4);

module.exports = { KB, whole, startEmpty, readJson, facts, profile, me, texEsc, contact, headerTex, template, layout, lines, employers, leadJobs, projects, fewestProjects, mostBullets };
