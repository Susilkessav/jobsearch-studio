# Feature map

Every dashboard component, and the one place it belongs. A test (`whole-dashboard.test.ts`) fails when a part or action listed here is gone.
The early public version hides LinkedIn, Gmail, startups, job-site accounts and automatic submission (`apps/server/src/beta.ts`).
"Same" means it stays where it is. Names in `code` are components in `apps/web/src`.
The five areas are **Today, Jobs, Pipeline, People, Settings**, plus Activity from the sidebar.

[Feature guide](FEATURES.md) · [Fictional tour](tour/index.html) · [Recordings](../README.md#dashboard-recordings)

### Today
| Feature today | Place after the clean-up |
|---|---|
| Six count tiles `CountsRow` | Today, at the side |
| Daily goals as rings `Rings` | Today, on the `Stage` at the top: applications sent, messages sent, jobs picked |
| Buttons move by what they do `button-moves.ts` | Every screen: `data-do` on a button sets its movement; `go` is the green one, the rest are grey |
| What gets answers, what is in the way, what can still hear back, this week's replies `WhatToKnow` | Today, above Next steps; each row only when it is true |
| Daily goals (applications, messages, jobs picked) `DeckSettings` | Settings → Auto-apply; 0 hides a ring |
| Applications by week `Momentum` | Today, at the side: This week |
| Your next steps, 8 groups, snooze `Today` | Today, top 5; the rest one at a time from Start (`#today/<step>`), each with its whole list folded; `NewToday`, `OneItem` |
| Your imports `YourImports` | same: Today, folded to one row that opens the full list; the extension's "Imported" line links to it |
| Going out, remove, lane C switch `LaneList` | same: Today, one row while anything is listed, opening the full list with Remove |
| Right? sample check `MorningSample` | same: Today |
| New things in the last day's runs `DailyRow` | Today, one line, only when there is something; opens Settings → Auto-apply |
| Emails to check, Check now, Trial/On `EmailMode` | Today, one at a time, Emails, with its mode |
| Possibly sent twice | Today, always at the top until settled |
| Replied: answer them | Today, one at a time, first; People → Reply needed, Follow-up due |
| Follow-ups due, Looked over | Today, one at a time; People → Reply needed, Follow-up due |
| People to reach out to, unsent drafts | People → Reply needed, Follow-up due |
| Chance meter `OddsMeter` | Today, at the side: This week |
| Full report over Today `ReportDialog` | Today, from This week; the same report as Settings → Reports |
| Low disk or old backup warnings | Today, top, only when true |
| Site trust suggestion | Settings → Auto-apply, under Sites that may submit automatically, or Links and accounts; one row on Today |
| Startups today line | Today, one row; People → Startups |

### Jobs
| Feature today | Place after the clean-up |
|---|---|
| List, Deck or One at a time `DecideWay` | Jobs → To decide, first control; All jobs has no Deck |
| Deck, 5 at a time, Undo `Deck` | Jobs → To decide → Deck |
| Best fits trial: 10 a week, picks with no message yet | Jobs → To decide → Deck → Best fits; its results in Settings → Reports, Best fits trial |
| Deck's In progress list, Run now | Pipeline (it is the same list; *Fill / Run now* on Ready to fill); Your picks under the Deck counts them |
| Search, filters, sort, compact rows, US / US + India `JobControls` | Jobs → To decide and All, one control row; all but search and sort under Filters |
| The list `JobRows`, and the facts, Apply, Skip and See details of the job you are on `JobFacts` | Jobs → To decide and All; the facts are at the side, or under the row you tap on a small screen |
| One at a time with keys `Triage` | Jobs → To decide and All → One at a time |
| Tick several and Prepare `PrepareBar` | same, appears when a row is ticked |
| Saved, Stretch, fit-check skips | same filter chips |
| All jobs, See details, export | Jobs → All |
| Hiring posts, replies, captured posts `HiringPosts` | Jobs → Hiring posts |
| Followed boards, visa sponsors `SponsorLeads` | Jobs → Companies |
| Import links, paste a description, Tsenta `ImportBox` | the Import button on every page |
| Duplicates `DuplicateQueue`, `DuplicateReview` | same: Pipeline and the job page |

### Pipeline and the job page
| Feature today | Place after the clean-up |
|---|---|
| Ten stages, List and Board `Applications` | same ten stages |
| Open questions, Draft all, sign-ins `Needs` | Today, one at a time, Questions; Pipeline → Needs you → Answer them (`#applications/questions`) |
| Held by the company limit, Apply anyway | Pipeline → Needs you, one folded group; the job page |
| Answer sweep `AnswerSweep` | Today, one at a time, Questions; also Settings → Profile & answers |
| Runs needing action, Run Fill again, I reached out `RunPanel` | Pipeline → Needs you; the job page |
| Why a run stopped, the one thing to do, Show me, Open in my Chrome `HandoffCard` | The job page → Submit (its action is the next step on Today and Pipeline) |
| Approve one card at a time `FlipCards` | Today, one at a time, Resumes |
| Review resumes, in bulk, new wordings `ResumeQueue`, `BulkReview`, `ResumeBatch` | Today, one at a time, Resumes, with a Bulk switch |
| Approval recovery, own PDF `ApprovalRecovery`, `ManualResume` | the job page → Resume |
| Resume studio, checks, LaTeX, preview `Review` | same, opened from Resume |
| Keywords `KeywordPicker` | same, in the resume studio |
| Posting, fit, requirements `Requirements`, `AskSum`, `ResumeMatch` | the job page → Fit |
| Resume `ResumePanel` | the job page → Resume |
| Cover letter `CoverLetter`, `CoverAttachment` | the job page → Letter |
| Answers sheet, Make it stronger `ApplicationSheet`, `Stronger` | the job page → Questions |
| What will be sent, consent boxes `PacketReview` | the job page → Review |
| People, templates, follow-ups, history `TrackingPanel`, `FindPeople`, `Templates` | the job page → People |
| Company brief, interview packet, practice `CompanyBrief`, `InterviewPacket` | the job page → Interview |
| Same role already sent, company limit `AppliedTwin`, `CompanyLimit` | the job page, a note above the tabs, or in Review |
| Working marks `JobWorking`, `WorkingTag` | same |
| Save, Skip, Apply again, Log a reply `ApplicationWorkspace` | same |
| Did it go through? `ResolveSubmission` | Today, one at a time, first; the job page |
| Draft progress, PDF preview, LaTeX editor `DraftProgress`, `Preview`, `TexEditor` | same |
| Help when Fill can't run `FillHelp` | same, on the job page |
| Follow-up buttons, send time `FollowupActions`, `ScheduleTime` | same, wherever a follow-up or email shows |
| Answer boxes, standing approval tick `AnswerField`, `StandingAnswerChoice` | same, wherever a question shows |

The job page's steps are tabs under its title; the next step, where each step stands and the job's facts are in the right column.

### People
| Feature today | Place after the clean-up |
|---|---|
| People by company, six states, add a person `People`, `AddPerson` | same: a row each, the conversation at the side; Add a person beside the find box |
| Sent? check, warm links `WarmLinks` | same, on the person: **I sent it** in Start working, "Did you send it? Mark it sent" in People |
| Email schedule, outbox `EmailSchedule`, `Outbox` | People → Outbox |
| Startups today, in motion, pool, all leads `Startups`, `StartupFacts` | People → Startups; people, research and Skip at the side |
| Start working `ApproveQueue` | Today, one at a time; also started from People → Startups |
| Startup targets and notes `Targets` | People → Startups, on each startup |
| Send-by-rule Going out list and sample check | same: People → Startups |

### Settings → Auto-apply
| Feature today | Place after the clean-up |
|---|---|
| Off / Trial / On, submit without asking, prepare, runs in, limits `AutoApply` | Settings → Auto-apply |
| Sensitive answers with standing approval | Settings → Auto-apply, opens the full list; linked from Settings → Profile & answers |
| Deck and lane settings `DeckSettings` | Settings → Auto-apply |
| Site trust and health `SiteTrust` | Settings → Auto-apply, under Sites that may submit automatically, or Links and accounts |
| Saved links, learned routes `SavedLinks`, `NavMemory` | Settings → Auto-apply, under Sites that may submit automatically, or Links and accounts |
| Job-site accounts | Settings → Auto-apply, under Sites that may submit automatically, or Links and accounts |
| Where Fill works, Fill by site, recipe study `Autofill`, `RecipeStudy` | Settings → Auto-apply, under Sites that may submit automatically, or Links and accounts, folded under Diagnostics |
| Automatic runs by site, and the next 20 jobs `RunMeasures` | Settings → Auto-apply, under How Fill is doing |
| Daily check, what holds jobs back `DailyCheck`, `HeldBack` | Settings → Auto-apply, one row each |
| Your first check of a filled form `FieldCheck` | The job page, under its run |

### Settings → Setup
| Feature today | Place after the clean-up |
|---|---|
| The ten setup steps `Setup` | Settings → Setup (`#setup/<step>`); opens by itself while no facts are saved |
| AI model, its download and an online key `Ai` | Settings → Setup → AI model |
| Read a résumé, a file or pasted `Resume` | Settings → Setup → Your résumé |
| Check, edit and save the facts `Facts` | Settings → Setup → Check the facts |
| The story behind each bullet `Stronger` | Settings → Setup → Stronger facts |
| Profile, sensitive answers, kinds of work `Answers` | Settings → Setup → About you, Sensitive answers, Jobs you want |
| Look, sample résumé, your own PDF `Look` | Settings → Setup → Résumé look |
| Connect the extension `Chrome` | Settings → Setup → Chrome |
| What a made-up form would get `Practice` | Settings → Setup → Practice |

### Settings → Profile & answers
| Feature today | Place after the clean-up |
|---|---|
| Profile fields, EEO, saved answers, wordings `Answers` | Settings → Profile & answers |
| Learn from my edits | Settings → Profile & answers |
| Default resume mode `ResumeModeDefault` | Settings → Profile & answers, Resume |
| Letter bank `LetterBank` | Settings → Auto-apply, under Cover letters |
| Startup resume bank `ResumeBank` | same: Settings → Outreach |
| Reply kit, scheduling link `ReplyKit` | same: Settings → Outreach |

### Settings → Reports
| Feature today | Place after the clean-up |
|---|---|
| Weekly funnel, breakdowns, rules that stopped, pilot `Insights` | Settings → Reports |
| Startup results `StartupInsights`, weekly tune-up | Settings → Reports |
| Study it yourself: download profile, usage and results as one file `Insights` | Settings → Reports |
| What each source finds `SourceYield` | Settings → Sources |
| Practice out loud | Settings → Reports; also the job page → Interview |

### Other settings, and every page
| Feature today | Place after the clean-up |
|---|---|
| Theme, notifications `Appearance`, `NotifySwitch` | same: Settings → Profile & answers |
| Theme button `ThemeButton` | same, top bar |
| Chrome extension setup | same: Settings → Profile & answers |
| Employer boards: add, pause, refresh, check more often, check HN `Boards` | Settings → Sources, one line per board with a find box |
| Paid ads and posts, Bluesky, Form D, portfolios `ApifyPanel`, `BlueskyPanel`, `FormdPanel`, `StartupPortfolioSources` | Settings → Sources |
| Gmail, send by rule, Hunter, LinkedIn limits `Sending`, `SendRule`, `HunterAuto`, `LinkedInLimits` | Settings → Outreach |
| System status, AI models, discovery scope, export `AIModels` | Settings → System |
| Running now, background work, recent `ActivityNow`, `Tasks` | the sidebar's working line opens it, as today |
| Failed imports `FailedImports` | same: Activity; Today only for your own imports |
| Search and ⌘K `Search`, `Palette` | same, one box |
| Working chip `WorkingChip` | the bottom of the sidebar |
| Update bar, toasts with Undo, keyboard keys | same |
| Chrome side panel | not touched |

### Shared pieces
`Toasts`, `Fold`, `FindBar`, `Group`, `FirstFew`, `useWide`.

## Chrome extension (not changed by this plan)
Pair, page tools, copy profile, Fill this form (page by page to the one with Submit), confirm the job, allow the form's site, allow Auto-apply on job sites,
LinkedIn and X drafts and templates, I sent it, get code from email, capture hiring posts, remember my edits, save the
form or layout for testing, save the confirmation page, import this page.

## Background work
Tasks: collect boards, import, lists, HN, YC, Form D, triage, tailor (resumes), briefs, startup preparation.
On a timer: paid ads and posts, Bluesky, job alerts, Gmail receipts, Auto-apply runs, lane C, sending, follow-up
clean-up, reading forms ahead, notifications, daily backup, deleting old data.

## Rules that stop a Fill or run
Twenty-one, all in `apps/server/src/rules.ts` (the newest, Next didn't go on, names two stops Workday already had and one new one). None is changed by this plan.

## Smaller parts inside those screens
All stay with their screen.

| Screen | Parts |
|---|---|
| Job page, Questions | `ProfilePreview` |
| Pipeline | `PipelineStages` |
| Settings → Auto-apply | `SiteHealth` |
| Duplicates | `RetainedHistory` |
| Settings → Reports, and the job page's Interview | `ModePick`, `HowSure`, `Wordings`, `RuleCost`, `WeeklyReview`, `Figures`, `WeekBars`, `MockInterview` |
| Resume studio, Keywords | `Weave` |
| Navigation and Settings | `FollowedBoards`, `UpdatingMark`, `Icon`, `NavIcon`, `Activity`, `SupportTable`, `AccountsTable`, `WorkspaceDialog`, `SystemStatus`, `LooksFor`, `System`, `Workspace`, `Empty` |
| Every screen (shared pieces, `pieces.tsx`) | `PageHeader`, `PageTabs`, `Columns`, `Section`, `Row`, `FoldRow`, `SettingRow`, `SideCard`, `OneAtATime`, `More`, `Menu`, `Table` |
| Pipeline, Needs you | `DraftButton` |
| People and the job page | `PersonCard`, `SiteCheck`, `TargetSignal` |
| Job page, Fit | `Meaning`, `Judge`, `Sponsorship`, `Freshness` |
| People → Startups | `AddPerson`, `FindSomeone` |
| People → Startups and Settings → Outreach | `ProgressBar`, `SkipMenu`, `MailReadiness`, `TuneUp`, `GoingOut`, `RuleNotice` |
| Today and Settings → Profile & answers | `ProfileBlanks`, `LearnedEdits` |
| Job page | `RunAgain` (a stop with no run record), `Timeline` |

## Checklist: every action the dashboard can take
139 actions that change something, read from the code. After each phase, a test checks that every one still has a button
or control that reaches it.

| Screen file | Actions |
|---|---|
| `act.tsx` | `PUT /jobs/:id/user-state` |
| `answer-field.tsx` | `POST /needs/answer`, `PUT /answers`, `PUT /auto/answers` |
| `application.tsx` | `DELETE /answers/:key`, `POST /jobs/:id/answers/conflict-ok`, `POST /jobs/:id/application/draft`, `POST /jobs/:id/application/suggest`, `PUT /jobs/:id/answers` |
| `application-actions.tsx` | `POST /jobs/:id/auto/not-submitted`, `POST /jobs/:id/auto/packet`, `POST /jobs/:id/auto` |
| `applications.tsx` | `POST /prepare` |
| `approve-queue.tsx` | `POST /contacts/:id/draft`, `POST /contacts/:id/reply-draft`, `POST /jobs/:id/submitted`, `POST /startups/:key/referral`, `POST /startups/:key/skip`, `PUT /messages/:id`, `PUT /startups/reply-kit` |
| `autorun.tsx` | `POST /auto/trust/:site`, `POST /jobs/:id/employer-posting`, `POST /navigate/memory/:host` |
| `brief.tsx` | `POST /jobs/:id/brief`, `PUT /jobs/:id/brief` |
| `cover.tsx` | `POST /jobs/:id/cover/approve`, `POST /jobs/:id/cover/draft`, `POST /letter-bank/approve`, `POST /letter-bank/draft`, `PUT /jobs/:id/cover`, `PUT /letter-bank` |
| `deck.tsx` | `POST /deck/:jobId`, `PUT /deck/settings` |
| `draft-stronger.tsx` | `POST /messages/:id/rewrite` |
| `duplicates.tsx` | `POST /duplicates/resolve` |
| `email-schedule.tsx` | `POST /messages/:id/approve-send`, `POST /sends/:id/cancel` |
| `flip.tsx` | `POST /flip/:id/approve`, `POST /flip/:id/forget/:approvalId` |
| `import.tsx` | `POST /imports/tsenta`, `POST /imports` |
| `insights.tsx` | `POST /jobs/:id/interview/notes`, `PUT /resume/mode` |
| `keywords.tsx` | `POST /jobs/:id/draft/rewrite-bullet`, `POST /kb/skill`, `PUT /jobs/:id/keywords` |
| `lanes.tsx` | `PUT /lanes` |
| `leads.tsx` | `PATCH /sources/:id`, `POST /sources/find`, `POST /sponsors/leads/:key/dismiss`, `POST /sponsors/leads/:key/follow` |
| `main.tsx` | `POST /sources/:id/keep`, `POST /sources/:id/refresh`, `POST /sources/hn`, `POST /sources` |
| `models.tsx` | `POST /models/bench`, `PUT /models` |
| `needs.tsx` | `POST /needs/ok`, `POST /needs/sweep` |
| `outreach.tsx` | `PATCH /contacts/:id`, `POST /contacts/:id/find-email`, `POST /contacts/:id/reply`, `POST /jobs/:id/company-limit`, `POST /jobs/:id/outreach/templates`, `POST /people`, `POST /sends/:id/not-sent`, `POST /targets/:key/brief`, `POST /targets/:key/idea`, `POST /targets/:key/proof`, `PUT /auto/settings`, `PUT /outreach/linkedin-limits`, `PUT /sending`, `PUT /targets` |
| `outreach-actions.tsx` | `POST /followups/:id`, `POST /messages/:id/state` |
| `posts.tsx` | `POST /apify/run`, `POST /bluesky/run`, `POST /posts/:id/reply`, `POST /posts/sort`, `PUT /apify`, `PUT /bluesky`, `PUT /posts/searches`, `PUT /posts/status` |
| `recipes.tsx` | `POST /recipes/proposals/:file/approve`, `POST /recipes/proposals/:file/reject`, `POST /recipes/study` |
| `requirements.tsx` | `POST /jobs/:id/judge`, `PUT /jobs/:id/requirements/:key` |
| `resume.tsx` | `POST /jobs/:id/triage`, `PUT /jobs/:id/resume/mode` |
| `resume-approval.tsx` | `POST /jobs/:id/resume/check`, `POST /jobs/:id/resume/link` |
| `resume-batch.tsx` | `POST /jobs/:id/draft/regenerate`, `POST /resumes/batch/:id/retry`, `POST /resumes/batch`, `POST /resumes/wordings` |
| `review.tsx` | `POST /jobs/:id/draft/preview`, `PUT /jobs/:id/draft` |
| `samples.tsx` | `POST /samples/:id` |
| `startups.tsx` | `POST /send-rule/sample/:id`, `POST /startups/:key/pick`, `POST /startups/capture`, `POST /startups/prepare`, `POST /startups/tune`, `PUT /send-rule`, `PUT /startups/formd`, `PUT /startups/hunter-auto`, `PUT /startups/resume-bank`, `PUT /startups/settings` |
| `tasks.tsx` | `POST /imports/failed`, `POST /tasks/:id/:action` |
| `setup.tsx` | `DELETE /setup/own`, `DELETE /setup/proposal`, `POST /setup/done`, `POST /setup/model`, `POST /setup/own`, `POST /setup/preview`, `POST /setup/read`, `PUT /setup/facts`, `PUT /setup/key`, `PUT /setup/profile` |
| `tracking.tsx` | `POST /followups/looked-over`, `POST /jobs/:id/contacts`, `POST /jobs/:id/messages`, `POST /jobs/:id/outreach/import`, `POST /jobs/:id/status`, `POST /jobs/:id/submitted/undo`, `POST /learn-edits/:id/undo`, `POST /learn-edits`, `POST /mail-receipts/:id/answer`, `POST /mail-receipts/:id/settle`, `POST /mail-receipts/:id/suggestion`, `POST /mail-receipts/scan`, `POST /today/hide`, `PUT /learn-edits`, `PUT /mail-receipts/mode`, `PUT /notifications`, `PUT /profile/blanks` |
| `workspace.tsx` | `POST /jobs/:id/reapply` |

## Addresses, shortcuts and choices that must keep working
- **Addresses:** `#today`, `#deck`, `#inbox`, `#all`, `#targets`, `#posts`, `#applications`, `#people`, `#startups`,
  `#answers`, `#rules`, `#outreach`, `#sources`, `#settings`, `#insights`, `#activity`, `#application/…`, `#review/…`, and
  the older `#saved`, `#tasks`, `#auto`.
- **Shortcuts:** Deck 1-5, A, S, L, U, R, Enter; job list J, K, Enter, A, S; Review resumes U, N, L and arrows; flip cards
  S and Enter; startup queue A, E, N, O, P, R, S, Y, arrows, Enter, Esc; `/` for the find box; ⌘K; S to save a letter.
- **Choices this browser remembers:** theme, US or India, List or Deck, compact rows, source filter, posted within, Pipeline
  view, bulk review.

## What goes away
Only copies: the Deck's own In progress list (Pipeline has it), the To decide page's links to Pipeline stages, and the
explaining paragraph under each tab (it becomes a `?`). Nothing else.

## Server addresses
296 addresses in 48 files, read from the code. All start with `/api/v1`.

| File | Addresses |
|---|---|
| `outreach.ts` | `GET /jobs/:id/outreach/templates`, `GET /outreach/for`, `GET /outreach/linkedin-limits`, `GET /outreach/templates`, `GET /outreach/winners`, `GET /people/links`, `GET /people`, `GET /targets`, `PATCH /contacts/:id`, `POST /contacts/:id/draft`, `POST /contacts/:id/reply-draft`, `POST /contacts/:id/reply`, `POST /jobs/:id/outreach/templates`, `POST /messages/:id/rewrite`, `POST /outreach/linkedin-draft`, `POST /outreach/linkedin-invite`, `POST /outreach/linkedin-reply`, `POST /outreach/linkedin-sent`, `POST /outreach/linkedin-thread`, `POST /people`, `POST /posts/:id/reply`, `POST /targets/:key/brief`, `POST /targets/:key/idea`, `POST /targets/:key/proof`, `PUT /messages/:id`, `PUT /outreach/linkedin-limits`, `PUT /targets` |
| `auto.ts` | `GET /auto/answers/candidates`, `GET /auto/trust`, `GET /auto`, `GET /jobs/:id/auto/packet`, `GET /jobs/:id/auto/run`, `GET /jobs/:id/company-limit`, `POST /auto/:id/press-code`, `POST /auto/:id/press`, `POST /auto/:id/ready`, `POST /auto/:id/report`, `POST /auto/:id/step`, `POST /auto/applied`, `POST /auto/next`, `POST /auto/trust/:site`, `POST /extension/claim/release`, `POST /extension/claim`, `POST /jobs/:id/auto/not-submitted`, `POST /jobs/:id/auto/packet`, `POST /jobs/:id/auto`, `POST /jobs/:id/company-limit`, `PUT /auto/answers`, `PUT /auto/settings` |
| `studio.ts` | `GET /artifacts/:sha/resume.pdf`, `GET /jobs/:id/draft-status`, `GET /jobs/:id/draft.pdf`, `GET /jobs/:id/draft`, `GET /jobs/:id/keywords`, `GET /jobs/:id/linked/:sha/resume.pdf`, `GET /jobs/:id/resume/receipt/:token`, `GET /jobs/:id/resume`, `GET /resume/mode`, `GET /resumes/queue`, `GET /rules`, `POST /jobs/:id/draft/preview`, `POST /jobs/:id/draft/regenerate`, `POST /jobs/:id/draft/rewrite-bullet`, `POST /jobs/:id/resume/check`, `POST /jobs/:id/resume/link`, `POST /jobs/:id/triage`, `POST /kb/skill`, `PUT /jobs/:id/draft`, `PUT /jobs/:id/keywords`, `PUT /jobs/:id/resume/mode`, `PUT /resume/mode` |
| `api.ts` | `GET /events`, `GET /export`, `GET /jobs/:id`, `GET /jobs`, `GET /sources`, `GET /stats`, `GET /system-status`, `PATCH /sources/:id`, `POST /extension/heartbeat`, `POST /imports/tsenta`, `POST /imports`, `POST /sources/:id/refresh`, `POST /sources/find`, `POST /sources/hn`, `POST /sources`, `PUT /jobs/:id/user-state` |
| `tracking.ts` | `DELETE /answers/:key`, `GET /answers`, `GET /applications`, `GET /counts`, `GET /jobs/:id/tracking`, `GET /today`, `POST /extension/linkedin-applied`, `POST /followups/:id`, `POST /followups/looked-over`, `POST /jobs/:id/contacts`, `POST /jobs/:id/messages`, `POST /jobs/:id/outreach/import`, `POST /jobs/:id/reapply`, `POST /jobs/:id/status`, `POST /jobs/:id/submitted`, `POST /messages/:id/state`, `POST /today/hide`, `PUT /answers` |
| `extension.ts` | `GET /extension/contact`, `GET /extension/jobs`, `GET /extension/match`, `GET /extension/token`, `GET /jobs/:id/profile`, `GET /profile/blanks`, `GET /support`, `POST /extension/answers`, `POST /extension/fill-log`, `POST /extension/fill-stop`, `POST /extension/form-sample`, `POST /extension/profile-log`, `POST /extension/resolve`, `POST /extension/snapshot`, `PUT /profile/blanks` |
| `cover.ts` | `GET /documents`, `GET /jobs/:id/cover.pdf`, `GET /jobs/:id/cover`, `GET /letter-bank`, `POST /jobs/:id/cover/approve`, `POST /jobs/:id/cover/bank`, `POST /jobs/:id/cover/draft`, `POST /letter-bank/approve`, `POST /letter-bank/draft`, `PUT /jobs/:id/cover`, `PUT /letter-bank` |
| `startups.ts` | `GET /startups/formd`, `GET /startups/resume-bank`, `GET /startups/summary`, `GET /startups`, `POST /startups/:key/pick`, `POST /startups/:key/skip`, `POST /startups/prepare`, `PUT /startups/formd`, `PUT /startups/resume-bank`, `PUT /startups/settings` |
| `insights.ts` | `GET /insights/fills`, `GET /insights/forms`, `GET /insights/rules`, `GET /insights`, `GET /jobs/:id/interview/:note.ics`, `GET /jobs/:id/interview`, `GET /odds`, `GET /review`, `POST /jobs/:id/interview/notes` |
| `forms.ts` | `GET /jobs/:id/application`, `GET /needs`, `POST /jobs/:id/answers/conflict-ok`, `POST /jobs/:id/application/draft`, `POST /jobs/:id/application/suggest`, `POST /needs/answer`, `POST /needs/ok`, `POST /needs/sweep`, `PUT /jobs/:id/answers` |
| `startup-prep.ts` | `GET /startups/:key/prep`, `GET /startups/after-apply/:jobId`, `GET /startups/for-page`, `GET /startups/hunter-auto`, `GET /startups/reply-kit`, `POST /startups/:key/referral`, `POST /startups/capture`, `PUT /startups/hunter-auto`, `PUT /startups/reply-kit` |
| `sending.ts` | `GET /messages/:id/approve-send`, `GET /sending`, `GET /sends/outbox`, `POST /messages/:id/approve-send`, `POST /sends/:id/cancel`, `POST /sends/:id/not-sent`, `PUT /sending` |
| `accounts.ts` | `GET /accounts`, `GET /extension/account`, `POST /extension/account/code/used`, `POST /extension/account/code`, `POST /extension/account/event`, `POST /extension/account/intent`, `POST /extension/account/link-check`, `POST /extension/account/login` |
| `mail.ts` | `GET /mail-receipts`, `POST /jobs/:id/submitted/undo`, `POST /mail-receipts/:id/answer`, `POST /mail-receipts/:id/settle`, `POST /mail-receipts/:id/suggestion`, `POST /mail-receipts/scan`, `PUT /mail-receipts/mode` |
| `posts.ts` | `GET /posts/leads`, `GET /posts`, `POST /posts/capture`, `POST /posts/sort`, `PUT /posts/searches`, `PUT /posts/status` |
| `models.ts` | `GET /model-proxy/api/tags`, `GET /models/calls/:id`, `GET /models`, `POST /model-proxy/api/chat`, `POST /models/bench`, `PUT /models` |
| `tasks.ts` | `GET /activity`, `GET /imports/failed`, `GET /tasks/:id`, `GET /tasks`, `POST /imports/failed`, `POST /tasks/:id/:action` |
| `resume-batch.ts` | `GET /resumes/batch`, `GET /resumes/bulk`, `POST /resumes/batch/:id/retry`, `POST /resumes/batch`, `POST /resumes/wordings` |
| `recipe-study.ts` | `GET /recipes/proposals`, `GET /recipes/snapshots`, `POST /recipes/proposals/:file/approve`, `POST /recipes/proposals/:file/reject`, `POST /recipes/study` |
| `deck.ts` | `GET /deck/progress`, `GET /deck/settings`, `GET /deck`, `POST /deck/:jobId`, `PUT /deck/settings` |
| `send-rule.ts` | `GET /send-rule/going-out`, `GET /send-rule`, `POST /send-rule/sample/:id`, `PUT /send-rule` |
| `learn.ts` | `GET /learn-edits`, `POST /learn-edits/:id/undo`, `POST /learn-edits`, `PUT /learn-edits` |
| `duplicates.ts` | `GET /duplicates/history/:id`, `GET /duplicates`, `GET /jobs/:id/duplicates`, `POST /duplicates/resolve` |
| `briefs.ts` | `GET /jobs/:id/brief`, `POST /jobs/:id/brief`, `PUT /jobs/:id/brief` |
| `prepare.ts` | `GET /prepare/:batch`, `GET /prepare/latest`, `POST /prepare` |
| `bluesky.ts` | `GET /bluesky`, `POST /bluesky/run`, `PUT /bluesky` |
| `flip.ts` | `GET /flip`, `POST /flip/:id/approve`, `POST /flip/:id/forget/:approvalId` |
| `recipes.ts` | `GET /recipes`, `POST /recipes/:id/plan`, `PUT /recipes/enabled` |
| `requirements.ts` | `GET /jobs/:id/meaning`, `GET /jobs/:id/requirements`, `PUT /jobs/:id/requirements/:key` |
| `leads.ts` | `GET /sponsors/leads`, `POST /sponsors/leads/:key/dismiss`, `POST /sponsors/leads/:key/follow` |
| `navigate.ts` | `GET /navigate/memory`, `POST /navigate/memory/:host`, `POST /navigate` |
| `apify.ts` | `GET /apify`, `POST /apify/run`, `PUT /apify` |
| `resolve.ts` | `GET /employer-links`, `GET /jobs/:id/same-opening`, `POST /jobs/:id/employer-posting` |
| `startup-insights.ts` | `GET /startups/insights`, `GET /startups/tune`, `POST /startups/tune` |
| `samples.ts` | `GET /samples`, `POST /samples/:id` |
| `yield.ts` | `GET /sources/yield`, `POST /sources/:id/keep` |
| `notify.ts` | `GET /notifications`, `PUT /notifications` |
| `own-imports.ts` | `GET /imports/yours/:taskId`, `GET /imports/yours` |
| `lanes.ts` | `GET /lanes`, `PUT /lanes` |
| `flow.ts` | `GET /insights/flow`, `GET /insights/daily` (Settings → Auto-apply; Today's one line) |
| `run-insights.ts` | `GET /insights/runs` (Settings → Auto-apply, How Fill is doing), `GET` and `POST /jobs/:id/field-review` (the job page, under its run) |
| `runner.ts` | `GET /auto/runner`, `GET /jobs/:id/auto/shot` |
| `finder.ts` | `POST /contacts/:id/find-email` |
| `search.ts` | `GET /search` |
| `judge.ts` | `POST /jobs/:id/judge` |
| `fill-help.ts` | `GET /jobs/:id/fill-help` |
| `sponsors.ts` | `GET /jobs/:id/sponsorship` |
| `timeline.ts` | `GET /jobs/:id/timeline` |
| `research-export.ts` | `GET /export/research` (Settings → Reports) |
| `freshness.ts` | `GET /jobs/:id/freshness` |
