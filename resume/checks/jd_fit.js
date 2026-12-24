#!/usr/bin/env node
/*
 * jd_fit.js — pre-application triage. Run BEFORE writing any resume.
 *
 * Answers two questions:
 *   1. Is this req winnable at all, and at what effort?  -> verdict
 *   2. Where does it sit in this week's queue?           -> tier + priority
 *
 * Verdict: SKIP | APPLY-WITH-REFERRAL | APPLY
 * Tier:    1 cap-exempt | 2 regulated | 3 enterprise | 4 big tech | DEPRIORITIZE
 *
 * Usage: node resume/checks/jd_fit.js <company>_jd.txt
 *
 * What could stop an application, in order:
 *   1. a rule about who may be hired: sponsorship, citizenship, clearance (only when it applies to you)
 *   2. experience: the years and level asked for, against yours
 *   3. volume: how many others apply
 *   4. domain match: work like yours
 *
 * Everything about you comes from profile.json (kb/where.js me()): workAuthorization.sponsorshipNowOrFuture, and
 * jobSearch.usPerson, clearance, years, regulated. An answer you left out never skips a job: the posting's rule is
 * noted for you to read.
 */

const fs = require("fs");
const path = require("path");
const { SKILL_DICT, KNOWN_GAPS } = require("../kb/skill_dict.js");
const T = require("../kb/employer_tiers.js");
const you = require("../kb/where.js"), me = you.me();
const sponsor = me.needsSponsorship === true;
// Someone who needs sponsorship is not a "US person" (citizen, permanent resident) unless their profile says so.
const usPerson = me.usPerson ?? (sponsor ? "no" : null);

const jdPath = process.argv[2];
if (!jdPath) {
  console.error("Usage: node resume/checks/jd_fit.js <company>_jd.txt");
  process.exit(2);
}
// Work at a Startup's "US citizenship/visa not required" marks a non-US job, not a citizenship
// rule; drop that line so "us citizen" and "visa" don't fire.
// Its "US citizen/visa only" value is a real blocker and stays.
const jd = fs.readFileSync(path.resolve(jdPath), "utf8").replace(/^.*us citizenship\/visa not required.*$/gim, "");
const low = ` ${jd.toLowerCase().replace(/\s+/g, " ")} `;

const blockers = [];
const warnings = [];   // referral-triggering: these downgrade the verdict
const notes = [];      // informational: these inform effort, not the verdict

const any = (hay, list) => list.some((t) => hay.includes(t));

/*
 * Employer and role rosters must match on WORD BOUNDARIES, not substrings.
 * Naive `includes` fires "meta" inside "metadata" and "uber" inside "number" —
 * both observed on real JDs in this folder before this was tightened. Phrases
 * still match as phrases; only the edges are anchored.
 */
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function hasName(hay, name) {
  return new RegExp(`(^|[^a-z0-9])${esc(name).replace(/ /g, "\\s+")}([^a-z0-9]|$)`).test(hay);
}
const firstMatch = (hay, list) => list.find((t) => hasName(hay, t));

// ---- HARD BLOCKERS: decided before a human reads the resume ----
const CITIZEN = [
  "u.s. citizen", "us citizen", "united states citizen", "citizenship is required",
  "must be a citizen",
];
const RESIDENT = ["green card holder", "permanent resident only"];
const CLEARANCE = [
  "security clearance", "secret clearance", "top secret", "ts/sci", "public trust",
  "dod clearance", "department of war", "polygraph",
];
const NO_SPONSOR = [
  "not provide sponsorship", "no sponsorship", "without sponsorship",
  "unable to sponsor", "not sponsor", "does not sponsor", "will not sponsor",
  "sponsorship is not available", "not eligible for sponsorship",
  "no visa sponsorship", "without visa sponsorship",
  // added for a real posting: employers phrase the refusal
  // as "pursue"/"offer"/"support" far more often than the bare "will not sponsor".
  "not pursue sponsorship", "not pursue visa sponsorship",
  "not offer sponsorship", "not offer visa sponsorship",
  "not provide visa sponsorship", "not able to sponsor", "cannot sponsor",
  "not support visa", "not sponsor visas", "sponsorship will not be provided",
  "not seeking candidates who require", "must be authorized to work",
  // added for a real posting: "GM does not provide immigration-related
  // sponsorship ... Do not apply ... if you will need GM immigration sponsorship now or in the
  // future ... (e.g., H1-B, OPT, STEM OPT, CPT ...)". None of the phrases above matched it, so
  // the tool returned APPLY on a req that excludes OPT/STEM OPT outright.
  "not provide immigration", "do not apply for this role if you will need",
  // added for a real posting: "sponsorship (H-1B, TN, J, etc.) is offered
  // exclusively for Principal-level roles ... Roles below the Principal level require candidates
  // to possess unrestricted U.S. work authorization". OPT/STEM OPT is not unrestricted.
  "unrestricted u.s. work authorization", "unrestricted us work authorization",
];
const EXPORT_CTRL = ["itar", "ear-controlled", "export control", "export-controlled"];

// stops(rule, no, yes): the posting has this rule. no = you don't meet it, yes = you do, neither = your profile doesn't say.
const stops = (rule, no, yes) => {
  if (no) blockers.push(rule);
  else if (!yes) notes.push(`${rule}: your profile doesn't say if you meet it, so check before applying`);
};
const residentToo = any(low, RESIDENT) || /citizens? (?:or|and|\/) (?:lawful )?(?:permanent residents?|green card)/.test(low);
if (any(low, CITIZEN) || residentToo) stops("US citizenship / permanent residency required",
  usPerson === "no" || (usPerson === "permanent resident" && !residentToo), usPerson !== null);
if (any(low, CLEARANCE)) {
  // "Able to obtain" is open to any citizen; an active one is something you hold or don't.
  const obtain = /(?:able|ability|eligib\w+|willing\w*) to (?:obtain|get|receive)|obtain and maintain/.test(low);
  stops("Security clearance required", usPerson === "no" || usPerson === "permanent resident" || (me.clearance === false && !obtain), me.clearance === true || (obtain && usPerson === "citizen"));
}
if (any(low, NO_SPONSOR)) stops("Employer states it does NOT sponsor visas", sponsor, me.needsSponsorship === false);
if (firstMatch(low, EXPORT_CTRL)) stops("ITAR / export-control role (US persons only)", usPerson === "no", usPerson !== null);

// Contract/C2C placements can't sponsor you; without that need they are your choice.
const c2c = firstMatch(low, ["corp to corp", "corp-to-corp", "c2c", "w2 only", "1099 contract"]);
if (c2c && sponsor) blockers.push(`Contract/C2C placement ("${c2c}") — not a sponsorable direct-hire lane`);
else if (c2c) notes.push(`Contract placement ("${c2c}"), not a direct hire: check the length and the benefits`);

// added for a real posting: "reserved for registered 2026 AfroTech attendees ... You must
// be attending AfroTech 2026 to apply". Conference-only reqs reject everyone else; returned APPLY.
const eventOnly = low.match(
  /(?:reserved for|exclusive(?:ly)? (?:to|for)|only (?:open )?to|open only to)[^.]{0,60}\battendees?\b|must be attending [^.]{0,40}\bto apply/
);
if (eventOnly) blockers.push(`Event-only posting ("${eventOnly[0].trim()}") — apply via the company's general posting unless you're a registered attendee`);

// added for a real posting: postdocs and PhD-only reqs screen out anyone
// without one before a human reads it. "MS or PhD" and "PhD preferred" stay open.
const titleLine = jd.split("\n")[0] || "";
if (me.phd) { /* you have one */ }
else if (/post-?doc/i.test(titleLine)) blockers.push(`Postdoctoral role ("${titleLine.trim()}") — needs a PhD`);
else {
  const phd = low.match(/(?:requires?|required|must (?:have|hold)|need)[^.;]{0,25}\b(?:ph\.? ?d|doctoral degree|doctorate)\b|\b(?:ph\.? ?d|doctoral degree|doctorate)\b[^.;]{0,40}\b(?:is |are )?required\b/);
  if (phd && !/\b(?:master'?s?|ms|m\.s\.|bachelor'?s?|bs)\b[^.;]{0,10}\bor\b|\bor\b[^.;]{0,10}\b(?:master|ms\b|equivalent)/.test(low.slice(Math.max(0, phd.index - 20), phd.index + phd[0].length)))
    blockers.push(`PhD required ("${phd[0].trim()}")`);
}

// Use the same candidate requirements as discovery, including degree alternatives.
const {earlyCareer} = require("./early_career.js");
const career = earlyCareer(titleLine, jd.split("\n").slice(1).join("\n"));
const maxYoe = career.requiredYears || 0;
if (career.status === 'out') blockers.push(`Outside your experience range: ${career.evidence}`);
else if (career.status === 'stretch') warnings.push(`Stretch role: ${career.evidence}`);
if (!maxYoe) notes.push("No years of experience stated: a person decides, not an automatic screen");
else if (career.status === "target" && me.years !== null) notes.push(`Asks for ${maxYoe} year(s), within yours (${me.years})`);

// ---- Sponsorship-friendliness signals ----
// "University Graduate"/"university recruiting" describes the CANDIDATE, not a
// cap-exempt EMPLOYER — strip those phrases before testing (added 2026-07 after
// an Amazon SDE-I misfire).
const lowEmp = low
  .replace(/(university|college) (graduate|grad|recruiting|hire|hiring|program|students?|degree|talent|coursework|level|new grad)/g, " ")
  .replace(/(from|at|attend\w*|graduat\w*) (a|an|your) (university|college)/g, " ")
  .replace(/(recent|new) (college |university )?grad\w*/g, " ")
  // strip vendor/product mentions so tooling doesn't read as the employer
  .replace(/google cloud|gcp|amazon web services|aws|microsoft azure|azure|amazon s3|oracle (database|db|sql|19c|11g)/g, " ")
  // vendor PRODUCTS that share a name with an employer — "Palantir Foundry" and
  // "Databricks" are tools a candidate uses, not the company hiring.
  .replace(/palantir foundry|databricks|snowflake|apache spark/g, " ")
  // social links in the footer ("Follow us on LinkedIn and X") aren't the employer
  .replace(/(follow|find|connect with) us on [^.]{0,40}/g, " ")
  // team pedigree ("founding engineers who previously built at Uber, Datadog")
  .replace(/\b(previously|formerly|alumni of|ex-)[^.]{0,80}/g, " ");

/*
 * The JD body often never names the employer (observed across this folder). The
 * workflow always saves the JD as `<company>_jd.txt`, so the filename is a
 * reliable second haystack for employer matching — and the only one for postings
 * pasted without a header.
 */
const fileSlug = ` ${path.basename(jdPath).toLowerCase().replace(/\.[^.]+$/, "").replace(/_?jd$/i, "").replace(/[_-]+/g, " ")} `;

/*
 * Identifying the EMPLOYER from a JD is the hard part, and getting it wrong
 * mis-tiers the whole application. A bare name in the body is usually a tool, a
 * customer, or job-board chrome. Measured across the 95 JDs in this folder,
 * naive body matching read "Microsoft Excel" as Microsoft, "OpenAI API" as
 * OpenAI, and Mayo Clinic (an Epic customer) as the hiring employer.
 *
 * So a roster match counts only when one of these holds:
 *   filename — the workflow saves every JD as `<company>_jd.txt`, so the slug is
 *              the employer by construction. Authoritative.
 *   header   — the name appears in the JD's first ~200 chars. These files open
 *              with a title line ("Associate Engineer — Bristol Myers Squibb"),
 *              and nothing but the employer sits there.
 *   body     — the name sits inside an employer-context window (about / join /
 *              our team / EEO boilerplate) OR recurs 3+ times. A tool mention
 *              does neither.
 */
const EMPLOYER_CONTEXT = [
  "about", "join", "our team", "our company", "our mission", "we are", "we're",
  "is a leading", "is an equal", "equal opportunity", "careers at", "employer",
  "founded", "headquarter", "welcome to", "company overview", "who we are",
  "life at", "why join", "our people", "our employees", "the company",
];
function bodyConfirms(hay, name) {
  const re = new RegExp(`(^|[^a-z0-9])${esc(name).replace(/ /g, "\\s+")}([^a-z0-9]|$)`, "g");
  let hits = 0, m;
  while ((m = re.exec(hay)) !== null) {
    hits += 1;
    const w = hay.slice(Math.max(0, m.index - 90), m.index + name.length + 90);
    if (EMPLOYER_CONTEXT.some((c) => w.includes(c))) return true;
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  return hits >= 3;
}
const header = lowEmp.slice(0, 200);
function employerMatch(list) {
  const byFile = list.find((n) => hasName(fileSlug, n));
  if (byFile) return { name: byFile, via: "filename" };
  const byHeader = list.find((n) => hasName(header, n));
  if (byHeader) return { name: byHeader, via: "JD header" };
  const byBody = list.find((n) => hasName(lowEmp, n) && bodyConfirms(lowEmp, n));
  if (byBody) return { name: byBody, via: "JD body" };
  return null;
}
const nameOf = (hit) => (hit ? hit.name : undefined);
const viaOf = (hit) => (hit && hit.via === "JD body" ? " [inferred from JD body — confirm the employer]" : "");

// Body shops and staffing placements. High H-1B filing volume is NOT good odds:
// Some work permits require the employer to supervise training at its own worksite, which
// third-party client placement breaks, and these firms file overwhelmingly at
// Level I — one lottery entry instead of four.
const mBodyShop = employerMatch(T.BODY_SHOPS);
const bodyShop = nameOf(mBodyShop);
if (bodyShop && !sponsor) notes.push(`IT services / staffing firm (${bodyShop}): the work is usually at a client's site${viaOf(mBodyShop)}`);
else if (bodyShop) {
  blockers.push(
    `IT services / staffing firm (${bodyShop}) — some work permits bar third-party client placement, and these file at Level I (worst lottery odds)${viaOf(mBodyShop)}`
  );
}

const m1Named = employerMatch(T.T1_NAMED);
const m1Signal = employerMatch(T.T1_SIGNALS);
const t1Named = nameOf(m1Named);
const t1Signal = nameOf(m1Signal);
const t1Title = firstMatch(low, T.T1_TITLE_VOCAB);

// A bare mention of "sponsor" is NOT a positive signal — most mentions are refusals.
// Require an explicitly affirmative phrase.
const sponsorFriendly = any(low, [
  "visa sponsorship available", "will sponsor", "we sponsor", "do sponsor",
  "sponsorship available", "open to sponsorship", "h-1b transfer", "will provide sponsorship",
]) && !any(low, NO_SPONSOR);

// ---- Keyword coverage against the truthful pools ----
function hasTerm(hay, alias) {
  if (alias.includes(" ")) return hay.includes(alias);
  if (alias.endsWith("*")) return new RegExp(`(^|[^a-z0-9+#/.])${esc(alias.slice(0, -1))}`).test(hay);
  return new RegExp(`(^|[^a-z0-9+#/.])${esc(alias)}([^a-z0-9+#/.]|$)`).test(hay);
}
const jdTerms = [];
for (const [canon, aliases] of Object.entries(SKILL_DICT)) {
  if (aliases.some((a) => hasTerm(low, a))) jdTerms.push(canon);
}
const gaps = jdTerms.filter((t) => KNOWN_GAPS.has(t));
const coverable = jdTerms.filter((t) => !KNOWN_GAPS.has(t));
const coveragePct = jdTerms.length ? Math.round((coverable.length / jdTerms.length) * 100) : 100;
if (coveragePct < 60) blockers.push(`Only ${coveragePct}% of JD skills are in the truthful pools (${gaps.length} real gaps)`);
else if (coveragePct < 75) warnings.push(`${coveragePct}% pool coverage — ${gaps.length} honest gap(s): ${gaps.join(", ")}`);

// ---- F-02: are the posting's top 3 asks proven by a fact? ----
// 3 of 3: apply. 2 or 1 of 3: a referral first. 0 of 3: skip. One proven ask isn't a skip on its own: new-grad
// postings list "C++, Java or Python" as alternatives, and all three rank as asks (110 of 523 stored postings).
const { roleFor, topAsks } = require("./jd_terms.js");
const role = roleFor(jd.split(/\r?\n/).slice(0, 4).join(" "), jd);
const asks = topAsks(jd, you.facts());
const askMissing = asks.filter((a) => !a.fact).map((a) => a.term);
const askProven = `${asks.length - askMissing.length}/${asks.length}`;
if (asks.length === 3 && askMissing.length === 3) blockers.push(`None of the posting's top 3 asks is proven by a fact: ${askMissing.join(", ")} (F-02)`);
else if (askMissing.length) warnings.push(`${askProven} top asks proven by a fact; not proven: ${askMissing.join(", ")} (F-02: reach out first)`);

// ---- Tier classification ----
const m2Named = employerMatch(T.T2_NAMED);
const t2Named = nameOf(m2Named);
const t2Signal = firstMatch(low, T.T2_SIGNALS);
const regulated = me.regulated && Boolean(t2Named || t2Signal);
const m3Named = employerMatch(T.T3_NAMED);
const t3Named = nameOf(m3Named);
const m4Named = employerMatch(T.T4_NAMED);
const t4Named = nameOf(m4Named);
// Cap-exempt employers (universities, research hospitals) matter only when you need a visa filed.
// A generic word ("university") never outranks a named employer: Pinterest's
// "Department: University Engineering" read as cap-exempt.
const capExempt = sponsor && Boolean(t1Named || (t1Signal && !t2Named && !t3Named && !t4Named));
const mSemi = employerMatch(T.SEMICONDUCTOR);
const semi = nameOf(mSemi);
const hardwareRole = firstMatch(low, T.HARDWARE_ROLE_TELLS);
const detectionRole = firstMatch(low, T.DETECTION_ROLE_TELLS);
const contractTell = firstMatch(low, T.CONTRACT_SHOP_TELLS);

let tier, tierWhy;
if (sponsor && (bodyShop || c2c)) {
  tier = "DEPRIORITIZE";
  tierWhy = "IT services / contract placement — sponsors at volume but at Level I, and some work permits bar client-site placement";
} else if (semi && hardwareRole) {
  tier = "DEPRIORITIZE";
  tierWhy = `Semiconductor ${hardwareRole} role at ${semi} — hardware/process/test lane, not a software or data role`;
} else if (capExempt) {
  tier = "1";
  tierWhy = t1Named
    ? `Cap-exempt employer on the roster (${t1Named})${viaOf(m1Named)}`
    : `Cap-exempt signal in JD ("${t1Signal}")${viaOf(m1Signal)}`;
} else if (sponsor && t1Title && !t4Named) {
  tier = "1";
  tierWhy = `Tier 1 title vocabulary ("${t1Title}") — these reqs are usually cap-exempt research even when the employer name is not on the roster; confirm the employer type`;
} else if (regulated) {
  tier = "2";
  tierWhy = t2Named
    ? `Regulated-industry employer (${t2Named}) — work like yours${viaOf(m2Named)}`
    : `Regulated-domain JD ("${t2Signal}") — work like yours`;
} else if (t4Named) {
  tier = "4";
  tierWhy = `Big tech / high-saturation employer (${t4Named})${viaOf(m4Named)}`;
} else if (t3Named) {
  tier = "3";
  tierWhy = `Mid-size / enterprise data team (${t3Named})${viaOf(m3Named)}`;
} else {
  tier = "3";
  tierWhy = "No tier signal matched — defaulting to mid-size/enterprise; confirm the employer type manually";
}

if (contractTell && tier !== "DEPRIORITIZE") {
  warnings.push(`Staffing-agency phrasing ("${contractTell}") — confirm this is a direct-hire req before spending a tailored resume`);
}
if (sponsor && detectionRole && !regulated) {
  notes.push(`Detection/SIEM role (${detectionRole}) — entry-level pay in this track sits at a Level I wage (worst lottery odds)`);
}
if (semi && !hardwareRole) {
  notes.push(`Semiconductor employer (${semi}) with a non-hardware title — verify it is genuinely a software or data role`);
}
if (tier === "2" && usPerson !== "citizen" && any(low, T.T2_US_PERSON_TELLS)) {
  warnings.push("Regulated employer but the JD carries US-person / federal-program language — verify eligibility before applying, not in round two");
}

// ---- Wage level: the number that actually predicts lottery odds ----
/*
 * Under the weighted selection rule effective 2026-02-27 a registration gets one
 * entry per wage level: Level IV = 4 entries (~61% selection), Level I = 1 entry
 * (~15%), against a historical average near 29.6%. So the wage level an employer
 * files at for this title in this metro matters MORE than which employer it is —
 * one Level III employer is worth roughly three Level I employers.
 *
 * The posted salary is a PROXY, not the filed wage level. Only read when you need sponsorship. Bands below are rough
 * OES quartiles for the data engineering SOC family in a major metro. The
 * authoritative answer is the employer's own past LCAs — always verify.
 */
function parseSalary(text) {
  const hits = [];
  for (const m of text.matchAll(/\$\s?(\d{2,3})(?:,(\d{3}))?\s?(k\b|,000|000\b)?/gi)) {
    let n = Number(m[1]);
    if (m[2]) n = Number(`${m[1]}${m[2]}`);
    else if (m[3]) n = n * 1000;
    else if (n < 1000) continue; // bare "$95" with no k/000 — not a salary
    // "$200K in pipeline" / "invest up to $50K" are company anecdotes, not pay
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 25);
    const before = text.slice(Math.max(0, m.index - 25), m.index);
    if (/^\s*(?:in|of)?\s*(?:pipeline|revenue|arr|funding|sales|seed|series|valuation)/.test(after)) continue;
    if (/(raised|invest\w*|funding|valued at)[^$]*$/.test(before)) continue;
    if (n >= 40000 && n <= 400000) hits.push(n);
  }
  // no dollar sign, e.g. "Annual Salary USD 92,700 - 187,800"
  for (const m of text.matchAll(/\busd\s?(\d{2,3}),(\d{3})(?:\s?[-–]\s?(?:usd\s?)?(\d{2,3}),(\d{3}))?/gi)) {
    hits.push(Number(`${m[1]}${m[2]}`));
    if (m[3]) hits.push(Number(`${m[3]}${m[4]}`));
  }
  // hourly, e.g. "$55/hr" or "$55 per hour"
  for (const m of text.matchAll(/\$\s?(\d{2,3})(?:\.\d+)?\s*(?:\/|\s?per\s?)\s?(?:hr|hour)/gi)) {
    hits.push(Number(m[1]) * 2080);
  }
  return hits;
}
const salaries = parseSalary(low);
const salaryMax = salaries.length ? Math.max(...salaries) : null;
let wageLevel = null, wageNote;
if (salaryMax && sponsor) {
  if (salaryMax < 95000) { wageLevel = "I (est.)"; wageNote = "~1 lottery entry, ~15% selection — the worst place to be"; }
  else if (salaryMax < 115000) { wageLevel = "II (est.)"; wageNote = "~2 lottery entries"; }
  else if (salaryMax < 140000) { wageLevel = "III (est.)"; wageNote = "~3 lottery entries — a good bet"; }
  else { wageLevel = "IV (est.)"; wageNote = "~4 lottery entries, ~61% selection — the best bet"; }
  if (wageLevel.startsWith("I ")) {
    warnings.push(`Posted pay tops out near $${Math.round(salaryMax / 1000)}K — likely a Level I filing, ~15% lottery odds. Verify on h1bdata.info before spending effort`);
  }
}

// ---- Timing ----
const now = new Date();
const month = now.getMonth() + 1; // 1-12
const monthNow = now.getFullYear() * 12 + now.getMonth();
if (tier === "4") {
  if (me.graduated === null || monthNow - me.graduated > 24) { /* new-grad hiring isn't yours */ }
  else if (month >= 9 && month <= 12) {
    notes.push("Big-tech new-grad window is OPEN (Sept-Dec). Many of these reqs want a graduation within the last 12 months: check yours");
  } else {
    notes.push("Outside the Sept-Dec big-tech new-grad window — expect experienced-hire reqs and a harder experience-band screen");
  }
  if (t4Named === "amazon") {
    notes.push("Amazon: most teams enforce a 6-12 month cooldown after a failed loop. Do not hold the new-grad window open waiting on a re-apply");
  }
}

// ---- Saturation heuristic: mega-cap cold applications convert ~1% ----
if (t4Named) {
  warnings.push(`High-saturation employer (${t4Named}) — cold apply converts ~1%; referral is close to mandatory`);
}

// ---- Priority score: how this ranks against the rest of the week's queue ----
const TIER_BASE = { "1": 70, "2": 60, "3": 40, "4": 25, DEPRIORITIZE: 5 };
let priorityScore = TIER_BASE[tier];
if (t1Named) priorityScore += 10;
if (sponsor && sponsorFriendly) priorityScore += 8;
if (!maxYoe) priorityScore += 8;
else priorityScore += career.status === "stretch" && maxYoe > Math.max(2, me.years ?? 0) ? -10 : 12;
priorityScore += Math.max(-12, Math.min(12, Math.round((coveragePct - 75) / 2)));
if (wageLevel) {
  if (wageLevel.startsWith("IV")) priorityScore += 8;
  else if (wageLevel.startsWith("III")) priorityScore += 5;
  else if (wageLevel.startsWith("I ")) priorityScore -= 12;
}
if (blockers.length) priorityScore = 0;
priorityScore = Math.max(0, Math.min(100, priorityScore));
const priorityBand = priorityScore >= 70 ? "HIGH" : priorityScore >= 45 ? "MEDIUM" : "LOW";

// ---- Resume framing directive (feeds /resume2 Step 3 and Step 4) ----
const FRAMING = {
  "1": "Lead with production data engineering rigor that research teams value: data contracts, data quality checks, lineage, reproducible pipelines. Mirror the JD's own title vocabulary (Research Data Engineer / Scientific Data / Clinical Data) in a SKILLS row label, never in a role title. Pay runs 15-25% below private sector and hiring takes 60-90 days; the trade is no lottery and a short queue.",
  "2": "Lead with the domain: the regulated or industry work your facts show, in their own words. Put data quality checks and the hardest problem you solved in the first two bullets. Never claim HIPAA, GDPR, FDA or validation work your facts don't show.",
  "3": "Standard tailoring: the first bullets of your most relevant job carry the JD's top must-haves in its exact words, each with HOW and WHY. Win on clear proof, not keyword volume.",
  "4": "Standard tailoring with the JD's exact spelling everywhere (recruiter searches are literal). Conversion from online assessment to onsite loop is the real bottleneck here, so cap the time spent: worth applications, not the majority of the week.",
  DEPRIORITIZE: "Do not spend a tailored resume here.",
};

// ---- Verdict ----
let verdict, action;
if (blockers.length) {
  verdict = "SKIP";
  action = "Do not spend a tailored resume on this. Filtered before a human reads it.";
} else if (warnings.length) {
  verdict = "APPLY-WITH-REFERRAL";
  action = "Winnable, but a cold application likely dies. Find 1-2 people at the company FIRST, send the referral note, then apply.";
} else {
  verdict = "APPLY";
  action = "Clean fit. Apply within 48h of posting; still send the referral note if you can find anyone.";
}
if (verdict !== "SKIP" && tier === "1") {
  action = `HIGH PRIORITY (Tier 1, cap-exempt): no lottery, year-round filing, a fraction of the applicant volume. ${action}`;
}

// Knockout questions: the only automatic rejections an ATS makes. Flag the ones this JD
// is likely to ask so they are answered deliberately, not clicked through.
const KNOCKOUTS = [
  [/sponsor|visa|work authori[sz]ation|authorized to work|eligible to work/i, "Work authorization / sponsorship — answer truthfully from your own status."],
  [/clearance|\bitar\b|export control|u\.?s\.? citizen/i, "Clearance / citizenship / export control — answer truthfully; SKIP if you cannot meet it."],
  [/on-?site|in office|office based|hybrid|relocat/i, "Location / on-site — confirm you can be there; say yes to relocation only if true."],
  [/bachelor|master|degree/i, "Degree — state your real degrees."],
  [/\d+\+?\s*(?:years|yrs)/i, "Years of experience — answer the exact number, don't round up."],
  [/licen[sc]e|certif/i, "License / certification — name only the ones you hold."],
];
const knockouts = KNOCKOUTS.filter(([re]) => re.test(jd)).map(([, q]) => q);

const out = {
  jd: path.basename(jdPath),
  knockouts,
  verdict,
  role,
  topAsks: asks,
  topAsksProven: askProven,
  tier,
  tierWhy,
  priority: `${priorityBand} (${priorityScore}/100)`,
  action,
  blockers,
  warnings,
  notes,
  resumeFraming: FRAMING[tier],
  poolCoverage: `${coveragePct}% (${coverable.length}/${jdTerms.length} JD skills truthfully coverable)`,
  honestGaps: gaps,
  ...(sponsor ? {
  sponsorshipSignal: capExempt
    ? `CAP-EXEMPT likely (${(t1Named || t1Signal)}) — can file H-1B any time, no lottery. HIGH PRIORITY.`
    : sponsorFriendly
      ? "JD mentions sponsorship positively"
      : "No sponsorship signal in JD — verify the employer's H-1B history (USCIS H-1B Employer Data Hub) before applying",
  wageLevelEstimate: wageLevel
    ? `Level ${wageLevel} from posted pay up to $${Math.round(salaryMax / 1000)}K — ${wageNote}. PROXY ONLY: confirm against the employer's past LCAs.`
    : "No pay posted — look up the employer's filed wage level for this title/metro on h1bdata.info before applying",
  } : {}),
  maxYoeAsked: maxYoe || "not stated",
  verifyBeforeApplying: blockers.length || !sponsor ? [] : [
    "1. USCIS H-1B Employer Data Hub — does this employer actually file, and how many? (authoritative; aggregator lists are approximations)",
    "2. h1bdata.info or MyVisaJobs — employer + this title + this metro. Read the WAGE LEVEL on past LCAs, not just the salary. Level IV = 4 lottery entries (~61%), Level I = 1 (~15%).",
    "3. E-Verify employer search — some work permits require it.",
    "Any employer that fails step 3, or files consistently at Level I, goes in the discard pile no matter how appealing the posting.",
  ],
};
console.log(JSON.stringify(out, null, 2));
process.exitCode = verdict === "SKIP" ? 1 : 0;
