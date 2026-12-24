import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

for (const width of [1100,380]) for (const shadow of [false,true]) test(`Studio controls stay outside the note and clear of Send (${width}px, ${shadow ? 'shadow editor' : 'plain editor'})`,async()=>{
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage({viewport:{width,height:width===380 ? 600 : 760}});
    await page.route('https://www.linkedin.com/**',r=>r.fulfill({contentType:'text/html',body:`
      <style>
        *{box-sizing:border-box}body{margin:0;font:14px system-ui;background:#ddd}
        main{position:absolute;top:0}section[role=dialog]{position:fixed;inset:16px auto auto 50%;transform:translateX(-50%);
          width:min(560px,calc(100% - 24px));height:min(640px,calc(100vh - 32px));display:flex;flex-direction:column;background:white;border-radius:12px}
        header{padding:16px;border-bottom:1px solid #ddd}h2{font-size:18px;margin:0}
        .body{padding:16px;overflow:auto;flex:1;min-height:0}.intro{height:170px;margin:0}
        .editor-frame{border:1px solid #777;padding:10px}[contenteditable]{min-height:110px;outline:none}
        note-editor{display:block}footer{display:flex;justify-content:flex-end;gap:10px;padding:16px;border-top:1px solid #ddd}
        @media(max-width:480px){.intro{height:35px}}
      </style>
      <main><h1>Alex Example</h1></main>
      <section role="dialog"><header><h2>Add a note to your invitation</h2></header>
        <div class="body"><p class="intro">Add a personal note.</p><div class="editor-frame">
          ${shadow ? '<note-editor></note-editor>' : '<div contenteditable="plaintext-only">My existing note</div>'}
        </div></div><footer><button type="button">Cancel</button><button type="button" id="send">Send</button></footer>
      </section>
      <script>
        ${shadow ? `document.querySelector('note-editor').attachShadow({mode:'open'}).innerHTML='<textarea aria-label="Note" style="width:100%;height:110px">My existing note</textarea>';` : ''}
        window.sent=0;document.querySelector('#send').onclick=()=>window.sent++;
        const jobs=Array.from({length:8},(_,i)=>({jobId:'j'+i,company:'Example',title:'Machine Learning Engineer for Infrastructure and Applied AI '+i,active:true}));
        window.chrome={runtime:{id:'fixture',onMessage:{addListener:fn=>window.listener=fn},sendMessage:async r=>
          r.studioLinkedInJob ? {} : r.body.jobId ? {jobId:r.body.jobId,company:'Example',title:jobs[0].title,label:'Engineer',kind:'general',why:'same field',applied:true,postingUrl:'https://example.com/jobs/123',proof:'Airflow pipeline reliability',text:'Hi Alex, could you refer me for this role?',jobs,kinds:[]} : {needJob:true,message:'Choose the job for this note.',jobs}}};
      </script>`}));
    await page.goto('https://www.linkedin.com/in/alex-example/');
    for(const file of ['job-picker.js','linkedin.js']) await page.addScriptTag({content:readFileSync(`extension/${file}`,'utf8')});
    const bar=page.getByRole('group',{name:'Studio draft controls'}),box=page.locator(shadow ? 'textarea' : '[contenteditable]');
    const content=()=>shadow ? box.inputValue() : box.innerText();
    assert.equal(await page.locator('.editor-frame').evaluate(e=>!!e.querySelector('[data-studio]')),false,'the toolbar is not inside the bordered typing area');
    const initialBar=await bar.boundingBox(),frame=await page.locator('.editor-frame').boundingBox();
    assert.ok(initialBar && frame && initialBar.y+initialBar.height<=frame.y+1,'toolbar is above the border');
    await page.getByRole('button',{name:'✦ Studio draft'}).click();
    await page.getByRole('button',{name:'Choose a job…'}).click();
    assert.equal(await content(),'My existing note','opening the job controls preserves the note');
    const panel=bar.locator('[data-s]');
    const visibleSend=()=>page.locator('#send').evaluate(e=>{
      const r=e.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return r.bottom<=innerHeight && !!top && (top===e || e.contains(top));
    });
    assert.equal(await visibleSend(),true,'expanded controls never cover Send');
    const bounds=await panel.boundingBox(),editor=await page.locator('.editor-frame').boundingBox();
    assert.ok(bounds && editor && bounds.y+bounds.height<=editor.y+1,'details do not overlap the typing area');
    assert.ok(bounds && bounds.x>=0 && bounds.x+bounds.width<=width+1 && bounds.y>=0,'details stay inside the viewport');
    await page.getByRole('button',{name:/Machine Learning Engineer for Infrastructure and Applied AI 0/}).click();
    await page.getByRole('button',{name:'Use this job'}).click();
    page.once('dialog',d=>d.accept());
    await page.getByRole('button',{name:'Draft message',exact:true}).click();
    await page.waitForFunction(shadow ? `document.querySelector('note-editor').shadowRoot.querySelector('textarea').value.startsWith('Hi Alex')` : `document.querySelector('[contenteditable]').innerText.startsWith('Hi Alex')`);
    assert.equal(await page.evaluate('window.sent'),0);
    await page.getByText('personalise',{exact:true}).waitFor();
    assert.equal(await visibleSend(),true);
    await bar.getByRole('link',{name:'Verify job posting'}).waitFor();
    await bar.getByText('Template evidence: Airflow pipeline reliability').waitFor();
    await box.fill('Hi AHi Alex, I am applying for the role.');
    await bar.getByText('Check the repeated greeting.').waitFor();
    await box.fill('Hi Alex, I am applying for the role.');
    await bar.getByText('Studio recorded an application. Check how the message describes it.').waitFor();
    await box.fill('Hi Alex, I applied for the role.');
    assert.equal(await bar.getByText('Studio recorded an application. Check how the message describes it.').count(),0);
    const details=page.getByRole('button',{name:'Details',exact:true});
    await details.click();assert.equal(await panel.isVisible(),false);
    await details.click();assert.equal(await panel.isVisible(),true);
    await page.keyboard.press('Escape');assert.equal(await panel.isVisible(),false);
    assert.equal(await page.locator('[role=dialog]').isVisible(),true);
    // The shortcut keeps working after moving the toolbar away from the editor's immediate sibling.
    await box.focus();await page.evaluate('window.listener({studioDraftFocused:true},{},()=>{})');
    await page.getByText('personalise',{exact:true}).waitFor();
    assert.equal(await page.evaluate('window.sent'),0);
    // LinkedIn can redraw the field wrapper without replacing the editor.
    await bar.evaluate(e=>e.remove());
    await page.evaluate('window.listener({studioPing:true},{},()=>{})');
    assert.equal(await page.getByRole('button',{name:'✦ Studio draft'}).count(),1);
    assert.match(await content(),/^Hi Alex/);
  } finally {await browser.close();}
});
