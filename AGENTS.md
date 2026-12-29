# Rules for contributors and coding agents

How it works: [docs/SYSTEM.md](docs/SYSTEM.md). How it's used: [docs/USING-STUDIO.md](docs/USING-STUDIO.md).

## Before a change is done

- `npm run check` after an edit (types, build, every dashboard page on a made-up Studio), then `npm test` before a
  commit. Tests use the sample person in `tests/fixtures/kb`; one test run at a time on a Mac.
- One test file: `npm test -- tests/integration/<name>.test.ts`.
- A control moved on purpose: `npm run pages -- --accept`. A new part or action goes in
  [docs/FEATURE-MAP.md](docs/FEATURE-MAP.md).
- A change under `extension/`: raise `version` in `extension/manifest.json`.
- `install.sh` is what people who don't code run, and `docs/INSTALL.md` shows them how: a change to one checks the other.
  GitHub runs the whole install on fresh Macs (`.github/workflows/install.yml`).
- Every change that isn't trivial comes with one test in `tests/integration/`.
- Never commit a real person's details: names, contacts, employers, résumés, saved employer pages. Use made-up ones.

## Never break these

- **A résumé, letter or answer says only what an approved fact supports.** No invented numbers, tools, results,
  leadership or sole authorship. Personal, course, volunteer, pilot and test work always says so.
- **Sensitive answers are never guessed**: work authorization, sponsorship, immigration history, citizenship,
  demographics, salary. Each needs the person's OK, on the form or as a standing approval.
- **Nothing submits or sends by itself** in this version. The parts left out are listed in `apps/server/src/beta.ts`;
  don't turn one on without an issue that agrees it. No test may press Submit or Send on a real site.
- **Never solve or get around a CAPTCHA**, and never tick a terms, consent or arbitration box that states a fact.
- **A site's refusal is respected** (429, 503, a block): wait as long as it asks, or leave it. No scraping behind a
  login, and no profiles or people lists.
- **Secrets live only in the macOS Keychain**, never in files, the database or logs.
- A known mismatch between the page and the chosen job stops a Fill.
- Never infer anyone's pronouns.
- A new check warns. It stops a job only when it guards something untrue, secrets, money, security, or a Submit or
  Send that can't be undone. Each stop has an entry in `apps/server/src/rules.ts`.

## Code

- An application's stage and next step come only from `tabOf` (`pipeline.ts`) and `applicationStates`.
- Dashboard screens use the shared pieces (`apps/web/src/pieces.tsx`) and the sizes at the top of `style.css`. A button is green for the
  one main thing to do, else grey: a colour means a job's stage only. Dates come from `dates.ts`. `shared-pieces.test.ts`
  lists the screens still building their own switch or tabs; that list only gets shorter.
- Reuse what is there before writing a copy: `norm` and `pickOption` (`answers.ts`), `samePosting`
  (`posting-match.ts`).
- Comments say why, in plain words.
- A person's own files are in `data/kb` (`resume/kb/where.js`; tests use `tests/fixtures`). Edit `entries/*.json` there, then
  `npm run kb`. Never edit `facts.json` itself.
- Nothing about one person goes in the code: a job, a school, a visa, a level or a place comes from `data/kb`, and
  `anyone.test.ts` must pass for all three made-up people.
