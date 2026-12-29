# ![JobSearch Studio](docs/images/banner.svg)

A job search workspace that runs on your own Mac. It finds jobs, writes a résumé for each one from facts you approved, fills the application form in Chrome, and keeps track of what happened. You read every form and press Submit yourself.

> **Early preview.** It has mostly been tested with made-up people, so read every page before you send it. If something breaks or confuses you, [tell us](https://github.com/Susilkessav/jobsearch-studio/issues).

[Try the demo](#try-the-demo) · [Install](#install) · [Features](#features) · [Privacy](docs/PRIVACY.md) · [Contribute](CONTRIBUTING.md)

## Try the demo

**[Open the interactive tour](docs/tour/index.html)** using GitHub’s **Download raw file** button. Open the HTML file in your browser. No installation or account required. For the recordings, download the repository ZIP and open the same file in the extracted folder.

Pick a role for Avery at Juniper Labs. Try adding an unsupported claim, resolve a missing answer and decide whether an invitation should move the application to Interviewing. Both paths use fictional data and reset on reload.

Explore five more examples below the application. Review imported facts, switch off Trial, update a stage, prioritize a question or compare sources.

<details>
<summary><strong>What happens when a required answer is missing?</strong></summary>

Studio pauses the run. Review the question and the exact wording in the packet. Sensitive answers need approval. Even after every field is ready, Trial stops before submission.

</details>

### Dashboard recordings

Silent Playwright recordings from the current public preview with fictional jobs and profiles. Select a recording to open the MP4.

[![Today in JobSearch Studio](docs/tour/today.png)](docs/tour/discovery.mp4)

[Today, job lists and Deck](docs/tour/discovery.mp4) · [Fit and résumé review](docs/tour/resume.mp4) · [Questions and application review](docs/tour/packet.mp4) · [Pipeline by stage](docs/tour/pipeline.mp4) · [Setup and profile](docs/tour/setup.mp4) · [Interview preparation and reports](docs/tour/interviews.mp4)

## Install

You don't need to code. Open **Terminal** (`⌘ Space`, type `Terminal`), paste this line and press Return:

```sh
curl -fsSL https://raw.githubusercontent.com/Susilkessav/jobsearch-studio/main/install.sh | bash
```

It takes a few minutes, asks for no password, and opens a setup page that starts from your own résumé. **[The guide with pictures](docs/INSTALL.md)** shows every step, how to update or uninstall, and what to do if it fails.

## Who it's for

- People looking for **software, data and AI jobs in the US**. The skill list and role guides cover only those fields.
- A **Mac** with macOS 13.5 or newer. Studio uses the Mac's Keychain, notifications and start-at-login.


## Features

| Step | What happens |
| --- | --- |
| **Find** | Public new-graduate lists are read for you. Follow employers' job boards, paste a link, or import a posting. Duplicates of the same opening are merged. |
| **Decide** | A fit check compares the posting with your facts and says apply, find a referral first, or skip, with its reasons. |
| **Write** | A one-page résumé made from your facts. Every bullet is tied to a fact: a number, tool or name the fact doesn't have fails the check. |
| **Fill** | The Chrome side panel fills the form from your saved answers and attaches the approved résumé. Questions it can't answer are asked once and remembered. |
| **Track** | Pipeline shows each application's stage. Interview prep helps you practice. |

Sensitive answers (work authorization, sponsorship, demographics) are never guessed. Each one needs your OK.

[Feature guide](docs/FEATURES.md) · [Dashboard inventory](docs/FEATURE-MAP.md)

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

Everything is kept on your Mac. There is no account and no Studio server. Something leaves your Mac when you fill an employer's form, when Studio looks for public job postings (it starts doing that by itself), and if you choose an online AI model. [The privacy page](docs/PRIVACY.md) lists who receives what.

## More

[Install guide](docs/INSTALL.md) · [User guide](docs/USING-STUDIO.md) · [Privacy](docs/PRIVACY.md) · [How it works](docs/SYSTEM.md) · [Contribute or run it from the code](CONTRIBUTING.md)

## License

[AGPL-3.0](LICENSE). You can use, change and share it. If you run a changed version as a service for other people, you must share your changes too. It comes with no warranty.
