import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

for (const shadow of [false, true]) test(`LinkedIn invitation editor: ${shadow ? 'inside an open shadow root' : 'plaintext-only in a native dialog'}`, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('https://www.linkedin.com/**', r => r.fulfill({contentType: 'text/html', body: `
      <dialog open><h2>Alex Example</h2><p>Add a note to your invitation</p>
        ${shadow ? '<note-editor style="display:block"></note-editor>' : '<div contenteditable="plaintext-only" style="min-height:80px"></div>'}
        <button type="button">Send</button></dialog>
      <script>
        ${shadow ? `document.querySelector('note-editor').attachShadow({mode:'open'}).innerHTML = '<textarea placeholder="Ex: We know each other from..."></textarea>';` : ''}
        window.requests = [];
        window.chrome = {runtime: {id:'fixture', onMessage:{addListener:fn => window.listener = fn},
          sendMessage:async r => { if (r.studioLinkedInJob) return {}; window.requests.push(r); return {
            jobId:'j1', company:'Example', label:'General', kind:'general',
            text:'Hi Alex, could you refer me for this role?'
          }; }}};
      </script>`}));
    await page.goto('https://www.linkedin.com/search/results/people/?company=Example');
    for (const file of ['job-picker.js', 'linkedin.js']) await page.addScriptTag({content: readFileSync(`extension/${file}`, 'utf8')});
    const ping: any = await page.evaluate('new Promise(resolve => window.listener({studioPing:true}, {}, resolve))');
    assert.equal(ping.matched, 1, 'the visible invitation editor is detected');
    await page.getByRole('button', {name: '✦ Studio draft'}).click();
    const box = page.locator(shadow ? 'textarea' : '[contenteditable]');
    if (shadow) await page.waitForFunction(`document.querySelector('note-editor').shadowRoot.querySelector('textarea').value.includes('Hi Alex')`);
    else await page.waitForFunction(`document.querySelector('[contenteditable]').innerText.includes('Hi Alex')`);
    assert.deepEqual((await page.evaluate('window.requests') as any[]).map((r: any) => r.studioApi), ['/outreach/linkedin-draft']);
    assert.equal(await page.evaluate('window.requests[0].body.box'), 'note');
    assert.equal(await page.evaluate('window.requests[0].body.name'), 'Alex Example');
    // A press which leaves the message intact is not proof of sending, including inside shadow DOM.
    await page.getByRole('button', {name: 'Send', exact: true}).click();
    await page.waitForTimeout(1700);
    assert.equal(await page.evaluate('window.requests.filter(r => r.studioApi === "/outreach/linkedin-sent").length'), 0);
    assert.match(shadow ? await box.inputValue() : await box.innerText(), /Hi Alex/);
    // Updating Studio must replace its old shadow-root buttons too, without losing the owner's text.
    await page.getByRole('button', {name: '✦ Studio draft'}).evaluate(e => { e.textContent = 'Old draft button'; });
    await page.evaluate('window.__studioAlive = () => false');
    await page.addScriptTag({content: readFileSync('extension/linkedin.js', 'utf8')});
    assert.equal(await page.getByRole('button', {name: 'Old draft button'}).count(), 0);
    assert.equal(await page.getByRole('button', {name: '✦ Studio draft'}).count(), 1);
    assert.match(shadow ? await box.inputValue() : await box.innerText(), /Hi Alex/);
  } finally { await browser.close(); }
});
