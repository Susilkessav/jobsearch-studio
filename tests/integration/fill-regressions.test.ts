import '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Fastify from 'fastify';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {approvalKey, isWritten, modelMay, resolve, slotOf, wrongKind} from '../../apps/server/src/answers.ts';
import {extension} from '../../apps/server/src/extension.ts';

test('disability section IDs never turn an employee ID or form language into a disability answer', () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const label = 'Do you have a disability?';
    db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)')
      .run(approvalKey(label),label,'No disability');
    const fields = [{id:'selfIdentifiedDisabilityData--employeeId',label:'Employee ID (if applicable)',type:'text'},
      {id:'selfIdentifiedDisabilityData--language',label:'Language English',type:'select'},
      {id:'selfIdentifiedDisabilityData--name',label:'Name',type:'text'},
      {id:'selfIdentifiedDisabilityData--dateSignedOn',label:'Date',type:'date'}];
    const rows = resolve(store,fields);
    assert.deepEqual(rows.map(r => [r.slot,r.value,r.sensitive,r.eeo]),
      [['employee_id',null,false,false],['form_language',null,false,false],['signature',null,true,false],['signature',null,true,false]]);
    assert.ok(rows.every(r => !modelMay(r)),'none of these fields is a question for the model');
    assert.match(wrongKind(fields[0],'No disability',{exact:true})!,/employee ID/);
    assert.equal(slotOf('Disability Status','selfIdentifiedDisabilityData--disabilityStatus')?.slot,'disability');
    const notice = 'How much notice would you need to give before starting a new position?';
    assert.equal(slotOf(notice)?.slot,'start_date');
    assert.equal(modelMay({label:notice}),false,'notice is an approved preference, never a narrative draft');
  } finally {db.close();}
});

test('a timed-out public board lookup returns unverified, without granting proof or saving a link', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  extension(app,store,'.',async () => {throw Object.assign(new Error('signal timed out'),{name:'TimeoutError'});});
  try {
    store.enqueue('import','manual','ande',{company:'Ande',title:'Software Engineer, AI (Early Career)',location:'New York, NY',
      url:'https://www.linkedin.com/jobs/view/software-engineer-at-ande-4490000001',text:'Python and AI software engineering.'});
    await new Worker(store).run(store.claim('test')!);
    const jobId = store.jobs()[0].id, url = 'https://jobs.ashbyhq.com/ande/00000000-0000-4000-8000-000000000001/application';
    const request = async (auto = false) => app.inject({url:'/api/v1/extension/match?'+new URLSearchParams({jobId,url,...(auto ? {auto:'1'} : {})})});
    const r = await request(); assert.equal(r.statusCode,200);
    assert.equal(r.json().code,'identity_unknown'); assert.equal(r.json().match,null);
    assert.match(r.json().why,/can't be sure|posting service could not be read/);
    assert.equal((await request(true)).json().code,'identity_unknown');
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE kind='employer_link'").pluck().get(),0);
  } finally {await app.close();db.close();}
});

test('manual Fill drafts new written questions after basic fields, keeps edits, and leaves signatures on the page', async () => {
  const db = database(':memory:'), store = new Store(db), browser = await chromium.launch();
  const url = 'https://chghealthcare.wd1.myworkdayjobs.com/en-US/External/job/Data-Engineer_JR104704/apply';
  try {
    const context = await browser.newContext(), drafts: string[] = [], queries: string[] = [];
    let resolveTimeout = false;
    await context.route('https://**/*', r => r.fulfill({contentType:'text/html',body:`
      <div data-automation-id="applyFlowPage"><label>First Name<input id="first_name"></label>
      <label>What is your compensation expectation/requirement for this position?<textarea id="salary"></textarea></label>
      <label>How much notice would you need to give before starting a new position?<textarea id="notice"></textarea></label>
      <label>Please describe why you are the ideal candidate for employment at CHG Healthcare?<textarea id="why"></textarea></label>
      <label>Why this team?<input id="shortwhy"></label>
      <label>Describe your best project<textarea id="edited">My own answer</textarea></label>
      <label>Name<input id="selfIdentifiedDisabilityData--name" required></label>
      <label>Employee ID (if applicable)<input id="selfIdentifiedDisabilityData--employeeId"></label>
      <label>Language<button id="selfIdentifiedDisabilityData--language" aria-haspopup="listbox">English</button></label>
      <label>Date<input id="selfIdentifiedDisabilityData--dateSignedOn" type="date" required></label>
      <button type="submit">Submit application</button></div>
      <script>window.submits=0;document.querySelector('[type=submit]').onclick=()=>window.submits++;</script>`}));
    const form = await context.newPage(); await form.goto(url);
    const panel = await context.newPage();
    await panel.route('http://panel.test/**', r => {
      const file = new URL(r.request().url()).pathname.split('/').pop()!;
      return r.fulfill({contentType:file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html',body:readFileSync(`extension/${file}`,'utf8')});
    });
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const u = new URL(r.request().url()), path = u.pathname.replace('/api/v1',''), b = r.request().postDataJSON?.();
      const json = (data: any,status = 200) => r.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
      if (path === '/extension/match') return json({match:{id:'j',company:'CHG Healthcare',title:'Data Engineer',proof:'id'},ready:[]});
      if (path === '/extension/claim') return json({ok:true,until:Date.now()+180000});
      if (path === '/jobs/j/application') {queries.push(u.search);return json({rows:null});}
      if (path === '/extension/resolve' && resolveTimeout) return json({error:'signal timed out'},502);
      if (path === '/extension/resolve') return json({fields:resolve(store,b.fields,{company:'CHG Healthcare'}).map(row =>
        ({...row,written:isWritten(row.label,row.type || 'text',row.options)}))});
      if (path === '/jobs/j/application/draft') {
        drafts.push(b.id);
        assert.ok((await form.locator('#first_name').inputValue()).length,'basic fields fill before the model is asked');
        if (b.id === 'why') await form.locator('#why').fill('I edited while drafting');
        return json({value:'My Python and SQL projects prepare me for this work.',evidence:'fixture facts'});
      }
      if (path === '/extension/fill-log') return json({attempt:'test'});
      if (path === '/documents') return json({documents:[]});
      return json({},404);
    });
    await panel.exposeFunction('__load', () => form.addScriptTag({content:readFileSync('extension/filler.js','utf8')}).then(() => null));
    await panel.exposeFunction('__run', (src: string,args: any[]) => form.evaluate(([s,a]) => (0,eval)(`(${s})`)(...a),[src,args] as const));
    await panel.addInitScript(`(() => {
      const none={addListener(){},removeListener(){}},store={token:'test'};
      window.chrome={storage:{local:{get:async()=>store,set:async x=>Object.assign(store,x)},session:{get:async()=>({}),set:async()=>{}}},
        tabs:{query:async()=>[{id:1,url:${JSON.stringify(url)},title:'Apply'}],
          get:async()=>({id:1,url:${JSON.stringify(url)},title:'Apply'}),onActivated:none,onUpdated:none},
        permissions:{contains:async()=>true},scripting:{executeScript:async({files,func,args=[]})=>{
          if(files){await window.__load();return [{frameId:0,documentId:'d1'}];}
          return [{result:await window.__run(func.toString(),args),frameId:0,documentId:'d1'}];}}};
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction("document.getElementById('fill').disabled === false");
    await panel.click('#fill');
    await panel.waitForFunction("document.getElementById('fill').disabled === false && document.getElementById('report').textContent.includes('Employee ID')",null,{timeout:20000})
      .catch(async e => {throw new Error(`${e.message}; panel: ${await panel.locator('#msg').textContent()}`);});
    assert.deepEqual(drafts.sort(),['shortwhy','why']);
    assert.deepEqual(queries,['?cached=1']);
    assert.equal(await form.locator('#why').inputValue(),'I edited while drafting');
    assert.equal(await form.locator('#edited').inputValue(),'My own answer');
    assert.match(await form.locator('#shortwhy').inputValue(),/Python and SQL/);
    assert.equal(await form.locator('[id$="--employeeId"]').inputValue(),'');
    assert.equal(await form.locator('[id$="--name"]').inputValue(),'');
    assert.equal(await form.locator('[id$="--dateSignedOn"]').inputValue(),'');
    assert.equal(await panel.locator('#review [data-id$="--name"]').count(),0,'no misleading signature box in the panel');
    assert.doesNotMatch(await panel.locator('#review').innerText(),/Language English|Decline to self-identify|No disability/);
    assert.equal(await form.evaluate('window.submits'),0);
    resolveTimeout = true;
    await panel.click('#fill');
    await panel.waitForFunction("document.getElementById('msg').textContent.includes('Loading your answers timed out')");
    assert.match(await form.locator('#shortwhy').inputValue(),/Python and SQL/);
    assert.equal(await form.evaluate('window.submits'),0);
  } finally {await browser.close();db.close();}
});
