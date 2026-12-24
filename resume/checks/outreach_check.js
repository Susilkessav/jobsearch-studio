#!/usr/bin/env node
/*
 * outreach_check.js — checks the two outreach messages written at /resume2 Step 5.
 * Usage: node v2/outreach_check.js out/<company>_outreach.md
 * The file holds two sections: "## Hiring manager email" and "## Referral note".
 * Rules from RULES.md -> Outreach and the interviewing.io cold-email research.
 */
const fs = require("fs");

const file = process.argv[2];
if (!file) { console.error("Usage: node outreach_check.js out/<company>_outreach.md"); process.exit(2); }
const md = fs.readFileSync(file, "utf8");
const section = (h) => ((md.split(new RegExp(`^##\\s*${h}.*$`, "im"))[1] || "").split(/^##\s/m)[0] || "").trim();
const email = section("Hiring manager email");
const note = section("Referral note");

const fails = [];
const warns = [];
// Phrases that make a message read templated or AI-written. A real person writes short,
// plain sentences with contractions and one specific detail.
const BANNED = /\b(i hope (this|you('| a)re|you are)\b[^.]*|hope you('| a)re doing well|i am reaching out|i('| a)m reaching out|reach out|i am writing to|i came across|touch base|circle back|thrilled|excited to|eager|keen to|delighted|passionate|passion for|leverag\w*|synerg\w*|spearhead\w*|align(s|ed)? with|resonates? with|impactful|innovative|dynamic|cutting[- ]edge|journey|esteemed|valuable (insights|opportunity)|at your earliest convenience|please find|look(ing)? forward to hearing|i('| wou)ld love to connect|rockstar|ninja|go-getter|results-driven|detail-oriented|team player|fast-paced|thank you for your time and consideration)\b/i;

if (!email) fails.push('[O-01] Missing "## Hiring manager email" section.');
if (!note) fails.push('[O-01] Missing "## Referral note" section.');
const words = email.split(/\s+/).filter(Boolean).length;
if (email && words > 120) fails.push(`[O-02] Hiring manager email is ${words} words (max 120).`);
if (note && note.length > 300) fails.push(`[O-03] Referral note is ${note.length} characters (max 300; LinkedIn cuts it off).`);
for (const [name, text] of [["email", email], ["note", note]]) {
  const m = text.match(BANNED);
  if (m) fails.push(`[O-04] ${name} uses "${m[0]}" (reads templated or AI-written; say it plainly).`);
  if (/\{\{[^}]+\}\}/.test(text)) warns.push(`[O-05] ${name} still has placeholders: ${[...new Set(text.match(/\{\{[^}]+\}\}/g))].join(", ")}`);
}
for (const [name, text] of [["email", email], ["note", note]]) {
  if (!text) continue;
  if (/[—–]/.test(text)) fails.push(`[O-06] ${name} uses an em/en dash; people type commas or periods (dashes read machine-written).`);
  if ((text.match(/!/g) || []).length > 1) fails.push(`[O-07] ${name} has more than one "!".`);
  if (!/\b\w+'(m|re|s|ve|d|ll|t)\b/i.test(text)) warns.push(`[O-08] ${name} has no contractions (I'm, I've, you're); it will read stiff.`);
  const sentences = text.split(/[.?!]+\s/).filter((x) => x.trim());
  const avg = text.split(/\s+/).length / Math.max(1, sentences.length);
  if (avg > 22) fails.push(`[O-09] ${name} sentences average ${avg.toFixed(0)} words; keep them short (under ~22).`);
}
if (email && !/\b(call|chat|conversation|talk|minutes)\b/i.test(email)) fails.push("[O-10] Email never asks for a conversation (ask for a 20-30 minute call, not a job).");
if (email && /attach(ed|ment)/i.test(email)) fails.push("[O-11] Email mentions an attachment; link your GitHub/LinkedIn instead.");

console.log(`\nOutreach check: ${file}  (email ${words} words, note ${note.length} chars)`);
warns.forEach((w) => console.log("  ! " + w));
fails.forEach((f) => console.log("  ✗ " + f));
console.log(fails.length ? "\nFix the ✗ lines.\n" : "\n✓ Outreach passes.\n");
process.exit(fails.length ? 1 : 0);
