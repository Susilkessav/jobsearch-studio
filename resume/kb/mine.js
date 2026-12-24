#!/usr/bin/env node
/**
 * KB rebuild phase 2: the repo miner (no model). For each project with code, it reads the repository the way an
 * interviewer would check a claim: commits and dates, languages, tests, CI steps, dependencies, and which tools the
 * README names that the code never uses (README-only, like Amazon's Langfuse before you confirmed it). The result goes
 * to mined/<key>.json and feeds the question sheets (interview.js). It never edits an entry.
 *
 * Usage: node resume/kb/mine.js [key ...]   (no keys: every project that has code)
 * Code comes from the entry's `code` (a GitHub "owner/name" or a path from the repo root) or its public `repo` link.
 * Clones live in data/kb-mine/ with your other data, out of git. Symlinks and data folders are never read.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { skillsIn } = require("./skill_dict.js");
const { entries } = require("./build.js");

const ROOT = path.join(__dirname, "..", "..");
const OUT = path.join(require("./where.js").KB, "mined");
const CACHE = path.join(ROOT, "data", "kb-mine");
// Folders that hold data, builds or vendored code, not the project's own work.
const SKIP_DIR = /^(\.git|node_modules|dist|build|\.venv|venv|__pycache__|\.next|DerivedData|Pods|data|vendor|\.pytest_cache|\.mypy_cache)$/;
const CODE = /\.(py|js|mjs|cjs|ts|tsx|jsx|swift|go|java|kt|rs|sql|sh|ya?ml|toml|tf|dart|c|cc|cpp|h|cs|rb|php|scala|r)$/i;
// Where a repo keeps facts about you or reference data rather than code (Studio's own KB, fixtures, docs).
const NOT_CODE = /(^|\/)(resume\/kb|fixtures|docs|reports|examples)\//;
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function source(e) {
  if (e.entry.code) return e.entry.code;
  const m = /github\.com\/([^/]+\/[^/]+?)\/?$/.exec(e.entry.repo || "");
  return m ? m[1] : null;
}

// A local path is read in place; a GitHub repo is cloned once (with your gh login) and pulled on later runs.
function checkout(src) {
  if (src.startsWith(".") || src.startsWith("/")) return path.resolve(ROOT, src);
  const dir = path.join(CACHE, src.replace("/", "__"));
  if (fs.existsSync(path.join(dir, ".git"))) { try { sh("git", ["pull", "--ff-only", "-q"], dir); } catch { /* offline: use what we have */ } }
  else { fs.mkdirSync(CACHE, { recursive: true }); sh("gh", ["repo", "clone", src, dir, "--", "-q"]); }
  return dir;
}

function walk(dir, rel = "", out = []) {
  for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (d.isSymbolicLink()) continue;
    const p = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) { if (!SKIP_DIR.test(d.name)) walk(dir, p, out); }
    else if (d.isFile()) out.push(p);
  }
  return out;
}
const text = (dir, f) => { try { const st = fs.statSync(path.join(dir, f)); return st.size < 400000 ? fs.readFileSync(path.join(dir, f), "utf8") : ""; } catch { return ""; } };

const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|[._]test\.|\.spec\.|(^|\/)test_[^/]+\.py$|Tests?\.swift$/i;
const TEST_CASE = /^\s*(async\s+)?def test_\w+|^\s*func test\w+|\b(test|it)\(\s*['"`]/gm;

function mine(dir) {
  const files = walk(dir);
  const git = (...a) => { try { return sh("git", a, dir); } catch { return ""; } };
  const dates = git("log", "--format=%ad", "--date=short").split("\n").filter(Boolean);
  const byExt = {};
  for (const f of files) { const x = (path.extname(f) || path.basename(f)).toLowerCase(); byExt[x] = (byExt[x] || 0) + 1; }
  const code = files.filter((f) => CODE.test(f) && !NOT_CODE.test(f));
  const tests = code.filter((f) => TEST_FILE.test(f));
  const deps = [];
  for (const f of files.filter((f) => /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|package\.json|Package\.swift|go\.mod)$/.test(f) && !/node_modules/.test(f))) {
    const t = text(dir, f);
    if (f.endsWith("package.json")) { try { const j = JSON.parse(t); deps.push(...Object.keys({ ...j.dependencies, ...j.devDependencies })); } catch { /* not JSON */ } }
    else deps.push(...t.split("\n").map((l) => l.trim().split(/[<>=~!\s;[]/)[0].replace(/^["']|["',]$/g, "")).filter((l) => /^[A-Za-z][\w.-]+$/.test(l)));
  }
  const ci = files.filter((f) => /^\.github\/workflows\/.+\.ya?ml$/.test(f)).map((f) => {
    const t = text(dir, f);
    return { file: f, name: (/^name:\s*(.+)$/m.exec(t) || [])[1] || path.basename(f), runs: [...t.matchAll(/^\s*(?:-\s*)?run:\s*(.+)$/gm)].map((m) => m[1].trim()).slice(0, 10) };
  });
  const readmeFile = files.find((f) => /^readme(\.md)?$/i.test(f));
  const readme = readmeFile ? text(dir, readmeFile) : "";
  const codeText = code.map((f) => text(dir, f)).join("\n") + "\n" + deps.join(" ");
  const inCode = skillsIn(codeText), inReadme = skillsIn(readme);
  return {
    commits: dates.length, first: dates.at(-1) || null, last: dates[0] || null,
    co_authored_by_ai: git("log", "--format=%B").split("\n").filter((l) => /^Co-Authored-By: (Claude|Codex|GitHub Copilot)/i.test(l)).length,
    files: files.length, code_files: code.length,
    languages: Object.entries(byExt).filter(([x]) => CODE.test("a" + x)).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([x, n]) => `${x} ${n}`),
    test_files: tests.length, test_cases: tests.reduce((n, f) => n + (text(dir, f).match(TEST_CASE) || []).length, 0),
    ci, deps: [...new Set(deps)].sort(),
    readme_chars: readme.length,
    terms_in_code: [...inCode].sort(),
    // What the README claims that no code file shows: ask before any bullet says it.
    readme_only: [...inReadme].filter((t) => !inCode.has(t)).sort(),
    // README lines with a number in them: each is a claim to confirm, not a fact yet.
    // Prose only: commands, links, flags and version strings aren't claims.
    readme_numbers: readme.split("\n").map((l) => l.replace(/[*_#>|]/g, "").replace(/^\s*[-\d.]+\s+(?=[A-Za-z])/, "").trim())
      .filter((l) => l.length > 25 && l.length < 240 && /\d[\d,.]*\s?(%|\+|x\b|k\b|ms\b|s\b|[a-z]{3,})/i.test(l)
        && !/https?:|\]\(|`|--|\\$|=|\b(uv|npm|pip|python3?|docker|git|cd|make|brew|curl)\s/i.test(l) && !/\bv?\d+\.\d+\.\d+/.test(l))
      .slice(0, 25),
  };
}

module.exports = { mine, walk, source };

if (require.main === module) {
  const want = process.argv.slice(2);
  fs.mkdirSync(OUT, { recursive: true });
  for (const e of entries().list) {
    if (e.kind !== "project" || (want.length && !want.includes(e.key)) || e.entry.status === "unavailable") continue;
    const src = source(e);
    if (!src) { console.log(`${e.key}: no code to read (owner-stated only)`); continue; }
    try {
      const m = { key: e.key, source: src, mined_on: new Date().toISOString().slice(0, 10), ...mine(checkout(src)) };
      fs.writeFileSync(path.join(OUT, `${e.key}.json`), JSON.stringify(m, null, 2) + "\n");
      console.log(`${e.key}: ${m.commits} commits, ${m.code_files} code files, ${m.test_cases} test cases, README-only: ${m.readme_only.join(", ") || "none"}`);
    } catch (err) { console.log(`${e.key}: could not read ${src} (${err.message.split("\n")[0]})`); }
  }
}
