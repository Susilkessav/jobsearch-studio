#!/usr/bin/env node
/*
 * ats_parse.js — reads the compiled PDF the way an ATS parser does (plain text in stream order,
 * no layout) and fails when what the parser sees differs from what the resume says.
 * Usage: node ats_parse.js resume.tex   (expects resume.pdf next to it; keyword_gap.js compiles it)
 * Rule ids A-01..A-09 are defined in ../kb/RULES.md. A-09 is a second, independent reader: Mozilla's pdf.js grouping
 * text by line the way OpenResume and line-based ATS parsers do, so a quirk of Poppler can't hide a break.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const texArg = process.argv[2];
if (!texArg) { console.error("Usage: node ats_parse.js resume.tex"); process.exit(2); }
const tex = path.resolve(texArg);
const pdf = tex.replace(/\.tex$/, ".pdf");
const src = fs.readFileSync(tex, "utf8");
const fails = [];
const fail = (m) => fails.push(m);

let text = "";
try { text = process.env.ATS_TEXT ? fs.readFileSync(process.env.ATS_TEXT, "utf8") /* test seam: parsed text from a file */ : execFileSync("pdftotext", [pdf, "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
catch { fail(`[A-01] No readable PDF at ${path.basename(pdf)}; compile first (keyword_gap.js does).`); }

// Visible text of a LaTeX fragment (same unwrapping as resume_lint.js).
const plain = (s) => s.replace(/(?<!\\)%.*$/gm, "").replace(/\\[a-zA-Z]+(?=\\)/g, " ").replace(/\\%/g, "%").replace(/\\&/g, "&").replace(/\\_/g, "_")
  .replace(/\\[a-zA-Z]+\{([^}]*)\}/g, "$1").replace(/\\[a-zA-Z]+/g, " ").replace(/[{}]/g, " ").replace(/\s+/g, " ").trim();
// Compare on letters and digits only: dashes, quotes, and spacing differ legitimately between TeX and PDF.
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

if (text) {
  const words = text.split(/\s+/).filter((w) => /[A-Za-z]/.test(w)).length;
  // Measured against what the page says: a short history is short, an image-only page reads as nothing.
  const wrote = plain(src.slice(src.indexOf("\\begin{document}"))).split(" ").filter((w) => /[A-Za-z]/.test(w)).length;
  if (words < Math.min(150, wrote * 0.6)) fail(`[A-01] Only ${words} words extract from the PDF; a parser would see an empty or image-only resume.`);

  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const top = lines.slice(0, 3).join(" ");
  const name = plain((src.match(/\\Large\\textbf\{([^}]*)\}/) || [])[1] || "");
  if (!name || lines[0] !== name) fail(`[A-02] The first line a parser reads is "${(lines[0] || "").slice(0, 60)}", not the name "${name}".`);
  if (!/[\w.+-]+@[\w-]+\.[\w.]+/.test(top)) fail("[A-02] No email address in the first 3 lines a parser reads.");
  if (!/\+?\d[\d\s().-]{6,}\d/.test(top)) fail("[A-02] No phone number in the first 3 lines a parser reads.");

  const sections = [...src.matchAll(/\\section\{([^}]*)\}/g)].map((m) => m[1].trim());
  const at = sections.map((s) => lines.indexOf(s));
  sections.forEach((s, i) => { if (at[i] === -1) fail(`[A-03] Heading "${s}" is not on a line of its own in the parsed text.`); });
  const found = at.filter((i) => i !== -1);
  if (found.some((v, i) => i && v < found[i - 1])) fail(`[A-03] Headings parse out of order: ${sections.join(", ")}.`);

  const bad = [...new Set(text.match(/[\uFB00-\uFB06\uFFFD]|\(cid:\d+\)/g) || [])];
  if (bad.length) {
    const eg = (text.match(/\S*[\uFB00-\uFB06\uFFFD]\S*/) || [""])[0];
    fail(`[A-04] Parser sees broken characters ${bad.map((c) => JSON.stringify(c)).join(" ")}${eg ? ` (e.g. "${eg}")` : ""}; keyword search for that word fails. Disable ligatures in the template.`);
  }

  const flat = squash(text);
  for (const m of src.matchAll(/^\s*\\item\s*(.*)$/gm)) {
    const b = plain(m[1]);
    if (b && !flat.includes(squash(b))) fail(`[A-05] Bullet does not come out of the PDF intact: "${b.slice(0, 70)}..."`);
  }

  for (const m of src.matchAll(/\\hfill\s*\\textbf\{((?:[A-Z][a-z]{2} )?\d{4}(?:\s*--\s*(?:[A-Z][a-z]{2} )?\d{4})?)\}/g)) {
    if (!flat.includes(squash(m[1]))) fail(`[A-06] Date "${m[1]}" does not parse as text.`);
  }

  // TeX hyphenates long words at a line end; pdftotext keeps "algo-" and "rithms" as separate tokens.
  const split = text.match(/[a-z]{2,}-\n[a-z]{2,}/g);
  if (split) fail(`[A-08] Word(s) hyphenated across lines: ${split.slice(0, 3).map((w) => JSON.stringify(w.replace("\n", ""))).join(", ")}; keep the word on one line (\\mbox{...}).`);

  for (const m of src.matchAll(/\\href\{https?:\/\/((?:www\.)?(?:linkedin\.com\/in|github\.com)\/[^}/]+)\/?\}\{([^}]*)\}/g)) {
    if (!/github\.com|linkedin\.com/.test(m[2])) continue; // project links are labeled "GitHub"; only profile links must show the URL
    if (!text.includes(m[1].replace(/^www\./, ""))) fail(`[A-07] Profile link ${m[1]} is not visible as text; a parser keeps the text, not the link.`);
  }
}

// ---- A-09: a second parser, by line ----
// pdf.js text items grouped into lines by their baseline (within half the font height), left to right. Fields are
// read from the TeX: the name, the contact block, each heading alone on its line, and every entry line built as
// "left \hfill right" (employer and location, title and dates, project and dates), which must come out as one line
// that starts with the left part and ends with the right, under its own heading. Two columns merge those lines.
async function pdfjsLines(file) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise;
  const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const { items } = await (await doc.getPage(p)).getTextContent();
    const its = items.filter((i) => i.str.trim()).map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5], h: i.height }))
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const i of its) {
      const l = lines.find((x) => Math.abs(x.y - i.y) < Math.max(2, i.h * 0.5));
      if (l) l.items.push(i); else lines.push({ y: i.y, items: [i] });
    }
    out.push(...lines.map((l) => l.items.sort((a, b) => a.x - b.x).map((i) => i.s).join(" ").replace(/\s+/g, " ").trim()));
  }
  return out;
}
async function secondParser() {
  let lines;
  try { lines = await pdfjsLines(pdf); } catch (e) { fail(`[A-09] pdf.js could not read the PDF: ${String(e.message || e).slice(0, 120)}`); return; }
  const sq = lines.map(squash);
  const name = plain((src.match(/\\Large\\textbf\{([^}]*)\}/) || [])[1] || "");
  if (sq[0] !== squash(name)) fail(`[A-09] pdf.js reads "${(lines[0] || "").slice(0, 60)}" as the first line, not the name.`);
  const sections = [...src.matchAll(/\\section\{([^}]*)\}/g)].map((m) => m[1].trim());
  const at = sections.map((s) => sq.indexOf(squash(s)));
  sections.forEach((s, i) => { if (at[i] === -1) fail(`[A-09] pdf.js doesn't read the heading "${s}" as a line of its own.`); });
  const contact = lines.slice(0, at.find((i) => i > 0) || 4).join(" ");
  if (!/[\w.+-]+@[\w-]+\.[\w.]+/.test(contact)) fail("[A-09] pdf.js finds no email above the first heading.");
  if (!/\+?\d[\d\s().-]{6,}\d/.test(contact)) fail("[A-09] pdf.js finds no phone number above the first heading.");
  let section = -1, entries = 0;
  for (const raw of src.slice(src.indexOf("\\begin{document}")).split("\n")) {
    const s = /\\section\{([^}]*)\}/.exec(raw);
    if (s) { section = sections.indexOf(s[1].trim()); continue; }
    if (!raw.includes("\\hfill") || section < 0 || /^\s*\\item/.test(raw)) continue;
    const [leftText, rightText] = raw.split("\\hfill").map((x) => plain(x.split("\\href")[0].replace(/\\\\\s*$/, "")));
    const left = squash(leftText), right = squash(rightText || "");
    if (!left || !right) continue;
    entries++;
    const from = at[section], to = at.slice(section + 1).find((i) => i !== -1) ?? sq.length;
    const hit = sq.slice(from + 1, to).some((l) => l.startsWith(left.slice(0, 40)) && l.endsWith(right));
    if (!hit) fail(`[A-09] pdf.js doesn't read "${leftText.slice(0, 50)}" with "${rightText.slice(0, 25)}" on one line under ${sections[section]}; a line-based parser would split or mix this entry.`);
  }
  if (!entries) fail("[A-09] No entry lines (employer, title or project with its dates) were found to check.");
}

(async () => {
  if (fs.existsSync(pdf)) await secondParser();
  console.log(`\nATS parse: ${path.basename(pdf)}`);
  fails.forEach((f) => console.log("  ✗ " + f));
  console.log(fails.length ? "\nFix the ✗ lines.\n" : "  ✓ Two parsers (Poppler and pdf.js) read the name, contact, headings, entries, bullets, and dates intact.\n");
  process.exit(fails.length ? 1 : 0);
})();
