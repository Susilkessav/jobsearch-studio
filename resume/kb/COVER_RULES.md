# Cover letter rules

Every rule has an id. **Checked** rules are enforced by `checkLetter()` in `apps/server/src/cover.ts` on every save, and each problem prints with its id (`✗ [C-01] …` blocks approval, `! [C-14] …` is a warning). **Template** rules are built into the PDF layout, so the letter can't break them. **Judgment** rules can't be checked by a script: the drafter is told to follow them, and you check them on the review page. `tests/integration/cover.test.ts` has a failing case for every checked rule, and it fails if a checked rule here has no case.

The drafter (`draftLetter()`) is given every checked and judgment rule below as its instructions. A draft that breaks any of them is rewritten once, with the broken rules named.

## Background: how cover letters get read (context, not rules)

1. **Tailored letters get interviews; generic ones barely beat none.** In ResumeGo's field experiment (7,287 applications, 2019–2020), applications with a letter tailored to the job got about 53% more callbacks than applications with no letter. Secondary reports give the rates as 16.4% tailored, 12.5% generic and 10.7% none; the study page shows them only in charts. In its survey of 236 hiring professionals, 81% valued tailored letters significantly over generic ones. Tailoring is the whole point; a well-written generic letter is close to worthless.
2. **They're read fast, and length decides whether they're read.** Coaches quoted by UVA Economics want a letter "comfortably read in less than a minute". In ResumeLab's survey of 205 HR professionals, 40% preferred under half a page and 42% half a page to a page; only 18% wanted more. The consensus is 3–5 paragraphs and under 400 words.
3. **The letter isn't the resume in paragraphs.** MIT CAPD and Ask a Manager agree: pick a few experiences and add what the resume can't say (why this team, the decision behind a result, how you work), and tie each one back to the role.
4. **Generic wording reads as machine-written, and that costs you.** In TopResume's 2025 survey of 600 hiring managers, about 1 in 5 would reject a candidate whose letter they believed was AI-generated. Generic content, not AI help itself, is what gets flagged. The truth rules keep every claim yours; the wording rules keep it from reading like a template.
5. **The salutation matters less than people think.** Use the hiring manager's name when you know it. Otherwise "Dear Hiring Manager" is the most accepted fallback, preferred by 40% of employers in the Saddleback College survey (as reported secondhand). Never use "To Whom It May Concern" or "Dear Sir or Madam".
6. **Format like a business letter:** one page, 10–12 pt, your contact details, and the posting's reference number when it has one (MIT CAPD).

Sources: [ResumeGo, "Cover Letters: Just How Important Are They?"](https://resumego.net/research/cover-letters) · [MIT CAPD, "How to write an effective cover letter"](https://capd.mit.edu/resources/how-to-write-an-effective-cover-letter/) · [UVA Economics, "What's the ideal length for a cover letter?"](https://economics.virginia.edu/whats-ideal-length-cover-letter-plus-tips-get-yours-there) · [Ask a Manager](https://askamanager.org/2013/12/something-your-cover-letter-does-not-need-to-do.html) · [TopResume, AI in hiring survey (2025)](https://topresume.com/career-advice/ai-in-hiring-survey) · [AACSB, salutation survey](https://www.aacsb.edu/insights/articles/2020/05/getting-hiring-managers-attention-to-whom-it-may-concern). Survey numbers on vendor sites vary widely; the ones above are the primary or best-documented figures.

## T: Truth (non-negotiable)

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| C-01 | Every number comes from your KB (facts, profile, dossier) or the job description | checkLetter | fail |
| C-02 | Every skill named is backed by a fact or listed in `skills_only`; never a skill you have no exposure to | checkLetter | fail |
| C-03 | Work is credited to where it happened: a personal project is never described as done at an employer, and naming a volunteer role says it is volunteer work | checkLetter | fail |
| C-28 | Each claim about your work must match a supporting fact; keep the recorded result and method, and remove unsupported additions | checkLetter | fail |
| C-04 | Never mention visa, sponsorship, citizenship or work authorization (your resume never volunteers it) | checkLetter | fail |
| C-05 | No overclaiming words (extensively, expert, mastered, deep expertise, seasoned…), and never call an employer's work "another project": say where it happened and what came of it | checkLetter | fail |
| C-29 | Anything said about the company comes only from the job description | judgment | |

## F: Fit (tailoring is what gets the callback)

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| C-06 | The opening paragraph names the company | checkLetter | warn |
| C-07 | The letter uses at least 3 of the job description's top terms that your facts back (fewer when fewer are backed) | checkLetter | warn |
| C-08 | When the posting tells you what to put in the cover letter ("In your cover letter, tell us…"), the letter answers it | checkLetter (shows the request) | warn |
| C-09 | Lead with the fact that best answers the job's top requirement, with its number | judgment | |
| C-10 | Say what the resume can't: why this team or product, the decision behind a result, how you work. Don't retell the resume | judgment (C-15 catches copied bullets) | |

## S: Structure and length

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| C-11 | 3 to 5 paragraphs, separated by blank lines | checkLetter | warn |
| C-12 | 200 to 380 words; over 450 can't be read in a minute | checkLetter | warn |
| C-13 | The PDF is one page | approve (pdfinfo) | fail |
| C-14 | At least 2 concrete results with numbers | checkLetter | warn |
| C-15 | Not the resume in paragraphs: at most 2 sentences repeat a resume bullet or fact nearly word for word | checkLetter | warn |
| C-16 | The closing asks for a conversation or next step and thanks the reader | checkLetter | warn |
| C-17 | Sentences stay under 40 words; a paragraph stays under 120 | checkLetter | warn |

## W: Wording

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| C-18 | Never open with "I am writing to…", "I am applying…", "My name is…" or "To whom it may concern" | checkLetter | warn |
| C-19 | No stock phrases or buzzwords (passionate, excited, leverage, align, cutting-edge, seamless, robust, journey…) and no em dashes | checkLetter | warn |
| C-20 | No hedges or filler ("I think", "I feel", "I believe", "I am confident", "I would love to") | checkLetter | warn |
| C-21 | About what you'll do for them, not what the job does for you ("opportunity to grow", "help me learn", "gain experience") | checkLetter | warn |
| C-22 | No template linking lines ("This shows…", "This demonstrates…", "These efforts directly address…") | checkLetter | warn |
| C-23 | Plain words, first person, contractions fine: one engineer writing to another | judgment | |

## L: Layout (built into the template)

| ID | Rule | Checked by | Level |
| --- | --- | --- | --- |
| C-24 | Same name and contact header as the resume; 11 pt body | template | |
| C-25 | "Dear <name>," when a hiring-manager contact is saved for the job, else "Dear Hiring Manager," | template | |
| C-26 | A "Re:" line with the job title, and the posting's requisition number when it has one | template | |
| C-27 | Date, company line, and a "Sincerely," sign-off with your full name | template | |
