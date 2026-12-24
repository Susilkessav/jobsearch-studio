# Resume rules

Every rule has an id. **Checked** rules are enforced by a script in `resume/checks/`, which prints the id with each failure (`✗ [T-04] …`) or warning (`! [W-06] …`). A failure blocks the resume from being linked; a warning doesn't. **Judgment** rules can't be checked by a script. The generator follows them, and you check them on the review page.

Facts: one file per job or project in `entries/` (what you edit); `npm run kb` rebuilds `facts.json`, which every check reads.

Checks: `resume_lint` (the TeX source against `facts.json`), `keyword_gap` (compiles the PDF, then checks page fit and the JD's keywords), `ats_parse` (reads the PDF the way an ATS parser does), `outreach_check`, and `jd_fit` (triage, which reports a verdict and doesn't pass or fail). `test_lint.js` holds a failing case for every checked rule, and it fails if a rule in this file has no test.

## Background: how resumes get read (context, not rules)

1. ATS behavior varies by employer and configuration: file receipt, parsing, search, matching and screening questions are separate stages. Our local parser checks establish readable text, not employer acceptance or a universal ATS score. Make the text intact (rules A) and relevant truthful terms visible (rules K).
2. Make the **top of the page and the first relevant entry** easy to understand: the work, your contribution, its scale and setting, and the result. A generic reading-time or employer-brand statistic is not a prediction for this candidate.
3. A qualification counts only with **WHAT** (their word) + **HOW** (the system you built or ran) + **WHY** (the plain reason or who it served) + **WHERE** (the job or project). A SKILLS list has no WHERE: it earns search hits, not credit.
4. Ashby's observational analysis of 38M applications in 2021–2024 reports stronger advancement for referrals. Selection differences prevent treating its rates as this candidate's odds or as proof of why an employer declined an application.
5. Bullet policy: across every role and project, choose substantial relevant work with
   a concrete artifact or problem, your recorded contribution, technical decisions, and verified scale, result
   or purpose. A qualitative result can be strong. Never invent metrics, business impact, leadership or sole authorship;
   keep personal, course, volunteer, pilot and test settings. This is a selection and writing preference, not a new stop.
6. Use compressed STAR (Situation, Task, Action, Result): brief recorded context/goal, your specific action and
   technical method, and a verified result. Action or Result can lead. A qualitative capability counts; a purpose is
   never an achieved outcome. Do not invent missing elements, print STAR labels or expand bullets into four sentences.

Primary context: [Greenhouse parsing](https://support.greenhouse.io/hc/en-us/articles/200989175-Unsuccessful-resume-parse),
[Greenhouse screening rules](https://support.greenhouse.io/hc/en-us/articles/360000653472-Auto-reject),
[Ashby referrals](https://www.ashbyhq.com/talent-trends-report/reports/referrals).

## T: Truth (non-negotiable)

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| T-01 | Every bullet ends with a fact tag `% f:<fact-id>` (comma-separated for two facts) | resume_lint | fail |
| T-02 | Every tagged fact id exists in `facts.json` | resume_lint | fail |
| T-03 | A bullet's facts belong to the entry it sits under | resume_lint | fail |
| T-04 | Every number in a bullet comes from its tagged facts | resume_lint | fail |
| T-05 | Every skill term in a bullet is backed by its facts, or implied by them (`skill_dict.js` → IMPLIES) | resume_lint | fail |
| T-06 | Spelled-out numbers, leadership words (led, managed, mentored…) and user/customer claims appear in the fact text | resume_lint | fail |
| T-07 | Every product or proper name in a bullet appears in its fact text | resume_lint | fail |
| T-08 | Words you said never to use don't appear: `never_say` in `entries/_shared.json` for the whole page, or in one job's or project's entry. "Production" needs a fact that says it (T-06) | resume_lint | fail |
| T-09 | A project's stack line lists only tools its facts back; more than 6 tools warns | resume_lint | fail / warn |
| T-10 | SKILLS lists no known gap and no term without a fact or a `skills_only` entry; an unconfirmed `skills_only` term warns | resume_lint | fail / warn |
| T-11 | New facts come only from you or from inspecting a repo, recorded with a `source`. Nothing is invented to fill a gap, not even "realistic" numbers | judgment | |
| T-12 | `skills_only` terms (Snowflake, Kubernetes, Go…) go in SKILLS, never in a bullet; interviewers may ask about them | judgment (T-05 catches them in bullets) | |
| T-13 | A result measured outside a project's public code is used only as its fact words it | judgment (T-05, L-12 catch most) | |
| T-14 | Never fix a failing check by softening the truth. If a fact is missing, ask; don't write around it | judgment | |
| T-15 | Market research, job requirements and learning targets are not candidate facts. Keep them out of `entries/`, `facts.json` and SKILLS. A missing-evidence item becomes claimable only after owner confirmation or repo inspection records what was done and its source | judgment | |

## L: Layout and locked text

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| L-01 | SKILLS is present, and WORK EXPERIENCE, PROJECTS and EDUCATION when you have them. With five or more years of work, projects may be left out | resume_lint | fail |
| L-02 | SUMMARY only as the role family's approved text in `summaries.json`; no OBJECTIVE, PROFILE, ABOUT, ROLE ALIGNMENT, KEY SKILLS or PROJECT EXPERIENCE section | resume_lint | fail |
| L-03 | Order: SUMMARY (optional), SKILLS, then WORK EXPERIENCE and PROJECTS (either first), then PUBLICATIONS and CERTIFICATIONS (optional), EDUCATION last | resume_lint | fail |
| L-04 | The header holds every contact detail in `profile.json`: place, phone, email and links | resume_lint | fail |
| L-05 | The header never states work authorization (citizen, visa, OPT, sponsorship…) | resume_lint | fail |
| L-06 | The header is contact details only: no headline (L-16), no relocation note | resume_lint | fail |
| L-07 | EDUCATION is exactly the degrees in `entries/_shared.json` (no GPA, honors or coursework unless you put them there) | resume_lint | fail |
| L-08 | No parenthetical descriptor on an employer line | resume_lint | fail |
| L-09 | Each employer has one header line, `\textbf{Employer} [-- \textit{employer_line}] \hfill location`, with all your jobs there under it | resume_lint | fail |
| L-10 | Every work entry is a job in your facts, with its exact title and dates. Nothing follows a title except its own `title_note`, and "-- Volunteer", which every volunteer role must carry | resume_lint | fail |
| L-11 | Jobs are in your order, newest first; only older ones may be left off a full page. Bullets per job: 2 to 4 on a page with five or more jobs and projects, up to 6 with three or four, up to 8 with one or two. New drafts start with 4 for your newest job, 3 for the others and 2 for volunteer work, then add or remove to fill the page | resume_lint | fail |
| L-12 | Projects: up to 4 (at least 2 when you have them and under five years of work), each with its repo link or, without one, its real name, its own subtitle and dates, at least 2 bullets, and not marked unavailable | resume_lint | fail |
| L-13 | Lead with whichever of WORK EXPERIENCE or PROJECTS better proves the JD's top asks | judgment (K-01 checks the result) | |
| L-14 | One page, single column, the template's own preamble except `\setstretch`, the vertical fit knob, inside the range the template gives | judgment (P-02, P-06 check the result) | |
| L-15 | Role headers use the same pattern for every employer: company bold and location on line 1, role italic and bold dates on line 2 | judgment (L-10 checks the text) | |
| L-16 | No headline under the contact line. A draft from before may still carry one (`% headline`): at most one, its title with no level or team, every term fact-backed | resume_lint | fail |

## W: Wording

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| W-01 | No generic tails or duty phrases ("responsible for", "worked on", "for the team"…) | resume_lint | fail; a warning on your own approved wording |
| W-02 | No empty words (leverage, robust, scalable, seamless, streamlined, enhanced, ensured…) or stock phrases surveys name as AI tells (results-driven, passionate, instrumental, honed, team player, track record…) | resume_lint | fail; a warning on your own approved wording |
| W-03 | A verb starts at most two bullets | resume_lint | fail; a warning on your own approved wording |
| W-04 | At most 2 bold spans per bullet | resume_lint | fail |
| W-05 | Each entry opens with a bullet that carries its fact's `hook` (the specific problem or decision); an entry whose facts have no hook warns | resume_lint | fail / warn |
| W-06 | A bullet under 10 words is too thin | resume_lint | warn |
| W-07 | More than 5 keywords in one bullet reads like a tool list (keep the 2–4 the JD cares about) | resume_lint | warn |
| W-08 | Every bullet has a result or a reason (a number, or "so…", "instead of…", "cutting…") | resume_lint | warn |
| W-09 | One term in more than 4 bullets reads stuffed | resume_lint | warn |
| W-10 | At least 40% of bullets carry a hook | resume_lint | warn |
| W-11 | At most 4 bullets end ", cutting/saving/lifting N%" | resume_lint | warn |
| W-12 | The same percentage appears in at most one bullet | resume_lint | warn |
| W-13 | STAR in one full line: verb + named artifact + scope (where, what scale, what problem) + result | judgment (P-04, P-05 check the length) | |
| W-14 | Difficulty verbs that say what was hard (root-caused, disproved, serialized, prevented, gated, fine-tuned), not "worked on" or "helped" | judgment | |
| W-15 | Named artifacts over categories ("keyed SQL upserts", "BEGIN IMMEDIATE", "LoRA and PEFT", not "pipelines", "testing", "the model") | judgment | |
| W-16 | Numbers in the field's own units (records/day, SLA, P95 ms, tests, tables). A percentage names its subject; when the fact holds a baseline, state from-to. Never estimate a baseline | judgment (T-04 blocks invented numbers) | |
| W-17 | Each entry shows scale, environment (production, pilot, personal; team size; regulated domain) and significance (who used it or what it unblocked) | judgment | |
| W-18 | The hardest fact leads each entry: the cause you found, the thing that broke, the decision that was not obvious | judgment (W-05 checks a hook leads) | |
| W-19 | One fact per line. If a bullet wraps, cut the reason clause first, then an adjective; keep the artifact and the number | judgment | |
| W-20 | Start from the fact's proven `bullets` in `facts.json`, then swap in the JD's exact words | judgment | |
| W-21 | What the posting asked for goes first; impressive details it didn't ask for go lower or out | judgment | |
| W-22 | Each entry names its own system and data (parcel scans, newspaper pages, kelp photos…), not the same "pipelines and services" language everywhere | judgment | |
| W-24 | One fact backs at most 2 bullets: a third tells the same story again | resume_lint | fail |
| W-23 | Rhythm: no 4 bullets in a row built the same way ("Verbed X to Y"), and at most 6 bullets with a three-item list | resume_lint | warn |
| W-25 | Prefer the proven work that answers required responsibilities over impressive but unrelated details. Keep personal ownership, employment type, metric meaning and operating setting explicit; the shared Evidence lines in ROLE_GUIDES.md reach writing and review prompts | judgment | |

## S: Skills section

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| S-01 | 3 to 6 rows, or fewer when your skills fill fewer | resume_lint | fail |
| S-02 | No "CS Foundations" or "Debugging" row | resume_lint | fail |
| S-03 | Rows are labeled with the JD's own category names and carry every truthful JD term in the JD's spelling, including implied ones. SKILLS is the search layer; bullets carry the proof | judgment (K-02 checks the must-haves) | |

## K: Keywords

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| K-01 | At least 2 of the JD's top 3 provable terms appear in the first entry after SKILLS (its most-read text), or as many as its approved lines can show: all jobs at your newest paid employer when WORK EXPERIENCE leads, or the lead project | keyword_gap | fail |
| K-02 | Every must-have word for the role type (`role_profiles.json`, detected from the JD title) that you have is on the page | keyword_gap | fail |
| K-03 | Each of the JD's top 3 terms appears 2–3 times: once in SKILLS and in 1–2 bullets | judgment (W-09 warns on more) | |
| K-04 | Three safe ways to add a true keyword: swap in the JD's exact word for what you did (ELT → "ETL"); name what your tools imply (Airflow → data pipelines); list a confirmed term in SKILLS | judgment | |
| K-05 | A known gap is never written anywhere; name it to yourself as an honest gap | judgment (T-05, T-10 enforce it) | |
| K-06 | Add every "missing everywhere" term `keyword_gap` reports (they're truthful); prove a "search-only" term in a bullet when the JD leans on it | judgment (reported by keyword_gap) | |

## P: Page and rendering

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| P-01 | The TeX compiles (Tectonic, XeTeX) | keyword_gap | fail |
| P-02 | Exactly one page | keyword_gap | fail |
| P-03 | The contact details render on one line in a one-line template, two at most in the others | keyword_gap | fail |
| P-04 | No bullet wraps past what the template allows: one line in `compact`, two in `classic` and `roomy` | keyword_gap | fail |
| P-05 | In a one-line template each bullet fills 90–100% of its line: under 80% fails, 80–90% warns | keyword_gap | fail / warn |
| P-06 | The page is at least 90% full while the jobs and projects on it have more to tell; a short history is a short page and only warns. After writing, aim for 97% by raising `\setstretch` within the template's range | keyword_gap | fail |
| P-07 | No entry header wraps (a date alone on its own line) | keyword_gap | fail |
| P-08 | No dead link (4xx/5xx); a link unreachable from here warns | keyword_gap | fail / warn |
| P-09 | Words not in the dictionary, the facts or the skill aliases are flagged as possible typos | keyword_gap | warn |

## A: ATS parse (what a parser reads from the PDF)

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| A-01 | The PDF has a text layer: at least 150 words extract, or 60% of the page's words when it has fewer | ats_parse | fail |
| A-02 | The first line parsed is your name, and an email and phone number appear in the first 3 lines | ats_parse | fail |
| A-03 | Every section heading parses as a line of its own, in the same order as the source | ats_parse | fail |
| A-04 | No broken characters: ligature glyphs (ﬁ ﬂ ﬀ), replacement characters or `(cid:N)` codes. They make keyword search miss the word (fixed by `Ligatures=NoCommon` in the template) | ats_parse | fail |
| A-05 | Every bullet's text comes out of the PDF intact and in order | ats_parse | fail |
| A-06 | Every role and project date parses as text | ats_parse | fail |
| A-07 | Profile links (LinkedIn, GitHub) are visible as text, not only as a hyperlink behind a label | ats_parse | fail |
| A-08 | No word is hyphenated across a line break ("algo-/rithms"); a parser reads two fragments and keyword search misses the word | ats_parse | fail |
| A-09 | A second, independent parser (Mozilla pdf.js, reading by line like OpenResume and line-based ATSs) reads the name first, an email and phone above the first heading, every heading alone on its line, and every entry line (employer and location, title and dates, project and dates) as one line under its own heading | ats_parse | fail |

## O: Outreach (only when asked for)

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| O-01 | The file has a "## Hiring manager email" and a "## Referral note" section | outreach_check | fail |
| O-02 | The hiring-manager email is at most 120 words | outreach_check | fail |
| O-03 | The referral note is at most 300 characters (LinkedIn cuts it off) | outreach_check | fail |
| O-04 | No templated or AI-sounding phrases ("I hope this finds you well", "reaching out", "passionate", "excited to", "leverage", "align with", "journey", "look forward to hearing"…) | outreach_check | fail |
| O-05 | No leftover `{{placeholders}}` | outreach_check | warn |
| O-06 | No em or en dashes | outreach_check | fail |
| O-07 | At most one "!" | outreach_check | fail |
| O-08 | Uses contractions (I'm, I've, you're) | outreach_check | warn |
| O-09 | Sentences average under about 22 words | outreach_check | fail |
| O-10 | The email asks for a conversation (a 20–30 minute call), not a job | outreach_check | fail |
| O-11 | Links, not attachments | outreach_check | fail |
| O-12 | Email: one specific line about their team or work (`{{their work}}` if unknown), your single most relevant result from the top of the resume, then the ask. Note: who you are, the role, a plain ask | judgment | |
| O-13 | The credential in any message is the lead bullet's hook + its number, never a skills list. Nothing goes in that `facts.json` doesn't hold | judgment | |
| O-14 | LinkedIn: the headline is target title + domain + one fact-backed proof; each Experience entry repeats that role's top 2–3 resume bullets with the same numbers; turn on recruiters-only Open to Work | judgment | |

## F: Fit and triage

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| F-01 | `jd_fit` decides SKIP / APPLY / APPLY-WITH-REFERRAL from what applies to you in `profile.json`: sponsorship, citizenship, clearance, years and level. A question you left out never skips a job. A SKIP job gets no resume unless you override | jd_fit (verdict) | |
| F-02 | Keyword overlap isn't fit. For the JD's top 3 must-haves, counting only facts: has a fact done this kind of work, at roughly this scale, in a close-enough environment? 3 of 3 = apply and email the hiring manager; 2 or 1 of 3 = apply with a referral; 0 = skip. Scale and environment stay your judgment | jd_fit (verdict: topAsks) + judgment | |
| F-03 | Tiers order the strong fits: 1 cap-exempt (universities, teaching hospitals, nonprofit research, national labs; only when you need a visa), 2 regulated (medtech, pharma, diagnostics; only when `jobSearch.regulated` says your work was in one), 3 mid-size enterprise, 4 big tech | jd_fit (advisory) + judgment | |
| F-04 | If you need sponsorship, before applying: USCIS H-1B Employer Data Hub (does the employer file?), h1bdata.info (wage level for this title and metro), E-Verify | judgment | |
| F-05 | An employer that forbids AI tools in applications gets no generated resume (the dashboard flags it from the JD) | dashboard (aiBan) | |
| F-06 | Read required versus preferred tools, the posting's own treatment of internships, graduation window and start date separately. A junior title does not waive a five-year requirement; a professional-experience ceiling that excludes internships must not count them. No missing-evidence item establishes actual inability or an employer's rejection reason | judgment | |

## Measure

Applications, receipts and follow-ups are tracked in the dashboard, and `npm run pilot-report` shows time per application. Once 30 cold applications have produced no interview, send the referral note or hiring-manager email before each new strong-fit application. Triage applies this per role: 30 cold applications in one role profile and no interview in it turn that role's APPLY into APPLY-WITH-REFERRAL; Insights shows replies and interviews by role. Change these rules from that data, not from a scanner.
