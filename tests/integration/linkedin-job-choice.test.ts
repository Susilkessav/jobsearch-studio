import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {chromium} from 'playwright';

test('side panel and draft button share a company choice across recipients, documents and tabs', async () => {
  const values: Record<string, string> = {}, listeners: Function[] = [], none = {addListener() {}};
  const extensionUrl = (p: string) => `chrome-extension://fixture/${p}`;
  // Run the actual background listener; only Chrome's transport and session storage are replaced.
  vm.runInNewContext(readFileSync('extension/background.js', 'utf8'), {chrome: {
    sidePanel:{setPanelBehavior() {}}, alarms:{create() {}, onAlarm:none},
    runtime:{getManifest:() => ({}), getURL:extensionUrl, onMessage:{addListener:(f: Function) => listeners.push(f)}},
    storage:{session:{get:async (k: string) => ({[k]:values[k]}), set:async (v: object) => Object.assign(values,v)}},
    tabs:{onUpdated:none, onRemoved:none}, commands:{onCommand:none}
  }});
  const send = (message: any, sender: any): Promise<any> => new Promise(resolve => {
    for (const fn of listeners) if (fn(message, sender, resolve) === true) return;
  });
  assert.equal((await send({studioLinkedInJob:{company:'Tessera Labs',jobId:'bad'}},
    {frameId:0,url:'https://unrelated.example/'})).error, 'Not allowed.');
  assert.equal((await send({studioLinkedInJob:{company:'Tessera Labs',jobId:'bad'}},
    {frameId:1,url:'https://www.linkedin.com/in/someone'})).error, 'Not allowed.');

  const jobs = [{jobId:'j1',company:'Tessera Labs',title:'Forward-Deployed Engineer',status:'Submitted',active:false},
    {jobId:'j2',company:'Tessera Labs',title:'AI Engineer',status:'Saved',active:true}];
  const browser = await chromium.launch();
  try {
    const panel = await browser.newPage(), errors: string[] = [];
    panel.on('pageerror', e => errors.push(e.message));
    await panel.exposeFunction('chooseJob', (m: any) => send(m,{url:extensionUrl('sidepanel.html')}));
    await panel.route('http://panel.test/**', r => {
      const file = r.request().url().split('/').pop()!;
      return r.fulfill({contentType:file.endsWith('.js') ? 'text/javascript' : 'text/html',body:readFileSync(`extension/${file}`,'utf8')});
    });
    await panel.route('http://127.0.0.1:4328/api/v1/**', r => {
      const path = new URL(r.request().url()).pathname;
      const body = path.endsWith('/extension/match') ? {match:null,ready:[]} :
        path.endsWith('/outreach/for') ? {matched:[],others:jobs} : {};
      return r.fulfill({contentType:'application/json',body:JSON.stringify(body)});
    });
    await panel.addInitScript(`(() => {
      const w = window, none = {addListener() {}};
      w.tabUrl = 'https://www.linkedin.com/search/results/people/?company="Tessera Labs"';
      w.chrome = {
        runtime:{onMessage:none, sendMessage:async m => {
          const r = await w.chooseJob(m); if (m.studioLinkedInJob?.jobId) w.choiceSaved = true; return r;
        }},
        storage:{local:{get:async () => ({token:'test'})},session:{get:async () => ({})}},
        tabs:{query:async () => [{id:1,url:w.tabUrl,title:'LinkedIn'}],
          onActivated:none,onUpdated:none,sendMessage:async () => ({matched:1})},
        permissions:{contains:async () => true}
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForTimeout(500);
    assert.deepEqual(errors, []);
    await panel.locator('#tpljob').getByRole('button',{name:'Choose a job…'}).click();
    await panel.getByRole('button',{name:'All jobs',exact:true}).click();
    await panel.getByRole('button',{name:/Forward-Deployed Engineer/}).click();
    await panel.getByRole('button',{name:'Use this job'}).click();
    await panel.waitForFunction('window.choiceSaved');
    assert.equal(values['linkedin-job:tessera labs'],'j1','a submitted job explicitly selected in the panel counts');

    const page = await browser.newPage();
    await page.exposeFunction('chooseJob', (m: any) => send(m,{frameId:0,url:'https://www.linkedin.com/in/example'}));
    await page.route('https://www.linkedin.com/**', r => r.fulfill({contentType:'text/html',body:
      '<main><h1>Alex Example</h1><p class="text-body-medium">Engineer at Tessera Labs</p></main>'+ 
      '<section role="dialog"><textarea aria-label="Note"></textarea></section>'}));
    await page.addInitScript(`(() => {
      const jobs = ${JSON.stringify(jobs)}, w = window; w.requests = []; w.confirm = () => true;
      w.chrome = {runtime:{id:'fixture',onMessage:{addListener() {}},sendMessage:async m => {
        if (m.studioLinkedInJob) return w.chooseJob(m);
        w.requests.push(m.body);
        return m.body.jobId ? {jobId:m.body.jobId,company:'Tessera Labs',title:'Engineer',kind:'general',label:'General',jobs,
          text:'Hi '+m.body.name.split(' ')[0]+', could you refer me?'} : {needJob:true,jobs,message:'Choose the role'};
      }}};
    })();`);
    const open = async (slug: string) => {
      await page.goto(`https://www.linkedin.com/in/${slug}`);
      for (const file of ['job-picker.js','linkedin.js']) await page.addScriptTag({content:readFileSync(`extension/${file}`,'utf8')});
    };
    const draft = async () => {
      await page.getByRole('button',{name:'✦ Studio draft'}).click();
      await page.getByText('personalise',{exact:true}).waitFor();
    };
    await open('alex'); await draft();
    assert.equal(await page.evaluate('window.requests[0].jobId'),'j1');
    await page.evaluate(`history.pushState({}, '', '/in/jordan'); document.querySelector('h1').textContent = 'Jordan Example'`);
    await draft();
    assert.equal(await page.evaluate('window.requests[1].jobId'),'j1');
    assert.match(await page.locator('textarea').inputValue(),/^Hi Jordan/);
    await open('taylor'); await draft();
    assert.equal(await page.evaluate('window.requests[0].jobId'),'j1','a new document keeps the company choice');

    await page.getByRole('button',{name:/Tessera Labs.*Change/}).click();
    await page.getByRole('button',{name:/Forward-Deployed Engineer.*Change/s}).click();
    await page.getByRole('button',{name:'All jobs',exact:true}).click();
    await page.getByRole('button',{name:/Tessera Labs AI Engineer/}).click();
    await page.getByRole('button',{name:'Use this job'}).click();
    await page.getByRole('button',{name:'Draft message',exact:true}).click();
    await page.getByText('personalise',{exact:true}).waitFor();
    assert.equal(values['linkedin-job:tessera labs'],'j2');
    await open('sam'); await draft();
    assert.equal(await page.evaluate('window.requests[0].jobId'),'j2','changing the choice updates later profiles');
    await panel.evaluate('refresh()');
    await panel.locator('#tpljob').getByRole('button',{name:/AI Engineer/}).waitFor();
    await panel.evaluate(`window.tabUrl = 'https://www.linkedin.com/search/results/people/?company=Another'; refresh()`);
    await panel.locator('#tpljob').getByRole('button',{name:'Choose a job…'}).waitFor();

    await page.evaluate(`history.pushState({}, '', '/in/different'); document.querySelector('h1').textContent = 'Different Person';
      document.querySelector('main p').textContent = 'Engineer at Another Company'`);
    await page.getByRole('button',{name:'✦ Studio draft'}).click();
    await page.getByText('Choose the role',{exact:false}).waitFor();
    assert.equal(await page.evaluate('window.requests.at(-1).jobId'),undefined,'another company never inherits Tessera’s job');
    assert.equal((await send({studioLinkedInJob:{company:'"Tessera Labs"'}},
      {frameId:0,url:'https://www.linkedin.com/in/person'})).jobId,'j2');
  } finally { await browser.close(); }
});
