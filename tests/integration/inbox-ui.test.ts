import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {chromium, type Route} from 'playwright';

test('Inbox ignores old sort and pagination responses after the view changes',async()=>{
 const bundle:any=await build({configFile:'apps/web/vite.config.ts',logLevel:'silent',build:{write:false,modulePreload:false}});
 const files=new Map<string,any>(bundle.output.map((f:any)=>['/'+f.fileName,f]));
 const browser=await chromium.launch();
 try{
  let todayLoads=0,needAnswer:any=null,importPolls=0,redrafts=0,importQueued=false;const linked:string[]=[],stateCalls:any[]=[];
  const page=await browser.newPage();let old:Route|undefined,more:Route|undefined;let oldReady!:()=>void,moreReady!:()=>void;const capturedOld=new Promise<void>(r=>{oldReady=r;}),capturedMore=new Promise<void>(r=>{moreReady=r;});
  const job=(id:string)=>({id,title:id,company:'Example',family:'data',arrangement:'remote',sponsorship:'unknown',seniority:'entry_level',availability:'open',sourceCount:1,firstSeenAt:Date.now()});
  const respond=(route:Route,title:string,cursor:string|null=null)=>route.fulfill({json:{jobs:[job(title)],total:2,nextCursor:cursor}});
  await page.route('http://studio.test/**',async route=>{
   const u=new URL(route.request().url());
   if(u.pathname==='/api/v1/jobs'){
    if(u.searchParams.has('cursor')){more=route;moreReady();return;}
    const sort=u.searchParams.get('sort');
    if(sort==='recommended'){old=route;oldReady();return;}
    return respond(route,sort==='company'?'Current company result':'Initial result',sort==='company'?'page2':null);
   }
   if(u.pathname==='/api/v1/jobs/workspace-test/application')return route.fulfill({json:{rows:[{id:'first',label:'First Name',value:'Pat',status:'fill',type:'text',required:true}],counts:{required:1,requiredReady:1,fields:1,filled:1,open:0},ready:true}});
   if(u.pathname==='/api/v1/jobs/workspace-test')return route.fulfill({json:{job:{...job('Workspace role'),url:'https://example.com/jobs/1'}}});
   // A submitted application (Calm Studio phase 5).
   if(u.pathname==='/api/v1/jobs/done-test')return route.fulfill({json:{job:{...job('Done role'),url:'https://example.com/jobs/2',userRevision:1,userState:'seen'}}});
   if(u.pathname==='/api/v1/jobs/done-test/tracking')return route.fulfill({json:{stage:{stage:'submitted',label:'Submitted'},events:[{kind:'submitted',at:Date.parse('2026-11-20T12:00:00Z'),evidence:'email',pdfSha256:'e514e03697e55f9f',packet:{jobVersion:{number:1},answers:[],coverPdfSha256:null}}],messages:[],contacts:[],followups:[],outreachFiles:[]}});
   if(u.pathname==='/api/v1/jobs/done-test/resume')return route.fulfill({json:{linked:{approved_at:Date.parse('2026-11-19T12:00:00Z')},triage:null}});
   if(u.pathname==='/api/v1/applications')return route.fulfill({json:{applications:[
     {id:'workspace-test',title:'Workspace role',company:'Example',stage:'ready',label:'Ready for review',activityAt:Date.now(),dispatch:{state:'outcome_unknown'},tab:'needs'},
     {id:'closed-job',title:'Earlier role',company:'Other company',stage:'rejected',label:'Rejected',activityAt:Date.now(),dispatch:null,tab:'closed'},
     {id:'held-job',title:'Stretch role',company:'Example',stage:'preparing',label:'Being prepared',activityAt:Date.now(),
       dispatch:null,tab:'held',earlyCareer:{status:'stretch',evidence:'3 years of experience.'}},
     // A job only in the Auto-apply queue: the server adds its row and stage (pipeline.ts).
     {id:'queued-only',title:'Queued role',company:'Queue Co',stage:'preparing',label:'Preparing',activityAt:Date.now(),dispatch:null,tab:'needs'},
   ].map(r=>({...r,next:{say:r.tab==='held'?'Held for fit':'Review the form.',section:r.dispatch?'tracking':'packet'}}))}});
   // One event when the dashboard connects (and no reconnect), as if a resume was drafted in the background.
   if(u.pathname==='/api/v1/events')return route.fulfill({contentType:'text/event-stream',body:'retry: 600000\ndata: {"kind":"resume_drafted","jobId":"d2","say":"Resume drafted","job":"Example · Draft 2","at":1}\n\n'});
   // Needs you: one question two queued applications ask; the save is one request.
   if(u.pathname==='/api/v1/needs/answer'){needAnswer=route.request().postDataJSON();return route.fulfill({json:{saved:2,left:[]}});}
   if(u.pathname==='/api/v1/needs')return route.fulfill({json:needAnswer?{questions:[],accounts:[],applications:2}:{applications:2,accounts:[],questions:[{key:'first office',label:'Which office do you prefer?',sensitive:false,eeo:false,page:false,type:'select',options:['Boston','Seattle'],value:null,source:null,
     jobs:[{jobId:'workspace-test',company:'Example',title:'Workspace role',fieldId:'q1',label:'Which office do you prefer?'},{jobId:'d2',company:'Example',title:'Draft 2',fieldId:'q9',label:'Which office do you prefer?'}]},
     {key:'why example',written:true,label:'Why Example?',sensitive:false,eeo:false,page:false,type:'textarea',value:null,source:null,jobs:[{jobId:'d2',company:'Example',title:'Draft 2',fieldId:'q2',label:'Why Example?'}]}]}});
   // ✦ Studio draft on a written question in Needs you: the job page's drafter, for the first job that asks it.
   if(u.pathname==='/api/v1/jobs/d2/application/draft')return route.fulfill({json:{value:'Your data pipelines match the reliability work I did at Copperfern.',evidence:'cut failed loads 31%',note:'Drafted'}});
   if(u.pathname==='/api/v1/today'){todayLoads++;}
   if(u.pathname==='/api/v1/counts')return route.fulfill({json:{stages:{needs:2,resume:1,ready:0,submitted:0},followupsDue:0,toDecide:7,state:{mode:'off',tone:'stopped',say:'Auto-apply is Off. Nothing is filled or sent until you choose Trial or On.',next:{say:'Approve 1 resume',href:'#applications/resume'}}}});
   if(u.pathname==='/api/v1/resumes/queue')return route.fulfill({json:{items:['d1','d2'].map(id=>({jobId:id,company:'Example',title:`Draft ${id}`,url:null,userRevision:1,verdict:'APPLY',fit:80,autoApply:false,texSha256:id.repeat(32),ok:true,fails:[],warnings:[],pages:1,mode:'balanced',coverage:null,prev:null,writing:false,redraftError:id==='d1'?'The new résumé did not pass its checks. [K-01]':null})).filter(x=>!linked.includes(x.jobId))}});
   if (/^\/api\/v1\/jobs\/d\d\/resume\/check$/.test(u.pathname)) return route.fulfill({json:{token:u.pathname.split('/')[4]}});
   if (/^\/api\/v1\/jobs\/d\d\/draft\.pdf$/.test(u.pathname)) return route.fulfill({contentType:'application/pdf',body:readFileSync('tests/fixtures/kb/examples/data_engineer_example.pdf')});
   if(u.pathname==='/api/v1/jobs/d1/resume/mode'){redrafts++;return route.fulfill({json:{mode:'aggressive',taskId:'t1'}});}
   if(/^\/api\/v1\/jobs\/d\d\/resume\/link$/.test(u.pathname)){linked.push(u.pathname.split('/')[4]);return route.fulfill({json:{ok:true}});}
   if(u.pathname==='/api/v1/today')return route.fulfill({json:{followups:[],readyToSubmit:[{job_id:'workspace-test',company:'Example',title:'Workspace role',next:{say:'Open the employer page and press Fill.',section:'packet'}}],unsent:[],needsResume:[{job_id:'liked1',company:'Liked Co',title:'Liked role',next:{say:'Prepare the resume.',section:'resume'}}],upcoming:0,toReview:[1,2,3,4,5,6,7].map(n=>({job_id:n===1?'workspace-test':'d'+n,company:'Example',title:'Draft '+n,tab:'resume',next:{say:'Review and approve the resume',section:'resume'}}))}});
   if(u.pathname==='/api/v1/auto')return route.fulfill({json:{mode:'trial',queue:[{job_id:'queued-only',company:'Queue Co',title:'Queued role',state:'left_for_you',reason:'2 required fields open',updated_at:Date.now(),tested:true}]}});
   if(u.pathname==='/api/v1/tasks'){
    if(u.searchParams.get('scope')!=='imports'||!importQueued)return route.fulfill({json:{tasks:[],jobs:[]}});
    const state=++importPolls===1?'queued':importPolls===2?'running':'succeeded';
    return route.fulfill({json:{
     tasks:[{id:'imp1',kind:'import',state,result:state==='succeeded'?{jobIds:['workspace-test']}:null,
      posting:{url:'https://job-boards.greenhouse.io/example/jobs/1',title:''}}],
     jobs:state==='succeeded'?[job('workspace-test')]:[],
    }});
   }
   // The top bar's search (full-text index): a person and a job for "pat".
   if(u.pathname==='/api/v1/search')return route.fulfill({json:{hits:[{kind:'person',ref:'Example',title:'Pat Lee Engineer Example',snippet:'',meta:'Engineer · Example'},{kind:'job',ref:'Initial result',title:'Initial result',snippet:'',meta:'Example'}]}});
   if(u.pathname==='/api/v1/targets')return route.fulfill({json:{targets:[],jobs:[]}});
  if(u.pathname==='/api/v1/startups')return route.fulfill({json:{day:'2026-12-09',perDay:5,done:0,listed:0,streak:0,today:[],followups:[],inMotion:[],pool:[],poolCount:0,setAside:[]}});
   if(u.pathname==='/api/v1/people')return route.fulfill({json:{people:[{id:'p1',name:'Pat Lee',company:'Example',role:'Engineer',relationship:'public',job_id:'workspace-test',roles:[{id:'workspace-test',title:'Workspace role'}],messages:[],sends:[],alsoWriting:[],next:'Write a first message'}]}});
   // Calm Studio phase 6: Prepare answers in place, and Save says so with Undo.
   if(u.pathname==='/api/v1/prepare')return route.fulfill({json:{batch:'b1',summary:'1 still being prepared',jobs:[]}});
   if(u.pathname.endsWith('/user-state')){stateCalls.push(route.request().postDataJSON());return route.fulfill({json:{ok:true}});}
   if(u.pathname==='/api/v1/sources')return route.fulfill({json:{sources:[]}});
   if(u.pathname==='/api/v1/stats')return route.fulfill({json:{total:2,inbox:2}});
   // A pasted link: queued, then read, then in (the box stopped checking after the first second).
   if(u.pathname==='/api/v1/imports'){importQueued=true;return route.fulfill({json:{taskId:'imp1'}});}
   if(u.pathname.startsWith('/api/'))return route.fulfill({status:503,json:{error:'Unavailable in fixture'}});
   const f=files.get(u.pathname==='/'?'/index.html':u.pathname);if(!f)return route.abort();
   return route.fulfill({body:f.type==='chunk'?f.code:f.source,contentType:/\.m?js$/.test(u.pathname)?'application/javascript':u.pathname.endsWith('.css')?'text/css':'text/html'});
  });
  await page.goto('http://studio.test/');
  // Nothing is clicked: the event puts a line in the activity list and Today loads itself again.
  // A change arrives: the top bar says Updating… until the view has reloaded (phase 7).
  await page.getByRole('status').filter({hasText:'Updating…'}).waitFor();
  for(let i=0;i<80&&todayLoads<2;i++)await page.waitForTimeout(100);
  await page.getByRole('status').filter({hasText:'Updating…'}).waitFor({state:'detached'});
  assert.ok(todayLoads>=2,`Today loaded ${todayLoads} time(s)`);
  // The line is on Activity (phase 3: the sidebar shows a chip, not the list), kept after moving pages.
  await page.evaluate(()=>{location.hash='#activity';});
  assert.equal(await page.getByRole('link',{name:'Resume drafted',exact:true}).getAttribute('href'),'#application/d2');
  await page.evaluate(()=>{location.hash='#today';});
  await page.keyboard.press('Tab');
  await page.getByRole('link',{name:'Skip to content'}).waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator(':focus').getAttribute('id'),'workspace-content');
  await page.getByRole('button',{name:'Import a job',exact:true}).focus();
  await page.keyboard.press('Enter');
  const dialog=page.getByRole('dialog',{name:'Bring an opportunity in'});
  await dialog.waitFor();
  assert.equal(await dialog.locator(':focus').count(),1);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await page.locator(':focus').innerText(),'Import a job');
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Jobs'}).click();
  // Deck and Inbox are one "To decide" tab (phase 4): List first, Deck by the switch, the last one used remembered.
  const jobsTabs=page.getByRole('navigation',{name:'Jobs',exact:true});
  assert.equal(await jobsTabs.getByRole('button',{name:/^To decide/}).getAttribute('aria-current'),'page');
  assert.equal(await jobsTabs.getByRole('button',{name:'Deck'}).count(),0,'no separate Deck tab');
  const mode=page.getByRole('group',{name:'How to decide'});
  assert.equal(await mode.getByRole('button',{name:'List'}).getAttribute('aria-pressed'),'true');
  await mode.getByRole('button',{name:/^Deck/}).click();
  await page.waitForURL(/#deck$/);
  assert.equal(await jobsTabs.getByRole('button',{name:/^To decide/}).getAttribute('aria-current'),'page','the deck is the same tab');
  await page.getByRole('group',{name:'How to decide'}).getByRole('button',{name:'List'}).click();
  await page.getByRole('button',{name:'Initial result',exact:true}).waitFor();
  const filters=page.locator('.filters>summary'); await filters.click();
  // Compact rows (under Filters): one line per job, a switch that remembers itself; back to comfortable for what follows.
  await page.getByRole('button',{name:'Compact rows'}).click();
  assert.equal(await page.locator('.job-list.dense').count(),1);
  assert.equal(await page.evaluate(()=>localStorage.getItem('studio.dense')),'1');
  await page.getByRole('button',{name:'Comfortable rows'}).click();
  assert.equal(await page.locator('.job-list.dense').count(),0);
  // One row of controls (phase 4): going elsewhere closes the filters; what you applied to is Pipeline's alone.
  await page.getByLabel('Search jobs').click();
  assert.equal(await page.getByRole('group',{name:'Filters'}).isVisible(),false);
  assert.equal(await page.getByRole('link',{name:/Submitted/}).count(),0);
  await Promise.all([page.waitForRequest(u=>new URL(u.url()).searchParams.get('sort')==='recommended'),page.getByLabel('Sort jobs').selectOption('recommended')]);
  await capturedOld;assert.ok(old);
  await page.getByLabel('Sort jobs').selectOption('company');
  await page.getByRole('button',{name:'Current company result',exact:true}).waitFor();
  await respond(old!,'Stale result');
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await page.getByRole('button',{name:'Stale result',exact:true}).count(),0);
  await page.getByRole('button',{name:'Load more opportunities'}).click();
  await page.getByRole('button',{name:'Loading more…'}).waitFor();await capturedMore;assert.ok(more);
  await page.getByLabel('Sort jobs').selectOption('found');
  await page.getByRole('button',{name:'Initial result',exact:true}).waitFor();
  await respond(more!,'Stale page');await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await page.getByRole('button',{name:'Stale page',exact:true}).count(),0);
  await filters.click();
  await page.getByRole('group',{name:'Filters'}).getByRole('button',{name:'Saved'}).waitFor();
  // Filter chips and one-line rows (Calm Studio phase 7): a chip filters and a second press clears it; the button counts what is on.
  const chips=page.getByRole('group',{name:'Filters'});
  await Promise.all([page.waitForRequest(r=>new URL(r.url()).searchParams.get('arrangement')==='remote'),chips.getByRole('button',{name:'Remote'}).click()]);
  assert.equal(await chips.getByRole('button',{name:'Remote'}).getAttribute('aria-pressed'),'true');
  assert.equal(await filters.innerText(),'Filters · 1 on');
  await Promise.all([page.waitForRequest(r=>new URL(r.url()).pathname==='/api/v1/jobs'&&!new URL(r.url()).searchParams.has('arrangement')),chips.getByRole('button',{name:'Remote'}).click()]);
  await page.getByRole('button',{name:'Initial result',exact:true}).waitFor();
  // The rest about a job is at the side, once: the first job's until you pick one.
  const facts=page.locator('.col-side .side-card');
  assert.equal(await facts.getByRole('heading').innerText(),'Initial result');
  await facts.getByRole('button',{name:'See details'}).waitFor(); // the list may be reloading
  assert.equal(await page.locator('.job-list [aria-current]').count(),0,'nothing is picked until you pick it, so A and S do nothing');
  // One button answers in place, one toast with Undo (Calm Studio phase 6).
  await page.keyboard.press('Escape'); assert.equal(await page.getByRole('group',{name:'Filters'}).isVisible(),false,'Escape closes the filters');
  await page.getByLabel('Pick Initial result to prepare').check();
  await page.getByRole('button',{name:'Prepare this application'}).click();
  await page.locator('.toasts').getByText('Preparing 1: 1 still being prepared.').waitFor();
  assert.equal(await page.getByLabel('Pick Initial result to prepare').isChecked(),false,'picks clear when Prepare starts, so leaving and coming back cannot prepare them twice');
  await page.getByRole('button',{name:'Save Initial result'}).click();
  const saved=page.locator('.toast',{hasText:'Initial result: Saved.'});await saved.waitFor();
  await saved.getByRole('button',{name:'Undo'}).click();
  await page.locator('.toasts').getByText('Undone.').waitFor();
  assert.deepEqual(stateCalls.map(c=>c.state),['saved','unread'],'Undo puts back the state it had');
  // Keys: J selects the first job, Enter opens its page over the list (the list stays underneath, inert, so J/K
  // keep moving through it), Escape closes it.
  await page.locator('h1').first().click();
  await page.keyboard.press('j');
  assert.equal(await page.locator('.job-list [aria-current]').count(),1);
  await page.keyboard.press('Enter');
  await page.getByRole('complementary',{name:'Job'}).waitFor();
  assert.match(page.url(),/#application\/Initial%20result$/);
  assert.equal(await page.locator('main').evaluate(m=>!!m.closest('[inert]')),true,'the list is still there, inert under the job page');
  await page.keyboard.press('Escape');
  await page.getByRole('complementary',{name:'Job'}).waitFor({state:'detached'});
  assert.deepEqual(await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button').allTextContents(),['Today','Jobs','Pipeline','People','Settings'],'five areas (phase 6, Dec 21)');
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Settings'}).click();
  // Settings in two parts: yours, then Studio's own.
  await page.locator('.workspace-subnav .subnav-heading').first().waitFor();
  assert.deepEqual(await page.locator('.workspace-subnav .subnav-heading').allTextContents(),['You','Studio']);
  // Everything about applying is one tab, outreach its own.
  assert.deepEqual((await page.locator('.workspace-subnav button').allTextContents()).map(t=>t.replace(/\s*\d+( [a-z ]+)?$/,'').trim()),['Profile & answers','Setup','Auto-apply','Outreach','Sources','System','Reports']);
  await page.getByRole('button',{name:'System',exact:true}).click();
  // Background work is on Activity (phase 3), opened from the sidebar's chip; System keeps its controls.
  await page.getByRole('heading',{name:'System status'}).waitFor();
  assert.equal(await page.getByText('No pending or failed work.').count(),0);
  await page.locator('.working-chip').click();
  await page.getByText('No pending or failed work.').waitFor();
  // The job page opens over the page you were on; its tabs keep what you typed.
  await page.evaluate(()=>{location.hash='#application/workspace-test';});
  const card=page.getByRole('complementary',{name:'Job'});
  await card.getByRole('heading',{name:'Workspace role'}).waitFor();
  assert.equal(await page.getByText('No pending or failed work.').count(),1,'the page underneath stays mounted');
  assert.equal(await card.getByRole('link',{name:'Employer page ↗'}).getAttribute('href'),'https://example.com/jobs/1');
  const tabs=card.getByRole('navigation',{name:'Application steps'}).getByRole('button');
  await card.getByText('Where it stands').waitFor(); assert.ok(await tabs.count()>=5);
  await card.getByRole('button',{name:/Questions/}).click();
  await card.getByLabel('First Name',{exact:true}).fill('Unsaved correction');
  await tabs.filter({hasText:'Fit'}).click();
  assert.equal(await card.getByLabel('First Name',{exact:true}).isVisible(),false,'one tab at a time');
  await card.getByRole('button',{name:/Questions/}).click();
  assert.equal(await card.getByLabel('First Name',{exact:true}).inputValue(),'Unsaved correction');
  assert.equal(await page.locator('a[target=_blank][href^="#"], a[target=_blank][href^="/"]').count(),0,"no Studio page opens in a new tab");
  await card.getByRole('button',{name:'Close the job (Esc)'}).click();
  await card.waitFor({state:'detached'});
  // A submitted job (Calm Studio phase 5): Log a reply is the next step, what led here is one line at the side, no fingerprints.
  await page.evaluate(()=>{location.hash='#application/done-test';});
  await card.getByRole('heading',{name:'Done role'}).waitFor();
  await card.getByRole('button',{name:'Log a reply'}).waitFor();
  await card.getByText('Submitted Nov 20 · resume approved Nov 19 · confirmed by email',{exact:true}).waitFor();
  assert.deepEqual((await tabs.allTextContents()).slice(-2),['People','Interview']);
  assert.equal(await card.getByRole('button',{name:'Skip'}).isVisible(),false,'Skip is in the ⋯ menu');
  await card.getByLabel('More actions').click(); await card.getByRole('button',{name:'Skip'}).waitFor();
  assert.equal(await card.getByText('e514e03697e5').count(),0,'no internal fingerprints');
  await card.getByRole('button',{name:'Close the job (Esc)'}).click();
  await card.waitFor({state:'detached'});
  await page.getByText('No pending or failed work.').waitFor();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Pipeline'}).click();
  // One list by stage: it opens on what needs you, and a job that is only in the Auto-apply queue is a row too.
  assert.equal(await page.getByRole('button',{name:/^Needs you 2/}).getAttribute('aria-current'),'page');
  await page.getByRole('link',{name:'Queued role',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Run Fill again'}).count(),1);
  assert.equal(await page.getByRole('link',{name:'Workspace role',exact:true}).getAttribute('href'),'#application/workspace-test/tracking');
  // Stages with nothing in them are hidden until you ask for them.
  assert.deepEqual((await page.locator('.stages button:not(.text-button)').allTextContents()).map(t=>t.trim()),['Needs you 2','Closed 1','Held for fit 1']);
  await page.getByRole('button',{name:'Show all stages'}).click();
  assert.equal(await page.locator('.stages button:not(.text-button)').count(),10); // with Already sent: same role
  await page.getByRole('button',{name:'Held for fit 1'}).click();
  await page.getByRole('link',{name:'Stretch role',exact:true}).waitFor();
  await page.getByText('Stretch · 3 years of experience.',{exact:true}).waitFor();
  const prepared=page.waitForRequest(r=>r.url().endsWith('/api/v1/prepare')&&r.method()==='POST');
  await page.getByRole('button',{name:'Prepare this stretch',exact:true}).click();
  assert.deepEqual((await prepared).postDataJSON(),{jobIds:['held-job']});
  await page.getByRole('button',{name:/^Closed 1/}).click();
  await page.getByRole('link',{name:'Earlier role',exact:true}).waitFor();
  await page.getByLabel('Find an application').fill('Example');
  assert.equal(await page.getByRole('link',{name:'Earlier role',exact:true}).count(),0);
  await page.setViewportSize({width:320,height:844});
  const nav=page.getByRole('button',{name:'Toggle navigation'});
  await page.locator('.sidebar').waitFor({state:'hidden'});
  await nav.click();
  // Startups is a tab of People (phase 6).
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'People'}).click();
  await page.getByRole('navigation',{name:'People',exact:true}).getByRole('button',{name:'Startups'}).click();
  await page.getByRole('region',{name:"Today's startups at a glance"}).waitFor();
  assert.match(page.url(),/#startups$/);
  // Today: one row per application, each with its status and one next step, opening the job at that step.
  await page.goto('http://studio.test/#today');
  const apps=page.locator('#workspace-content');
  await apps.getByRole('heading',{name:'Next steps',exact:true}).waitFor();
  // One row of numbers, in Pipeline's words, each opening its list.
  // First Studio's state and the one next action, then the numbers (phase 3).
  const now=page.getByRole('region',{name:'Studio now'});
  assert.match(await now.innerText(),/Find a job and apply\n[^]*Stopped Auto-apply is Off\./);
  assert.match((await now.getByRole('link',{name:'Start'}).getAttribute('href'))!,/^#today\/\w+$/); // one button: the first kind of work
  assert.ok(await page.evaluate(()=>{const [a,b,c]=['.stage','.row','.counts-row'].map(q=>document.querySelector(q)!);
    return !!(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING)&&!!(b.compareDocumentPosition(c)&Node.DOCUMENT_POSITION_FOLLOWING);}),'state, then next steps, then the numbers at the side');
  const row=page.getByRole('navigation',{name:'Where things stand'});
  await row.locator('a[href="#applications/needs"] b',{hasText:/^2$/}).waitFor();
  assert.equal(await row.locator('a[href="#inbox"]').innerText().then(t=>t.replace(/\s+/g,' ')),'7 To decide');
  assert.equal(await apps.getByRole('link',{name:'Example · Workspace role',exact:true}).count(),1,'ready and also a resume to review: listed once');
  // A job the fit check liked but you never picked isn't on Today: one line sends you to the Inbox.
  assert.equal(await apps.getByRole('link',{name:/Liked role/}).count(),0);
  await apps.getByText('1 of your 7 jobs to decide are ones the fit check likes').waitFor();
  assert.equal(await apps.getByRole('link',{name:'Pick',exact:true}).getAttribute('href'),'#inbox');
  assert.equal(await apps.getByRole('link',{name:'Example · Workspace role',exact:true}).getAttribute('href'),'#application/workspace-test/packet');
  await apps.locator('[data-job-id="d2"]').first().getByText('Review and approve the resume · 2 questions open').waitFor();
  // Resumes in a batch: the row's Resume to approve opens them (the separate "Faster in a batch" line is gone).
  assert.equal(await page.getByRole('navigation',{name:'Where things stand'}).locator('a',{hasText:'Resume to approve'}).getAttribute('href'),'#applications/resume');
  assert.equal(await page.getByRole('navigation',{name:'Where things stand'}).locator('a',{hasText:'Needs you'}).getAttribute('href'),'#applications/needs');
  // Needs you is on Pipeline, one group per application: the shared question is under both, the first group is
  // open and names the other application it also saves on; its answer saves on both.
  // Pipeline as a board (phase 5): the main stages side by side, each job in its one stage; List brings the tabs back.
  await page.goto('http://studio.test/#applications');
  await page.getByRole('group',{name:'Pipeline view'}).getByRole('button',{name:'Board'}).click();
  const board=page.getByLabel('Pipeline board');
  await board.getByRole('region',{name:'Needs you'}).getByRole('link',{name:/Workspace role/}).waitFor();
  assert.equal(await board.getByText('Earlier role').count(),0,'closed jobs stay in the list');
  await page.getByRole('group',{name:'Pipeline view'}).getByRole('button',{name:'List'}).click();
  await page.getByRole('navigation',{name:'Stage'}).waitFor();
  // Needs you opens on the applications; the questions are one press away, one application at a time.
  await page.goto('http://studio.test/#applications/needs');
  await page.getByRole('link',{name:'Queued role',exact:true}).waitFor();
  assert.equal(await page.getByRole('region',{name:'Needs you'}).count(),0,'no questions above the applications');
  await page.getByRole('link',{name:'Answer them'}).click();
  const needsCard=page.getByRole('region',{name:'Needs you'}),firstJob=needsCard.getByRole('region',{name:"One application's questions"});
  await firstJob.getByText('1 of 2',{exact:true}).waitFor();
  assert.equal(await firstJob.getByRole('link',{name:'Example · Draft 2'}).getAttribute('href'),'#application/d2/answers');
  // ✦ Studio draft only on the written question: go to the second application, draft, and the box holds it.
  assert.equal(await firstJob.getByRole('button',{name:'✦ Studio draft'}).count(),0,'not on a list question');
  await firstJob.getByRole('button',{name:'Later'}).click();
  await firstJob.getByText('2 of 2',{exact:true}).waitFor();
  await firstJob.getByRole('button',{name:'✦ Studio draft'}).click();
  await page.waitForFunction(()=>(document.querySelector('textarea[aria-label="Why Example?"]') as HTMLTextAreaElement|null)?.value.includes('Copperfern'));
  await firstJob.getByRole('button',{name:'Later'}).click();
  await firstJob.getByText('1 of 2',{exact:true}).waitFor();
  await firstJob.getByLabel('Which office do you prefer?').selectOption('Seattle');
  await firstJob.getByRole('button',{name:'Save 1 answer'}).click();
  await page.getByText('Saved 1 answer for Example.').waitFor();
  assert.deepEqual(needAnswer,{key:'first office',value:'Seattle'},'one call, the first card only');
  assert.equal(await page.getByRole('region',{name:'Needs you'}).count(),0,'answered: the card is gone');
  // Review resumes is Pipeline's Resume to approve tab (old links land there): approved beside its PDF, and the next
  // one takes its place.
  await page.goto('http://studio.test/#resumes');
  await page.waitForURL(/#applications\/resume$/);
  await page.getByText('Example · Draft d1').waitFor();
  // A failed redraft says why; pressing again says one is being written, and can't ask for a second.
  await page.getByText('The last redraft failed: The new résumé did not pass its checks. [K-01]').waitFor();
  await page.getByRole('button',{name:'Aggressive',exact:true}).click();
  await page.getByText('A new draft is being written.').waitFor();
  assert.ok(await page.getByRole('button',{name:'Aggressive',exact:true}).isDisabled());
  assert.equal(await page.getByText('The last redraft failed').count(),0);
  assert.equal(redrafts,1);
  const nextPdf = page.locator('.preloaded-resume canvas[aria-label="Checked resume for Example"]');
  await nextPdf.waitFor({state:'attached'});
  await nextPdf.evaluate(el=>el.setAttribute('data-fixture-preloaded','yes'));
  await page.getByRole('button',{name:'Approve resume'}).click();
  await page.getByText('Example · Draft d2').waitFor();
  await page.getByText('Ready to approve',{exact:true}).waitFor();
  assert.equal(await page.locator('figure:not(.preloaded-resume) canvas[data-fixture-preloaded="yes"]').count(),1);
  // A second click from the same mouse gesture must not approve the newly visible draft.
  await page.getByRole('button',{name:'Approve resume'}).dispatchEvent('click',{detail:2});
  assert.deepEqual(linked,['d1']);
  // A job on Today opens beside it, at its next step.
  await page.goto('http://studio.test/#today');
  await apps.getByRole('link',{name:'Example · Workspace role',exact:true}).click();
  await page.getByRole('complementary',{name:'Job'}).getByRole('heading',{name:'Workspace role'}).waitFor();
  assert.match(page.url(),/#application\/workspace-test\/packet$/);
  await page.goto('http://studio.test/#review/workspace-test/application');
  await page.getByLabel('First Name',{exact:true}).waitFor();
  assert.match(page.url(),/#application\/workspace-test\/answers$/);
  await page.goto('http://studio.test/#tasks');
  await page.getByText('No pending or failed work.').waitFor();
  await page.goto('http://studio.test/#people/Example');
  await page.getByText('Contacts at Example').waitFor();
  // A person is one line with their job as a link; the filters count by next step; the top bar finds jobs and people.
  // In a window this narrow the conversation opens under the row you press.
  assert.equal(await page.locator('.people-page .side-card').count(),0);
  await page.getByRole('button',{name:'Pat Lee',exact:true}).click();
  await page.locator('.people-page').getByRole('heading',{name:'Pat Lee'}).waitFor();
  assert.equal(await page.locator('.people-page .row').getByRole('link',{name:'Workspace role'}).getAttribute('href'),'#application/workspace-test');
  await page.getByRole('button',{name:/To write 1/}).waitFor();
  assert.equal(await page.locator('.people-company>h3').count(),0,'one company asked for: no company heading');
  await page.getByRole('button',{name:/Waiting 0/}).click();
  await page.getByText('No people match here.').waitFor();
  await page.goto('http://studio.test/#people');
  await page.getByRole('navigation',{name:'People filters'}).getByRole('button',{name:/^All/}).click();
  // Find, don't scroll: one folding group per company with its count and roles; "/" jumps to the find box,
  // and a search says how many match and opens the company.
  const group=page.locator('details.fold-group#people-example');
  assert.equal((await group.locator(':scope > summary').innerText()).replace(/\s+/g,' ').trim(),'› Example 1 person · for Workspace role');
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(()=>(document.activeElement as HTMLInputElement)?.closest('label')?.querySelector('.sr-only')?.textContent),'Find a person');
  await page.keyboard.type('pat lee');
  await page.getByRole('status').filter({hasText:'1 of 1'}).waitFor();
  assert.equal(await group.getAttribute('open'),'');
  await page.getByLabel('Search everything').fill('pat');
  assert.equal(await page.locator('.global-results').getByRole('link',{name:/Pat Lee/}).getAttribute('href'),'#people/Example');
  assert.equal(await page.locator('.global-results').getByRole('link',{name:/Initial result/}).getAttribute('href'),'#application/Initial%20result');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  // One pasted link: the box keeps checking until the job is in, then opens its page by itself.
  await page.getByRole('button',{name:'Import a job',exact:true}).click();
  await page.getByLabel(/Job links/).fill('https://job-boards.greenhouse.io/example/jobs/1');
  await page.getByRole('button',{name:'Import job',exact:true}).click();
  await page.getByText('The job opens when it is in.').waitFor();
  await page.getByRole('complementary',{name:'Job'}).getByRole('heading',{name:'Workspace role'}).waitFor();
  assert.equal(importPolls,3,'checked until it was in');
  assert.equal(await page.getByRole('dialog',{name:'Bring an opportunity in'}).count(),0,'the import box closed');
 }finally{await browser.close();}
});
