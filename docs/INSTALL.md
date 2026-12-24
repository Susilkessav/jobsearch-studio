# Install JobSearch Studio

You need a Mac with macOS 13.5 or newer, Google Chrome and 5 GB of free space. You don't need to know how to code, and it doesn't ask for your Mac's password.

[Install](#1-install) · [Set up](#2-tell-it-about-you) · [Connect Chrome](#3-connect-chrome) · [First application](#4-your-first-application) · [Update](#update) · [Uninstall](#uninstall) · [If something goes wrong](#if-something-goes-wrong)

## 1. Install

1. Open **Terminal**: press `⌘ Space`, type `Terminal` and press Return. A window with text opens.
2. Copy this whole line, paste it into that window with `⌘ V`, and press Return:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/Susilkessav/jobsearch-studio/main/install.sh | bash
   ```

   Your Mac may ask whether you trust what you paste. This line downloads and runs [this script](../install.sh). Never paste a line from someone you don't trust.
3. Wait a few minutes. It says **Done** and opens Studio in your browser.

![Terminal, with the line pasted and the four steps finished](images/start/terminal.png)

Your Mac may say that a background item called "node" was added. That is Studio, starting by itself when you log in.

**To open Studio later**, go to [127.0.0.1:4328](http://127.0.0.1:4328) in your browser and bookmark it. That address works only on your own Mac. Or open the **JobSearchStudio** folder in your home folder (in Finder: Go → Home) and double-click **Open Studio**.

## 2. Tell it about you

The setup page opens by itself. Do the steps in any order; you can stop and come back under **Settings → Setup**.

**AI model.** Optional. Press **Continue without AI** if you're not sure. Résumés work without it.

![The setup page, on its first step](images/start/setup-open.png)

**Your résumé.** Drop in a PDF or Word file, or paste the text. It is read on your Mac.

![Adding a résumé](images/start/setup-resume.png)

**Check the facts.** Read every line. Fix what was read wrongly, untick what isn't quite true, then press **These are true: save them**. Studio writes only from what you save here.

![Checking what was read from a made-up person's résumé](images/start/setup-facts.png)

**About you, Sensitive answers, Jobs you want.** What forms ask. Leave anything blank and Studio asks you when a form does.

![Sensitive answers, which can all stay blank](images/start/setup-sensitive.png)

**Résumé look.** Press **See it with my facts**, then **Use** on the one you like. Or choose your own PDF, and it goes to every job unchanged.

![A sample résumé that passed every check](images/start/setup-look.png)

## 3. Connect Chrome

Do this in **Google Chrome**. The **Chrome** step of the setup page shows your own folder and code, each with a Copy button.

![The Chrome step, with the folder and the code to copy](images/start/setup-chrome.png)

1. Type `chrome://extensions` in Chrome's address bar and press Return. Turn on **Developer mode**, at the top right.
2. Press **Load unpacked**. In the window that opens, press `⌘ Shift G`, paste the folder, press Return, then press **Select**.

   ![Chrome's extensions page: Developer mode at the top right, Load unpacked at the top left](images/start/chrome-extensions.png)
3. Click the puzzle piece beside the address bar, then **JobSearch Studio**. Its panel opens at the side. Paste the code and press **Pair**.

   ![The side panel, asking for the code](images/start/side-panel.png)

A tick appears on the setup page. If it says Studio still needs permission for job sites, press **Allow auto-apply on job sites** in the panel, or skip that and Chrome asks the first time you fill a form on a new site. Chrome may remind you now and then that a developer extension is on. That is this one.

The last step, **Practice**, shows what Studio would put on a made-up form.

![Practice: what Studio would fill, and what it leaves for you](images/start/setup-practice.png)

## 4. Your first application

1. Press **Import a job** and paste a job's link.
2. The job opens. Press **Apply**, and Studio writes a résumé for it. If the fit check says **SKIP** and you want the job anyway, press **Write a résumé anyway**. Read the PDF, then press **Approve resume**.
3. Open the application form in Chrome and press **Fill this form** in the side panel.
4. Read every field. Press the site's own Submit button yourself. Studio never does.

[The user guide](USING-STUDIO.md) has the rest.

## Update

Double-click **Update Studio** in the JobSearchStudio folder, or paste the install line again. Your data is kept. If the new version doesn't start, the one you had is put back.

## Uninstall

Double-click **Uninstall Studio** in the JobSearchStudio folder. Press Return to keep your data for later, or type `DELETE` to delete it too, which can't be undone. Then remove the extension in `chrome://extensions`.

If you also installed Ollama for the AI model, remove it like any other app.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| **That didn't work, at: …** | Check your internet connection and paste the line again. Nothing of yours was changed |
| **This Mac has macOS …** | Update the Mac first: System Settings → General → Software Update |
| **There is already a folder called JobSearchStudio** | It isn't Studio's. Rename it, then paste the line again |
| **Another copy of Studio is already running** | You started one another way, such as `npm run up`. Stop it first |
| The browser can't open the page | Double-click **Open Studio**. If it still doesn't open, double-click **Update Studio** |
| macOS won't open **Open Studio** | Right-click it, choose **Open**, then **Open** again |
| **Load unpacked** isn't there | Turn on **Developer mode**, at the top right of that page |
| The side panel says **Studio is not running** | Double-click **Open Studio** |
| The résumé was read wrongly | Two columns or headings that are pictures are hard to read. Paste the text instead, or fix the boxes |

Still stuck? [Open an issue](https://github.com/Susilkessav/jobsearch-studio/issues) with what the window says. Everyone can read issues, so leave out your résumé, your answers and anything private.

## What it puts on your Mac

| Where | What |
| --- | --- |
| `~/JobSearchStudio` | Studio, its own copies of the tools it needs, and your data in `app/data` |
| `~/Library/LaunchAgents/com.jobsearch-studio-app.plist` | Starts Studio when you log in |
| Keychain, names starting `jobsearch-studio-app.` | Only if you save a key, such as for an online AI model |
