# Contributing

Bug reports from people who don't code are as welcome as code.

**Report a problem:** [open an issue](https://github.com/Susilkessav/jobsearch-studio/issues). Say what you did, what you expected and what happened. Everyone can read issues: never post a real résumé, answers, or a screenshot with your details. The made-up people in `tests/fixtures` are good stand-ins.

**A security problem:** open an issue that says only that you found one, with no details, and we'll arrange a private way to send them.

**Change the code:** open an issue first for anything bigger than a fix. Then:

```sh
brew install node@24 tectonic poppler
export PATH="$(brew --prefix node@24)/bin:$PATH"
npm ci
npx playwright install chromium
npm run sample   # a made-up person, so you never test with your own data
npm run build
npm run up
```

If the installer's copy is running, stop it first: both use the same address.

[AGENTS.md](AGENTS.md) has the rules for people and coding agents alike. The ones that matter most: a résumé says only what a saved fact supports, sensitive answers are never guessed, nothing submits by itself, and no real person's details are ever committed. `npm run check` and `npm test` must pass.

Your contribution is under the project's license, [AGPL-3.0](LICENSE).
