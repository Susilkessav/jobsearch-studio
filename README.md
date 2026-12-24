# ![JobSearch Studio](docs/images/banner.svg)

A job search workspace that runs on your own Mac. It finds jobs, writes a résumé for each one from facts you approved, fills the application form in Chrome, and keeps track of what happened. You read every form and press Submit yourself.

> **Early preview. Not ready for everyday use.** A setup page now takes you from your own résumé to a checked one without editing files. Installing Studio still takes a few Terminal commands; an installer for people who don't code is the next thing being built. It has mostly been tested with made-up people, so read every page before you send it.

## Who it's for

- People looking for **software, data and AI jobs in the US**. The skill list and role guides cover only those fields.
- A **Mac**. Studio uses the Mac's Keychain, notifications and start-at-login.

It can't promise interviews. It saves typing and keeps your applications honest and in order.

## What it does

| Step | What happens |
| --- | --- |
| **Find** | Public new-graduate lists are read for you. Follow employers' job boards, paste a link, or import a posting. Duplicates of the same opening are merged. |
| **Decide** | A fit check compares the posting with your facts and says apply, find a referral first, or skip, with its reasons. |
| **Write** | A one-page résumé made from your facts. Every bullet is tied to a fact: a number, tool or name the fact doesn't have fails the check. |
| **Fill** | The Chrome side panel fills the form from your saved answers and attaches the approved résumé. Questions it can't answer are asked once and remembered. |
| **Track** | Pipeline shows each application's stage. Interview prep helps you practice. |

Sensitive answers (work authorization, sponsorship, demographics) are never guessed. Each one needs your OK.

<details>
<summary><strong>See it work</strong> (made-up people, employers and forms)</summary>

From a job to a filled form:

![A made-up person finds a role, approves a résumé, fills an application and sees it in Pipeline](docs/images/workflow.gif)

Trial fills the form and stops before Submit:

![A form filled in Trial, with a record that Submit was never pressed](docs/images/auto-apply-trial.gif)

![Five jobs to compare, with the skills each asks for](docs/images/job-deck.png)

![The résumé editor: source on the left, checked PDF on the right](docs/images/resume-editor.png)

![Pipeline, with applications by stage](docs/images/pipeline.png)

![Interview practice with likely questions and feedback](docs/images/interview-prep.gif)

The pictures were taken before this preview, so a few show buttons it leaves out.

</details>

## What this version leaves out

| Left out | Why |
| --- | --- |
| Submitting by itself | A wrong answer sent in your name can't be taken back |
| Anything on LinkedIn | LinkedIn doesn't allow extensions that change its pages; you could lose your account |
| Reading or sending Gmail | Google has to review apps that do this first |
| Making accounts on job sites | Too much to trust to a first version |
| Startup outreach | It depends on the parts above |

Some of that code is still in the repository, switched off in [one place](apps/server/src/beta.ts): the server refuses it.

## Where your data goes

Everything is kept on your Mac, and Studio answers only to your own computer. It leaves your Mac when:

- **You fill a form.** The employer's site may receive what is typed before you press Submit.
- **Studio looks for jobs.** It starts by itself: it reads public new-graduate job lists on GitHub, then the job boards of employers it finds there. Those sites see an ordinary request.
- **You choose an online AI model.** It then receives the text you ask it to work on, including parts of your résumé. The default model runs on your Mac.

Your facts, your answers and everything Studio makes are in `data/`. Git ignores that folder; keep it that way.

## Start

You need [Homebrew](https://brew.sh), Chrome and Node 24. The local AI model is a 9 GB download and is optional: without it, résumés use the facts' own wording.

```sh
brew install node@24 tectonic poppler
npm ci
npm run build
npm run up
```

Then open [127.0.0.1:4328](http://127.0.0.1:4328). The setup page reads your résumé (PDF, Word or pasted text), lets you check every line, asks what forms ask, and shows a sample résumé made from your facts. You can also keep your own PDF exactly as it is. For AI rewording: `brew install ollama`, `brew services start ollama`, `ollama pull qwen3:14b`.

**Only want to look around?** Run `npm run sample` before `npm run up`. It puts Jane Doe, who doesn't exist, in `data/kb`, the folder for your own facts. **Never send an application with the sample's facts.**

## More

[User guide](docs/USING-STUDIO.md) · [How it works](docs/SYSTEM.md) · [Rules for contributors and coding agents](AGENTS.md)

## License

[AGPL-3.0](LICENSE). You can use, change and share it. If you run a changed version as a service for other people, you must share your changes too. It comes with no warranty.
