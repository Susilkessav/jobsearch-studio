# How JobSearch Studio works

One person's job search, run locally: find jobs, decide which fit, write a tailored résumé, fill the application, and
track what happens. Rules are in [AGENTS.md](../AGENTS.md). See the [user guide](USING-STUDIO.md).

**This early version leaves parts out.** Automatic submission, LinkedIn, Gmail, job-site accounts and startup outreach
are refused by the server (`apps/server/src/beta.ts`) and not shown. Their code is still here, and tests run it with
`STUDIO_FULL=1`. This guide describes what is on.

## Parts

| Part | Where | What it does |
| --- | --- | --- |
| Server | `apps/server` (Fastify on 127.0.0.1:4328, SQLite at `data/discovery.sqlite`) | Owns every record and decision: jobs, triage, resumes, answers, applications, packets, outreach, receipts. |
| Setup page | `apps/server/src/setup.ts`, `read-resume.ts`, `own-resume.ts`, `apps/web/src/setup.tsx` | From an empty Studio to a checked resume. Reads your resume by rule (no model), keeps it as a proposal in `data/kb/setup.json`, and writes the entry files and `profile.json` when you save. "My own PDF" replaces the generated resume: a job's `main.tex` is then a note naming the PDF by its hash. |
| Worker | `apps/server/src/worker.ts` | Background tasks with leases: collect job boards, import links, triage, draft resumes, company briefs, the SimplifyJobs list, an hourly sweep that triages any relevant job still without one. |
| Dashboard | `apps/web` (React, built to `apps/web/dist`) | Today (what needs you, done in place), Jobs (Inbox, one at a time or as a list), Pipeline, People, Insights, Settings. A job opens as a card of steps beside the list. |
| Runner | `apps/server/src/runner.ts`, `data/runner/` | Optional: Auto-apply runs in a Chromium Studio starts itself, with a copy of the extension, instead of in your Chrome. |
| Live updates | `apps/server/src/live.ts`, `/api/v1/events`, `apps/web/src/live.ts` | The server announces each change (job event, task, model, API write); open views reload themselves, so nothing needs Reload. |
| Models | `apps/server/src/models.ts` | Every model call: your local model (Ollama) unless Settings → System → AI models moves a task to a hosted model; a privacy level, a monthly cap and a log of every call (hosted ones with the text sent). Resume writing reaches it through `/api/v1/model-proxy`. |
| Login service | `ops/service.ts`, `~/Library/LaunchAgents/com.jobsearch-studio-app.plist` | Set up by `install.sh`, optional from the code: starts Studio at login and restarts it after a crash (not after a clean stop); output in `data/studio.log`. `npm run service install / restart / status / uninstall`. |
| Chrome extension | `extension/` | Side panel: fills employer forms (`filler.js`, `recipes.js` for Workday steps), finds the way to a form, records confirmation pages, and runs Trial fills in a background tab. |
| Local model | Ollama, `qwen3:14b` | Drafts resumes, cover letters, answers and outreach. One call at a time; what you click goes before background work (`model-queue.ts`). Every draft is fact-checked against your facts. |
| Resume pipeline | `resume/` (TeX, Tectonic, Poppler) | Writes the tailored TeX, compiles the PDF, and checks what an ATS reads from it. Your facts live in `data/kb/`: one file per job or project in `entries/` (what you edit), rebuilt into `facts.json` for every reader by `npm run kb`; contact details, form answers and what the fit check needs in `profile.json`. The rules are in `resume/kb/`, the page layouts in `resume/templates/`. |
| Secrets | macOS Keychain | Keys for an online AI model, if you choose one. Never in files. |

## How a job moves

1. **Found.** Employer boards (Greenhouse, Ashby, Lever feeds), pasted links (also Workday, SmartRecruiters, Kula,
   company pages), and public new-grad lists on GitHub (`lists.ts`). One posting is one job: tracking links, `/apply` pages and the
   same Workday requisition on two career sites merge (`posting-match.ts`, `importers.ts`). A Workday link its site refused
   is asked for once more, after the wait, then not again by itself or by a list's Retry (`workdayRefused`, `poll.ts`).
   A link you import goes before every waiting board check, one at a time (`OWN_IMPORT_SQL`, `claim` in `store.ts`).
2. **Relevant?** `relevantJob` (role family, not too senior, location, sponsorship, still open). Only relevant jobs
   show in the Inbox.
3. **Triaged.** `resume/checks/jd_fit.js` (rule-based, quick) gives APPLY, APPLY-WITH-REFERRAL or SKIP. Relevant jobs
   that are entry-level, borderline or silent about seniority are triaged automatically. Postdocs and PhD-required
   postings are SKIP.
4. **Resume.** APPLY verdicts get a tailored resume draft: after every triage when **Prepare jobs** is automatic, or
   when you press Prepare on the job when it is "when I ask" (Settings → Auto-apply). In the resume studio's **keywords** tab you can tick the JD
   terms it must lead with (only terms your facts back) and regenerate. **Review resumes** (Pipeline) shows every
   unapproved draft with its PDF; **Approve resume** saves the checked PDF in Pipeline, Documents, and the editor.
   A draft is written in one of three modes (Truthful, Balanced, Aggressive: how far bullets are reworded toward
   the posting, always within what each fact backs); the default is in Settings, and a job can choose its own.
   Bullets that add one of the posting's main terms no other bullet says are picked first (`newTerms`, `generate.js`). A
   rewrite that is only too long is sent back once to be cut down (`cutLong`); its length is measured as your template
   prints it (`line-width.js`).
   Each draft has a headline under the contact line: the posting's title (no level words) and its proven top terms.
   Beside the draft: the match in the posting's required lines (which a bullet on this page shows) and a
   recruiter's 30-second check on the page's top third (the posting's title, its top asks, a number, a scale).
5. **Answers.** The form's questions are read ahead; known answers come from your saved answers and profile; the rest
   wait for you once and are remembered. Saved answers that contradict your profile are flagged on the answers list.
   Questions still open on queued applications are gathered in **Needs you** (Today, and Pipeline → Needs you): answer
   one there and it is saved on every application that asks it. **Answer sweep** (Pipeline) reads the forms of
   every open APPLY job and asks each question once, most-asked first.
6. **Apply.** You press **Fill** in the side panel, or a Trial run fills the form ahead of you. You press Submit.
7. **Track.** A confirmation page marks it submitted; you record replies, interviews and rejections by hand. Follow-ups are reminded in Today. Insights has the weekly funnel (collected → submitted → replied, by source)
   and replies and interviews by site, outreach, resume mode, match and referral.

## How applying works

One **apply run** per job, owned by the server and written down as steps you see live on the job page, the deck's card
and Working now. Settings → **Auto-apply** holds
everything about it.

```
 queue → 1 Resolve → 2 Open → 3 Get in → 4 Fill page ⇄ 5 Next page → 6 Stop for you
```

| # | Role | What it does | Where |
| --- | --- | --- | --- |
| 1 | Resolver | A job-board ad (LinkedIn, Indeed …) gets the employer's own posting of the role. It looks at postings Studio has, then the employer's public Greenhouse, SmartRecruiters, Ashby and Lever boards. LinkedIn pages and job boards never get a run ("Apply yourself"). | `resolve.ts`, `siteOf` in `auto.ts` |
| 2 | Opener | Opens the form's own page (Lever `/apply`, Ashby `/application`), then reads what the page is. | `formUrl`, `studioState` |
| 3 | Gatekeeper | Reads the sign-in page and stops: you sign in or make the account yourself, then Fill goes on. It never touches a CAPTCHA or a terms box. | `studioAccount`, `accounts.ts` |
| 4 | Filler | Fills from your saved answers, facts and profile, then reviewed recipes. Sensitive answers only when pre-approved. | `filler.js`, `answers.ts`, `recipes.js` |
| 5 | Navigator | On a page nothing knows, the model (page words only) picks which link or button opens the application. Each site's pick is remembered, and approved picks need no model. Your own Fill presses Next up to the page with Submit; an automatic run does so only on Workday. | `navigate.ts`, `studioNextStep`, `formSteps` |
| 6 | Stop | Shows what is filled, what is attached and what is still open. You check it and press Submit; the confirmation page is recorded. | `sidepanel.js`, `tracking.ts` |

**Rules that don't change:**
- **Modes:** Off, or Trial (fills, never submits).
- **Queue:** a job waits for its approved resume. An APPLY-WITH-REFERRAL job is scheduled like APPLY; reaching out is a
  suggestion. **Run now** and **Schedule** on the job page set your own time.
- **Where it runs:** your Chrome, or a browser Studio starts itself (Settings → Auto-apply → Runs in). Filled forms wait
  in a "Ready to submit" tab group, at most 10, each with a note and a "Next ready tab" button.
- **Every press goes through one guard** (`studioPress` in `filler.js`), which refuses Submit, Send, Pay and the like
  while filling.

## Data safety

`npm run backup` writes a verified copy of the database and files; `npm run restore` checks a backup into an empty
folder. Database migrations are in `db/migrations`. Your data is in `data/`. Backups keep the newest 3,
one a day for 7 days, one a week for 4 weeks and any marked `keep`. At start, a database a quarter empty is rewritten
without its empty pages (`reclaimSpace`, `db.ts`). Daily, older raw board responses and working copies are deleted
(`store.prune`, `retention.ts`; the list is in that file). Receipts are exported to readable folders with retry.

