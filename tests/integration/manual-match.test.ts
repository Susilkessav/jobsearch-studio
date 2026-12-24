import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {chromium, type Browser} from 'playwright';

const HUMANA = 'https://careers.humana.com/us/en/apply?jobSeqNo=HUMHUMUSR437086EXTERNALENUS&step=1';
const PDF = Buffer.from('%PDF-1.4\n% approved fixture resume\n');
const SHA = createHash('sha256').update(PDF).digest('hex');
async function fixture(browser: Browser, url = HUMANA, auto = false, parentUrl = url) {
  const context = await browser.newContext(), logs: any[] = [], reports: any[] = [], writes: string[] = [];
  const state = {code:'identity_unknown', parentCode:'identity_unknown', version:'v1', sha:SHA, answersWait:null as Promise<void> | null};
  await context.route('https://**/*', r => r.fulfill({contentType:'text/html', body:`
    <form><label>First Name<input id="first_name"></label><label>Last Name<input id="last_name"></label>
    <label>Email<input id="email" type="email"></label><label>Do you need sponsorship?<input id="sponsor"></label>
    <label>Resume<input type="file" id="resume"></label><button type="submit">Submit application</button></form>
    <script>window.submits=0; document.querySelector('form').onsubmit=e=>{e.preventDefault();window.submits++};</script>`}));
  const form = await context.newPage(); await form.goto(url);
  const panel = await context.newPage();
  await panel.route('http://localhost:9876/**', r => {
    const file = new URL(r.request().url()).pathname.split('/').pop()!;
    return r.fulfill({contentType:file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html',
      body:readFileSync(`extension/${file}`, 'utf8')});
  });
  await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
    const request = new URL(r.request().url()), path = request.pathname.replace('/api/v1', '');
    const body = r.request().postDataJSON?.() ?? null;
    const json = (d: any, status = 200) => r.fulfill({status, contentType:'application/json', body:JSON.stringify(d)});
    const j = {id:'ad', title:'Software Engineer', company:'Humana', location:'Nashville, TN',
      url:'https://www.linkedin.com/jobs/view/software-engineer-at-humana-4494805970', jobVersionId:state.version, artifactSha:state.sha};
    if (r.request().method() === 'POST') writes.push(path);
    if (path === '/extension/match') return json({match:null, ready:[j], code:request.searchParams.get('url') === parentUrl && parentUrl !== url ? state.parentCode : state.code, why:'Cannot verify this form for the selected job.'});
    if (path === '/extension/claim') return json({ok:true, until:Date.now()+180000});
    if (path === '/extension/resolve') {
      if (state.answersWait) await state.answersWait;
      return json({fields:body.fields.map((f: any) => ({...f,
      ...(f.id === 'sponsor' ? {value:'Yes', source:'answer', sensitive:true, status:'confirm'} :
        {value:({first_name:'Ada', last_name:'Lovelace', email:'ada@example.com'} as any)[f.id] || null, source:'kb', status:f.type === 'file' ? 'ask' : 'fill'})}))});
    }
    if (path.endsWith('/resume.pdf')) return r.fulfill({contentType:'application/pdf', body:PDF});
    if (path.startsWith('/documents')) return json({documents:[]});
    if (path === '/extension/fill-log') { logs.push(body); return json({attempt:'a1'}); }
    if (path === '/auto/ad/report') { reports.push(body); return json({}); }
    if (path === '/extension/claim/release' || path.endsWith('/cover/bank') || path.endsWith('/step') || path === '/extension/fill-stop') return json({});
    return json({error:'fixture route not found'}, 404);
  });
  await panel.exposeFunction('__load', () => form.addScriptTag({content:readFileSync('extension/filler.js', 'utf8')}).then(() => null));
  await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(
    ([src,args]) => (0,eval)(`(${src})`)(...args), [src,args] as const));
  await panel.addInitScript(`(() => {
    window.tabUrl=${JSON.stringify(parentUrl)}; window.docId='d1';
    const store={token:'test'},none={addListener(){}},frameId=${parentUrl === url ? 0 : 1};
    window.chrome={
      storage:{local:{get:async()=>store,set:async x=>Object.assign(store,x)},session:{get:async()=>({}),set:async()=>{}}},
      tabs:{query:async q=>q.active?[{id:1,url:window.tabUrl,title:'Apply'}]:[],
        get:async()=>({id:1,url:window.tabUrl,title:'Apply',status:'complete'}),onActivated:none,onUpdated:none},
      permissions:{contains:async()=>true},
      scripting:{executeScript:async ({target,files,func,args=[],world})=>{
        if(target?.documentIds && !target.documentIds.includes(window.docId)) throw new Error('The form document was replaced.');
        if(files){await window.__load();return [{frameId,documentId:window.docId}];}
        if(world==='ISOLATED') return [{result:null}];
        return [{result:await window.__run(func.toString(),args),frameId,documentId:window.docId}];
      }}
    };
  })();`);
  await panel.goto(`http://localhost:9876/sidepanel.html${auto ? '?auto=ad&tab=1&run=run1&contract=2' : ''}`);
  const start = async () => {
    await panel.waitForFunction(() => document.querySelector('#pick'), null, {timeout:10000});
    await panel.evaluate("jobId='ad';render();"); await panel.click('#fill');
  };
  const waiting = () => panel.locator('#manual-match').waitFor({state:'visible',timeout:10000});
  const done = () => panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled, null, {timeout:10000});
  return {context,form,panel,logs,reports,writes,state,start,waiting,done};
}

test('manual confirmation fills across websites, uses the approved resume, and asks again for a new Fill', async () => {
  const browser = await chromium.launch();
  try {
    for (const url of [HUMANA, 'https://jobs.ashbyhq.com/whatnot/32a844d2-331b-4300-a7b9-fb247d4a3e01/application', 'https://careers.example.com/application']) {
      const t = await fixture(browser,url);
      try {
        await t.start(); await t.waiting();
        assert.equal(await t.panel.locator('#fill-progress').getAttribute('data-state'),'waiting');
        assert.equal(await t.panel.locator('#fill-progress-job').innerText(),'Humana — Software Engineer');
        assert.match(await t.panel.locator('#fill-progress-stage').innerText(),/Waiting for your confirmation/);
        assert.match(await t.panel.locator('#msg').innerText(),/Waiting for you/);
        assert.match(await t.panel.locator('#manual-match-job').innerText(), /Humana — Software Engineer · Nashville, TN/);
        assert.equal(await t.panel.locator('#manual-match-url').innerText(),url);
        assert.equal(t.writes.includes('/extension/resolve'),false,'nothing answered before confirmation');
        assert.equal(await t.form.locator('#first_name').inputValue(),'');
        await t.panel.click('#manual-match-yes'); await t.done();
        assert.equal(await t.form.locator('#first_name').inputValue(),'Ada');
        assert.equal(await t.form.locator('#sponsor').inputValue(),'','sensitive answers still need their own OK');
        assert.equal(await t.form.locator('#resume').evaluate((e: HTMLInputElement) => e.files?.[0]?.name),'Resume_Resume.pdf');
        assert.equal(t.logs[0]?.summary.manualIdentityConfirmed,true);
        assert.equal(await t.form.evaluate('window.submits'),0);
        assert.ok(!t.writes.some(p=>p.includes('/imports') || /\/auto\/.+\/(ready|press)$/.test(p)));
        await t.panel.evaluate("state.ready.push({...state.ready[0],id:'another'});jobId='another';render();");
        assert.equal(await t.panel.locator('#fill-progress').isVisible(),false,'another selected job must not inherit a completed status');
        await t.panel.evaluate("jobId='ad';render();");
        await t.panel.click('#fill'); await t.waiting();
        await t.panel.click('#manual-match-no'); await t.done();
        assert.equal(t.logs.length,1,'one confirmation is never reused by the next Fill');
      } finally { await t.context.close(); }
    }
  } finally { await browser.close(); }
});

for (const change of ['cancel','url','document','selection','profile','version','resume','conflict'] as const) test(`manual confirmation stops when ${change} changes or is declined`,async()=>{
  const browser=await chromium.launch();
  try {
    const t=await fixture(browser);
    await t.start();await t.waiting();
    if(change==='cancel') await t.panel.click('#manual-match-no');
    else if(change==='selection') await t.panel.evaluate("jobId='another';render();");
    else if(change==='profile') await t.panel.click('#showprofile');
    else {
      if(change==='url') await t.panel.evaluate("window.tabUrl='https://careers.humana.com/us/en/apply?jobSeqNo=OTHER'");
      if(change==='document') await t.panel.evaluate("window.docId='replacement'");
      if(change==='version') t.state.version='v2';
      if(change==='resume') t.state.sha='0'.repeat(64);
      if(change==='conflict') t.state.code='identity_conflict';
      await t.panel.click('#manual-match-yes');
    }
    await t.done();
    assert.equal(t.writes.includes('/extension/resolve'),false);
    assert.equal(await t.form.locator('#first_name').inputValue(),'');
    assert.equal(t.logs.length,0);
    if(change !== 'selection') assert.equal(await t.panel.locator('#fill-progress').getAttribute('data-state'),'stopped');
    if(change==='profile') assert.equal(await t.panel.locator('#posting-recovery').isVisible(),false);
    assert.equal(await t.form.evaluate('window.submits'),0);
  } finally {await browser.close();}
});

test('known mismatches never offer confirmation, and Auto-apply never uses it',async()=>{
  const browser=await chromium.launch();
  try {
    const manual=await fixture(browser);manual.state.code='identity_conflict';
    await manual.start();await manual.done();
    assert.equal(await manual.panel.locator('#manual-match').isVisible(),false);
    assert.equal(manual.writes.includes('/extension/resolve'),false);
    await manual.context.close();
    const auto=await fixture(browser,HUMANA,true);
    await auto.panel.waitForFunction(() => /Cannot verify|not match/.test(document.getElementById('msg')!.textContent || '') || document.getElementById('main')!.hidden===false, null,{timeout:10000});
    // The report is an observable end of the automatic run, after it refused the unknown match.
    await new Promise<void>((resolve,reject)=>{
      const until=Date.now()+10000;
      const poll=()=>auto.reports.length ? resolve() : Date.now()>until ? reject(new Error('auto run did not report')) : setTimeout(poll,20);
      poll();
    });
    assert.equal(await auto.panel.locator('#manual-match').isVisible(),false);
    assert.equal(auto.writes.includes('/extension/resolve'),false);
    assert.equal(auto.reports[0].outcome,'left_for_you');
    assert.equal(await auto.form.evaluate('window.submits'),0);
  } finally {await browser.close();}
});

for (const later of [false,true]) test(`an embedded form never overrides its parent page's conflict (${later ? 'after' : 'before'} confirmation)`,async()=>{
  const browser=await chromium.launch();
  try {
    const child='https://jobs.ashbyhq.com/humana/32a844d2-331b-4300-a7b9-fb247d4a3e01/application';
    const parent='https://careers.humana.com/jobs/software-engineer';
    const t=await fixture(browser,child,false,parent);
    if(!later) t.state.parentCode='identity_conflict';
    await t.start();
    if(later){
      await t.waiting();
      const shown=await t.panel.locator('#manual-match-url').innerText();
      assert.ok(shown.includes(parent) && shown.includes(child),'both addresses are shown');
      t.state.parentCode='identity_conflict';
      await t.panel.click('#manual-match-yes');
    }
    await t.done();
    assert.equal(await t.panel.locator('#manual-match').isVisible(),false);
    assert.equal(t.writes.includes('/extension/resolve'),false);
    assert.equal(await t.form.locator('#first_name').inputValue(),'');
  } finally {await browser.close();}
});

test('Fill status updates while answers are loading, stops animating for owner input, and freezes when finished',async()=>{
  const browser=await chromium.launch();
  let release=()=>{};
  try {
    const t=await fixture(browser);
    t.state.answersWait=new Promise<void>(resolve=>{release=resolve;});
    await t.start();await t.waiting();
    const indicator=t.panel.locator('#fill-progress .fill-indicator');
    assert.equal(await indicator.evaluate(e=>getComputedStyle(e).animationName),'none','waiting for the owner is not a busy spinner');
    const began=await t.panel.locator('#fill-progress-time').innerText();
    await t.panel.waitForTimeout(1100);
    assert.notEqual(await t.panel.locator('#fill-progress-time').innerText(),began,'elapsed time keeps updating during the wait');
    await t.panel.click('#manual-match-yes');
    await t.panel.waitForFunction(()=>document.getElementById('fill-progress-stage')!.textContent==='Loading your answers',null,{timeout:10000});
    assert.equal(await t.panel.locator('#fill-progress').getAttribute('data-state'),'working');
    assert.equal(await indicator.evaluate(e=>getComputedStyle(e).animationName),'fill-spin');
    assert.equal(await t.form.locator('#first_name').inputValue(),'','the paused request has not filled anything yet');
    await t.panel.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await indicator.evaluate(e=>getComputedStyle(e).animationName),'none');
    assert.equal(await t.panel.locator('#fill-progress-state').innerText(),'Working','the text indicator remains available without animation');
    release();await t.done();
    assert.match(await t.panel.locator('#fill-progress-stage').innerText(),/review/);
    assert.match(await t.panel.locator('#fill-progress-counts').innerText(),/fields filled .* need review/);
    assert.equal(await t.panel.locator('#fill-progress').getAttribute('data-state'),'waiting','unapproved sensitive answers are left for review');
    const ended=await t.panel.locator('#fill-progress-time').innerText();
    await t.panel.waitForTimeout(1100);
    assert.equal(await t.panel.locator('#fill-progress-time').innerText(),ended,'the clock stops after Fill completes');
    await t.panel.click('#refresh');
    assert.equal(await t.panel.locator('#fill-progress').isVisible(),false,'refresh clears an earlier Fill status');
  } finally {release();await browser.close();}
});
