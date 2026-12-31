# Privacy

Studio runs on your Mac. There is no Studio account, no Studio server and no tracking. The people who make it never receive anything about you.

## What stays on your Mac

Your résumé, facts, answers, applications and everything Studio makes are in `data` and `artifacts` in Studio's folder (`~/JobSearchStudio/app` if you used the installer). Studio's page answers only to your own computer. Keys are kept in the Mac's Keychain.

These files aren't encrypted by Studio. Anyone who can log in to your Mac account can read them. FileVault, in System Settings → Privacy & Security, protects them if the Mac is lost.

## What leaves your Mac, and when

| When | Who receives it | What |
| --- | --- | --- |
| **You press Fill**, or turn on Trial | The employer's application site | What is typed into the form and the résumé attached. Many sites save it before you press Submit |
| **Studio looks for jobs.** It does this by itself | GitHub, for public lists of new-graduate jobs, and the job boards those lists or you name (such as Greenhouse, Lever, Ashby and SmartRecruiters) | An ordinary request for a page. Nothing about you, but they see your internet address, as any site does |
| **Studio looks up an employer** | Wikidata, and the employer's own site | The employer's name |
| **You choose an online AI model** | Pollinations, and the company that runs the model you pick | The text for the tasks you allowed. For letters and answers that can include parts of your résumé |
| **You use a model on this Mac** | Nobody | |
| **You install or update** | GitHub, npm, conda-forge, Microsoft (the browser Studio uses to read forms) and the site that hosts the résumé fonts | An ordinary download |

You can pause any job board in **Settings → Sources**. The public lists are read hourly from 7 AM to 11 PM while Studio runs.

## The Chrome extension

It works with Studio on your own Mac and sends nothing anywhere else. On job sites it can read the page and fill in forms. "Allow auto-apply on job sites" lets it do that on other sites too; you can leave it off and allow one site at a time.

## Taking a copy

**Settings → Reports → Download my data** saves one file on this Mac with your work history, what you did each day, your applications and your results. Studio sends it nowhere. It leaves out your phone, email, street address, work authorization, salary, demographic answers, saved form answers, messages and the names of people you wrote to. It does name the companies and roles you applied to, so look it over before you share it.

## Deleting it

**Uninstall Studio** removes everything if you type `DELETE`: your data, backups, the copy kept from before the last update, and saved keys. What you already sent to an employer stays with them.

## This early version doesn't

Read or send email, touch LinkedIn, make accounts on job sites, or submit anything by itself. The server refuses those parts ([beta.ts](../apps/server/src/beta.ts)).
