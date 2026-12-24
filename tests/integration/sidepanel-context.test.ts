import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

test('LinkedIn panel shows outreach and updates editor status when a note opens without navigation', async () => {
  const browser = await chromium.launch();
  try {
    const panel = await browser.newPage();
    await panel.route('http://panel.test/**', r => {
      const file = r.request().url().split('/').pop()!;
      return r.fulfill({contentType: file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html',
        body: readFileSync(`extension/${file}`, 'utf8')});
    });
    await panel.route('http://127.0.0.1:4328/api/v1/**', r => {
      const path = new URL(r.request().url()).pathname;
      const j = {id:'j1', jobId:'j1', company:'Example', title:'Engineer', active:true};
      const d = path.endsWith('/extension/match') ? {match:null, ready:[j]} : path.endsWith('/outreach/for') ? {matched:[], others:[j]} : {};
      return r.fulfill({contentType:'application/json', body:JSON.stringify(d)});
    });
    await panel.addInitScript(`(() => {
      const none = {addListener() {}};
      window.editorOpen = false;
      window.tabUrl = 'https://www.linkedin.com/search/results/people/?company=Example';
      window.chrome = {
        storage:{local:{get:async () => ({token:'test'})},session:{get:async () => ({})}},
        tabs:{query:async () => [{id:1,url:window.tabUrl,title:'LinkedIn'}], onActivated:none,onUpdated:none,
          sendMessage:async () => ({matched:window.editorOpen ? 1 : 0, visible:window.editorOpen ? 1 : 0,labels:[],shadows:2,frames:0})},
        permissions:{contains:async () => true}
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.locator('#tpl').waitFor({state:'visible'});
    assert.equal(await panel.locator('#job').isVisible(), false, 'people search is not an application form');
    assert.equal(await panel.locator('#import').isVisible(), false);
    assert.equal(await panel.locator('#fill').isVisible(), false);
    assert.equal(await panel.locator('#libtn').isVisible(), true);
    assert.doesNotMatch(await panel.locator('#libtn').innerText(), /no message box is open/);
    await panel.evaluate('window.editorOpen = true');
    await panel.waitForFunction(() => /in 1 message box/.test(document.getElementById('libtn')!.textContent || ''), null, {timeout:7000});
    // Returning to an employer posting must restore the application controls.
    await panel.evaluate("window.tabUrl = 'https://careers.example.com/jobs/engineer'; refresh();");
    await panel.locator('#import').waitFor({state:'visible'});
    assert.equal(await panel.locator('#libtn').isVisible(), false);
  } finally { await browser.close(); }
});
