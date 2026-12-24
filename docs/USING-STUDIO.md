# Using JobSearch Studio

**Early preview.** The first time you open Studio, its [setup page](#2-fill-in-the-setup-page) takes you through what it needs.

[From a job to an application](#from-a-job-to-an-application) · [Screens](#screens) · [Set up](#set-up) · [Back up](#back-up-and-restore)

## From a job to an application

1. **Find a job.** Press **Import a job** and paste its link, or follow an employer's board under **Settings → Sources**.
2. **Check the fit.** Open the job. **Fit** compares each requirement with your facts. A gap stays a gap: add a fact only if you did the work.
3. **Get a résumé.** Press **Apply** on the job, or **Write a résumé anyway** if the fit check says SKIP. Read the PDF, not only the text, then approve it. If you edit it later, it is checked again.
4. **Fill the form.** Open the application in Chrome and press **Fill this form** in the side panel. Studio attaches the approved résumé, fills what it knows and lists what it doesn't.
5. **Check and submit.** Read every field on the page. Then press the site's own Submit button.
6. **Keep track.** On the confirmation page, press **Save this confirmation page**. When an employer replies, change the stage on the job yourself.

If a site asks you to sign in or make an account, do that on the page, then press Fill again. If it shows a CAPTCHA, solve it yourself.

## Screens

| Open | To |
| --- | --- |
| **Today** | See what needs you: open questions, résumés to approve, forms ready to submit |
| **Jobs** | Decide which jobs to go for, as a list or five at a time (**Deck**) |
| **Pipeline** | See every application by stage, and answer a question once for all of them |
| **People** | Keep notes on people you talk to and when to follow up |
| **Settings** | Change your profile, saved answers, job sources, AI models and Auto-apply |

**Deck keys:** `1`–`5` select · `A` apply · `S` skip · `L` later · `U` undo · `R` review. **Lists:** `J` and `K` move, `Enter` opens, `Esc` goes back.

### Auto-apply: Off or Trial

**Trial** opens a job's form, fills it and stops. It never presses Submit. The employer's site may still receive what is typed. Choose **Off** if you don't want that. This version has no automatic submission.

### How far a résumé may be reworded

- **Truthful** uses the wording you approved.
- **Balanced** and **Aggressive** let the AI model reword bullets toward the posting.

All three pass the same check: a bullet can't have a number, tool or name its fact doesn't have. The model can still leave out something important, so read the result. See the [résumé rules](../resume/kb/RULES.md).

### Sensitive answers

Work authorization, sponsorship, demographics and salary are never guessed. Studio asks on the form. To stop being asked, tick the answer under **Settings → Auto-apply → Sensitive answers Studio may fill without asking**.

## Set up

### 1. Install

[The install guide](INSTALL.md) has a picture for each step, and how to update and uninstall. Studio opens at [127.0.0.1:4328](http://127.0.0.1:4328), only on your own Mac.

The commands on this page are optional. To use them after the installer, open Terminal and paste these first:

```sh
cd ~/JobSearchStudio/app
export PATH="$HOME/JobSearchStudio/tools/env/bin:$PATH"
```

`npm run doctor` says what is missing or not working.

### 2. Fill in the setup page

It opens by itself while Studio is empty, and stays under **Settings → Setup**. Do the steps in any order; each one is saved on your Mac and can be changed later.

| Step | What it does |
| --- | --- |
| **AI model** | Checks this Mac's memory and suggests a free model on your Mac or an online one. You can skip it |
| **Your résumé** | Reads a PDF, Word or RTF file, or pasted text, on your Mac. It copies your lines and never rewrites them. Add several if you have them |
| **Check the facts** | Every job, project and bullet, to fix, untick or add to. **Nothing is used until you press "These are true"** |
| **Stronger facts** | Optional: what was wrong before, what you did yourself, how you knew it worked |
| **About you** | Contact details, education, start date, relocation, salary. Filled from your résumé where it can be |
| **Sensitive answers** | Work authorization, sponsorship, demographics. Never read from your résumé; leave any blank |
| **Jobs you want** | Kinds of work, countries, years of experience |
| **Résumé look** | A sample of each look made from your facts, or **your own PDF exactly as it is** |
| **Chrome** | How to add the extension, with a tick once it is connected |
| **Practice** | What Studio would put on a made-up form, and what it would leave for you |

A résumé with two columns, or headings that are pictures, may be read wrongly. Fix the boxes, or paste the text instead. Studio has no place for awards, publications or languages yet; it names the ones it left out.

**Your own PDF.** Studio sends it to every job unchanged, so it no longer picks bullets for each posting. You still approve it for each job.

### 3. Connect Chrome

The setup page's **Chrome** step shows the folder and the code to paste. [With pictures](INSTALL.md#3-connect-chrome).

### Use your own history: the files

The setup page writes these files. You can edit them by hand instead, or as well: all of them are in `data/kb`, which git ignores.

1. If you installed the sample, move `data/kb` somewhere else. Studio then starts empty.
2. Use the setup page, or copy `tests/fixtures/people/veteran` (jobs only) or `tests/fixtures/kb` (jobs, projects and a paper) to `data/kb`, and replace **every** made-up detail with yours: one file per job or project in `entries/`; your degrees, certificates and the order of your jobs in `entries/_shared.json`; your contact details in `profile.json`.
3. Run `npm run kb`. It names any line a résumé can't use, and why.

You don't need projects, a paper or more than one job. A short history makes a short page.

In `profile.json`, these decide which jobs fit you. One you leave out never counts against a job; Studio says what to check instead.

| Setting | What it means |
| --- | --- |
| `workAuthorization.sponsorshipNowOrFuture` | `"Yes"` skips jobs that say they don't sponsor visas |
| `jobSearch.usPerson` | `"citizen"`, `"permanent resident"` or `"no"`, for jobs that require one |
| `jobSearch.clearance` | Whether you hold a security clearance |
| `jobSearch.years` | Years of work that count for the jobs you want, if not all of them do |
| `jobSearch.countries` | Where you're looking, such as `["US"]` |

`resume.template` picks the page: `classic` (the default), `roomy` (larger, for a short history) or `compact` (every bullet on one line). To use your own LaTeX, put it in `data/kb/template.tex`, with `%%HEADER%%` and `%%SECTIONS%%` where your details go.

### Start at login (optional)

The installer sets this up. From the code, `npm run service install` starts Studio when you log in. `npm run service status` and `npm run service uninstall` do what they say. Its log is `data/studio.log`.

## Back up and restore

Studio makes a backup a day in `data/backups`. To make one now, or to check one into an empty folder:

```sh
npm run backup
npm run restore -- "/path/to/backup" "/path/to/new-empty-folder"
```

Restore never writes over your data. Stop Studio, look at the restored folder, then copy `data/` and `artifacts/` back together.

## Check a change you made

```sh
npx playwright install chromium
npm run check
npm test
```

If SQLite reports a Node version mismatch, run `PATH="$PWD/node_modules/node/bin:$PATH" npm rebuild better-sqlite3`.
