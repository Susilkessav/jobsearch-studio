import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('LinkedIn Studio draft and shortcut fill the message without sending', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('https://www.linkedin.com/**', route => route.fulfill({contentType: 'text/html', body: `
      <main><h1>Alex Example</h1><p class="text-body-medium">Engineer at Example Co</p></main>
      <section role="dialog"><form><textarea aria-label="Message"></textarea>
      <button type="button" onclick="this.form.querySelector('textarea').value = ''; window.sent++">Send</button></form></section>
      <script>
        window.sent = 0;
        window.requests = [];
        window.chrome = {runtime: {id: 'fixture', onMessage: {addListener: fn => window.shortcut = fn},
          sendMessage: async request => {
            if (request.studioLinkedInJob) return {};
            window.requests.push(request);
            if (window.delay && request.studioApi === '/outreach/linkedin-draft') await new Promise(resolve => window.finishDraft = resolve);
            return {jobId: 'job1', company: 'Example Co', label: 'Engineer', kind: 'engineer', wording: 'template',
              text: 'Hi Alex, are you the right person to ask about this role?'};
          }}};
      </script>`}));
    await page.goto('https://www.linkedin.com/in/example/');
    await page.addScriptTag({content: readFileSync('extension/job-picker.js', 'utf8')});
    await page.addScriptTag({content: readFileSync('extension/linkedin.js', 'utf8')});
    const button = page.getByRole('button', {name: '✦ Studio draft'});
    const box = page.getByRole('textbox', {name: 'Message'});
    await button.click();
    assert.match(await box.inputValue(), /^Hi Alex/);
    assert.equal(await page.evaluate('window.sent'), 0);
    const requests = await page.evaluate('window.requests') as any[];
    assert.deepEqual(requests.map(request => request.studioApi), ['/outreach/linkedin-draft']);
    assert.equal(requests[0].body.headline, 'Engineer at Example Co');
    // The press asked for the ready template only; "personalise" asks for a note written for this person.
    assert.equal(requests[0].body.personal, undefined);
    await page.getByText('personalise', {exact: true}).click();
    await page.waitForFunction('window.requests.length === 2');
    const asked = (await page.evaluate('window.requests') as any[])[1].body;
    assert.deepEqual([asked.personal, asked.jobId, asked.kind], [true, 'job1', 'engineer']);

    await box.fill('My first draft');
    await page.evaluate('window.delay = true');
    await page.evaluate('window.shortcut({studioDraftFocused: true})');
    await page.waitForFunction('Boolean(window.finishDraft)');
    await box.fill('I edited while Studio was drafting');
    await page.evaluate('window.finishDraft()');
    await page.getByText('The message changed while drafting.', {exact: false}).waitFor();
    assert.equal(await box.inputValue(), 'I edited while Studio was drafting');
    assert.equal(await page.evaluate('window.sent'), 0);

    await page.getByRole('button', {name: 'Send', exact: true}).click();
    await page.waitForFunction('window.requests.some(r => r.studioApi === "/outreach/linkedin-sent")');
    assert.equal(await page.evaluate('window.sent'), 1);
    assert.equal(await page.evaluate('window.requests.find(r => r.studioApi === "/outreach/linkedin-sent").body.text'), 'I edited while Studio was drafting');
    // What Studio had put there goes along, so an edited note is told from one sent as written.
    assert.deepEqual(await page.evaluate('(({wording, draft}) => [wording, draft])(window.requests.find(r => r.studioApi === "/outreach/linkedin-sent").body)'),
      ['template', 'Hi Alex, are you the right person to ask about this role?']);
  } finally { await browser.close(); }
});

test('changing a LinkedIn job preserves edits until Draft and stays within its conversation', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('https://www.linkedin.com/**', r => r.fulfill({contentType: 'text/html', body: `
      <main><h1>Alex Example</h1></main>
      <section role="dialog"><h2>Alex Example</h2><form><textarea aria-label="Message"></textarea></form></section>
      <script>
      window.requests = [];
      const jobs = [0,1].map(i => ({jobId: 'j'+i, company:'Baseten', title:'Inference Engineer '+i, active:true}));
      window.chrome = {runtime:{id:'fixture',onMessage:{addListener:()=>{}},sendMessage:async r=>{
        if (r.studioLinkedInJob) return {};
        window.requests.push(r);
        return r.body.jobId ? {jobId:r.body.jobId,company:'Baseten',title:'Inference Engineer',
          kind:'general',text:'Hi Alex, referral for '+r.body.jobId+'?',jobs,kinds:[]} : {needJob:true,jobs,message:'Choose a role'};
      }}};
      </script>`}));
    await page.goto('https://www.linkedin.com/in/example/');
    for (const file of ['job-picker.js', 'linkedin.js']) await page.addScriptTag({content: readFileSync(`extension/${file}`, 'utf8')});
    const box = page.getByRole('textbox', {name: 'Message'}); await box.fill('My carefully edited message');
    await page.getByRole('button', {name: '✦ Studio draft'}).click();
    await page.getByRole('button', {name: 'Choose a job…'}).click();
    await page.getByRole('button', {name: /Inference Engineer 1/}).click();
    await page.getByRole('button', {name: 'Use this job'}).click();
    assert.equal(await box.inputValue(), 'My carefully edited message');
    page.once('dialog', d => d.dismiss());
    await page.getByRole('button', {name: 'Draft message', exact: true}).click();
    await page.getByText('Your message was kept.').waitFor();
    assert.equal(await box.inputValue(), 'My carefully edited message');
    assert.equal(await page.evaluate('window.requests.at(-1).body.jobId'), 'j1');
    await box.fill('');
    await page.getByRole('button', {name: '✦ Studio draft'}).click();
    await page.getByRole('button', {name: 'Choose a job…'}).click();
    await page.getByRole('button', {name: /Inference Engineer 1/}).click();
    await page.getByRole('button', {name: 'Use this job'}).click();
    await page.getByRole('button', {name: 'Draft message', exact: true}).click();
    await page.waitForFunction('document.querySelector("textarea").value.includes("j1")');
    await page.getByRole('button', {name: '✦ Studio draft'}).click();
    await page.waitForFunction('window.requests.at(-1).body.jobId === "j1"');
    await page.locator('section h2').evaluate(e => { e.textContent = 'Jordan Example'; });
    await page.getByRole('button', {name: '✦ Studio draft'}).click();
    await page.getByText('Choose a role', {exact: false}).waitFor();
    assert.equal(await page.evaluate('window.requests.at(-1).body.jobId'), undefined);

  } finally { await browser.close(); }
});

// an InMail box kept a leftover "Hi A" and the note went in after it ("Hi AHi Abhinav, …"); a "contains" check
// passed it. The box must hold exactly the note.
test('Studio draft leaves exactly the note in an editor that keeps leftover text on paste', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('https://www.linkedin.com/**', route => route.fulfill({contentType: 'text/html', body: `
      <main><h1>Alex Example</h1><p class="text-body-medium">CTO at Example Co</p></main>
      <section role="dialog"><form><div contenteditable="true" role="textbox" aria-label="Write a message…">Hi A</div></form></section>
      <script>
        // A paste that ignores the selection and adds in front of what is there, as the leftover suggested.
        document.querySelector('[contenteditable]').addEventListener('paste', e => { e.preventDefault(); e.target.textContent = 'Hi A' + e.clipboardData.getData('text/plain'); });
        window.chrome = {runtime: {id: 'fixture', onMessage: {addListener: () => {}},
          sendMessage: async request => request.studioLinkedInJob ? {} : {jobId: 'job1', company: 'Example Co', label: 'Engineer', kind: 'general',
            text: 'Hi Alex, I came across the Engineer role at Example Co. Would you be open to referring me?'}}};
      </script>`}));
    await page.goto('https://www.linkedin.com/in/example/');
    await page.addScriptTag({content: readFileSync('extension/job-picker.js', 'utf8')});
    await page.addScriptTag({content: readFileSync('extension/linkedin.js', 'utf8')});
    await page.getByRole('button', {name: '✦ Studio draft'}).click();
    await page.waitForFunction(() => /^Hi Alex/.test((document.querySelector("[contenteditable]") as HTMLElement).innerText.trim()), null, {timeout: 5000}).catch(() => {});
    assert.equal((await page.locator('[contenteditable]').innerText()).trim(), 'Hi Alex, I came across the Engineer role at Example Co. Would you be open to referring me?');
  } finally { await browser.close(); }
});
