import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store,makeRole} from '../../apps/server/src/store.ts';
import {Worker,untriaged} from '../../apps/server/src/worker.ts';
import {classify} from '../../apps/server/src/classify.ts';
import {createApp} from '../../apps/server/src/api.ts';
function fixture(){const dir=mkdtempSync(join(tmpdir(),'discovery-test-'));const db=database(join(dir,'discovery.sqlite'));const store=new Store(db);return {dir,db,store,close(){db.close();rmSync(dir,{recursive:true,force:true});}};}
function post(id:number,title='Data Engineer I',content='0-2 years of experience required. We provide visa sponsorship.') {return {id,internal_job_id:id+1000,title,location:{name:'Chicago, IL, United States'},absolute_url:`https://job-boards.greenhouse.io/example/jobs/${id}`,content,first_published:'2026-09-28T12:00:00Z',updated_at:'2026-09-28T12:00:00Z'};}
function mockFeed(items:any[],meta?:number){return async (url:string)=>{if(url==='https://example.com/careers')return {body:'<a href="https://job-boards.greenhouse.io/example">Open jobs</a>',url,status:200};if(url.includes('boards-api.greenhouse.io'))return {body:JSON.stringify({jobs:items,meta:{total:meta??items.length}}),url,status:200};throw Error('Unexpected URL '+url);};}
async function run(store:Store,items:any[],meta?:number){const source=store.addBoard('Example','example','https://example.com/careers');const taskId=store.enqueue('collect',source,`${Date.now()}-${Math.random()}`);const task=store.claim('test-worker')!;await new Worker(store,mockFeed(items,meta)).run(task);return {source,taskId};}
test('classification preserves sponsorship, required/preferred years, and unknown geography',()=>{
  const role=makeRole({title:'Data Engineer I',company:'Example',location:'Remote',text:'1 year of experience required. 5 years preferred. We may provide visa sponsorship for eligible roles.'});const result=classify(role);
  assert.equal(result.seniority,'entry_level');assert.equal(result.requiredYears,1);assert.equal(result.sponsorship,'conditional');assert.equal(result.geography,'unresolved');
  assert.equal(classify(makeRole({title:'Software Engineer',company:'Example',text:'Do you require sponsorship?',location:'Remote'})).sponsorship,'unknown');
  assert.equal(classify(makeRole({title:'Software Engineer',company:'Example',text:'We do not offer visa sponsorship.',location:'Canada only'})).sponsorship,'explicit_no');
  const overseas=classify(makeRole({title:'Software Engineer II',company:'Example',text:'Non-optional: learn quickly.',location:'Beijing, China'}));
  assert.equal(overseas.geography,'explicit_conflict');assert.equal(overseas.sponsorship,'unknown');assert.equal(overseas.reasons.find(r=>r.field==='sponsorship')?.excerpt,'No current sponsorship statement found.');
  assert.equal(makeRole({title:'Product Designer, AI Models',company:'Example',text:'',location:'US'}).family,'other');
  assert.equal(makeRole({title:'HRIS Analyst',company:'Example',text:'',location:'US'}).family,'other');
  // Words naming the field between "years of" and "experience" still count (Distyl: "5+ years of software engineering experience").
  const yrs=(text:string)=>classify(makeRole({title:'AI Engineer',company:'Example',text,location:'US'})).requiredYears;
  assert.equal(yrs('5+ years of software engineering experience'),5);assert.equal(yrs('2 years of hands-on Python/SQL experience'),2);assert.equal(yrs('3 years experience in data'),3);
  assert.equal(yrs('Our 10 years of customer trust matter. Experience with Python.'),null);
  assert.equal(yrs("Bachelor's degree, OR 3+ years of relevant work experience"),null);assert.equal(yrs("Bachelor's degree or equivalent experience (High School diploma plus 4 years of relevant work experience)."),null);
  assert.equal(yrs("1+ years relevant experience and a Bachelor's degree OR Any equivalent combination of education and experience."),1);assert.equal(yrs("Bachelor's degree with 2 years of relevant experience OR Master's degree"),null);
});
test('feed replay, changed content, separate requisitions and restart',async()=>{const f=fixture();try{
  const first=await run(f.store,[post(101),post(102)]);assert.equal(f.store.jobs().length,2);assert.equal(f.store.jobs()[0].authenticity,'employer_verified');
  const ids=f.store.jobs().map(j=>j.id).sort();await run(f.store,[post(101),post(102)]);assert.equal(f.store.jobs().length,2);assert.deepEqual(f.store.jobs().map(j=>j.id).sort(),ids);
  assert.equal((f.db.prepare('SELECT count(*) n FROM job_versions').get() as any).n,2);
  // An unchanged replay refreshes each job's assessment instead of adding a row per run; one job reads like the list.
  const assessed=(f.db.prepare('SELECT count(*) n FROM assessments').get() as any).n;await run(f.store,[post(101),post(102)]);assert.equal((f.db.prepare('SELECT count(*) n FROM assessments').get() as any).n,assessed);
  assert.deepEqual(f.store.job(ids[0]),f.store.jobs().find(j=>j.id===ids[0]));
  await run(f.store,[post(101,'Data Engineer I','1 year of experience. We offer visa sponsorship.'),post(102)]);
  assert.equal((f.db.prepare('SELECT count(*) n FROM job_versions').get() as any).n,3);
  assert.equal((f.db.prepare('SELECT count(*) n FROM document_versions WHERE document_id=(SELECT id FROM source_documents WHERE external_key=?)').get('101') as any).n,2);
  const path=join(f.dir,'discovery.sqlite');f.db.close();const reopened=database(path);try{const restored=new Store(reopened);assert.equal(restored.jobs().length,2);}finally{reopened.close();}
}finally{rmSync(f.dir,{recursive:true,force:true});}});
test('partial inventory preserves open status, complete omission marks only not listed',async()=>{const f=fixture();try{
  await run(f.store,[post(101),post(102)]);await run(f.store,[post(101)],2);assert.equal(f.store.jobs().filter(j=>j.availability==='open').length,2);
  await run(f.store,[post(101)]);assert.equal(f.store.jobs().filter(j=>j.availability==='not_listed').length,1);
}finally{f.close();}});
test('manual Greenhouse import joins exact source identity without another card',async()=>{const f=fixture();try{
  await run(f.store,[post(101)]);const key='manual-123456';const taskId=f.store.enqueue('import','manual',key,{url:'https://job-boards.greenhouse.io/example/jobs/101'});
  const t=f.store.claim('manual-test')!;await new Worker(f.store,async url=>({body:JSON.stringify({...post(101),company_name:'Example'}),url,status:200})).run(t);
  assert.equal((f.db.prepare('SELECT state FROM tasks WHERE id=?').get(taskId) as any).state,'succeeded');assert.equal(f.store.jobs().length,1);assert.equal(f.store.jobs()[0].sourceCount,2);
}finally{f.close();}});
test('request replay and state revisions work through HTTP',async()=>{const f=fixture();const app=await createApp(f.store);try{
  const headers={'host':'127.0.0.1:4328','content-type':'application/json','idempotency-key':'test-key-123'};const body={title:'Data Engineer I',company:'Example',location:'Chicago, IL',text:'We provide visa sponsorship. 1 year of experience.'};
  const one=await app.inject({method:'POST',url:'/api/v1/imports',headers,payload:body});assert.equal(one.statusCode,202);const two=await app.inject({method:'POST',url:'/api/v1/imports',headers,payload:body});assert.equal(two.json().taskId,one.json().taskId);
  const clash=await app.inject({method:'POST',url:'/api/v1/imports',headers,payload:{...body,title:'Different'}});assert.equal(clash.statusCode,409);
  await new Worker(f.store).tick();const job=f.store.jobs()[0];assert.ok(job);const saved=await app.inject({method:'PUT',url:`/api/v1/jobs/${job.id}/user-state`,headers,payload:{state:'saved',revision:1}});assert.equal(saved.statusCode,200);
  const stale=await app.inject({method:'PUT',url:`/api/v1/jobs/${job.id}/user-state`,headers,payload:{state:'dismissed',revision:1}});assert.equal(stale.statusCode,409);
}finally{await app.close();f.close();}});
test('expired worker loses its write lease and replacement can finish',()=>{const f=fixture();try{
  const source=f.store.addBoard('Example','example','https://example.com/careers');f.store.enqueue('collect',source,'lease-check');const first=f.store.claim('worker-a')!;
  f.db.prepare('UPDATE tasks SET lease_until=? WHERE id=?').run(Date.now()-1,first.id);
  const replacement=f.store.claim('worker-b')!;assert.equal(replacement.id,first.id);assert.equal(replacement.lease_generation,first.lease_generation+1);
  assert.throws(()=>f.store.startRun(first,source),/lease no longer valid/);
  const run=f.store.startRun(replacement,source);f.store.finishRun(replacement,run,'complete',[]);f.store.complete(replacement,{count:0});
  assert.equal((f.db.prepare('SELECT state FROM tasks WHERE id=?').get(first.id) as any).state,'succeeded');
}finally{f.close();}});
test('backup restores a consistent database with source evidence',async()=>{const f=fixture();try{
  await run(f.store,[post(101)]);const backup=join(f.dir,'backup.sqlite');await f.db.backup(backup);const restored=database(backup);
  try{assert.equal((restored.prepare('PRAGMA integrity_check').get() as any).integrity_check,'ok');assert.equal((restored.pragma('foreign_key_check') as unknown[]).length,0);assert.equal(new Store(restored).jobs().length,1);assert.ok((restored.prepare('SELECT payload FROM document_versions WHERE payload IS NOT NULL LIMIT 1').get() as any).payload);}
  finally{restored.close();}
}finally{f.close();}});
test('a board collection queues one triage per new entry-level inbox job, never again on the next run',async()=>{const f=fixture();try{
  const items=[post(101),post(102,'Senior Data Engineer'),post(103,'Account Executive'),post(104,'Data Engineer','You will build pipelines in Python and SQL. We provide visa sponsorship.')];
  const collect=async()=>{const source=f.store.addBoard('Example','example','https://example.com/careers');f.store.enqueue('collect',source,`${Date.now()}-${Math.random()}`);await new Worker(f.store,mockFeed(items),{autoTriage:true}).run(f.store.claim('test-worker')!);};
  await collect();await collect();
  const queued=(f.db.prepare("SELECT entity_id FROM tasks WHERE kind='triage' ORDER BY rowid").all() as any[]).map(t=>f.store.job(t.entity_id)?.title);
  assert.deepEqual(queued,['Data Engineer I','Data Engineer'],'a posting silent about seniority is triaged too');
  assert.equal(f.store.jobs().find(j=>j.title==='Data Engineer')!.seniority,'unknown');
  // The hourly sweep: a relevant job without a triage event gets one, whatever happened to its task.
  assert.deepEqual(untriaged(f.store).map(j=>j.title).sort(),['Data Engineer','Data Engineer I'].filter(t=>!f.db.prepare("SELECT 1 FROM job_events e WHERE e.kind='triage' AND e.job_id=?").get(f.store.jobs().find(j=>j.title===t)!.id)));
}finally{f.close();}});
test('an import finishes at once and queues its triage as a task; a failed triage keeps its error',async()=>{const f=fixture();try{
  const taskId=f.store.enqueue('import','manual','import-key-1',{title:'Data Engineer I',company:'Example',location:'Chicago, IL',text:'1 year of experience.'});
  await new Worker(f.store,undefined,{autoTriage:true}).run(f.store.claim('test-worker')!);
  assert.equal((f.db.prepare('SELECT state FROM tasks WHERE id=?').get(taskId) as any).state,'succeeded');
  const jobId=f.store.jobs()[0].id;assert.equal((f.db.prepare("SELECT entity_id FROM tasks WHERE kind='triage'").get() as any).entity_id,jobId);
  f.db.prepare("UPDATE tasks SET entity_id='no-such-job' WHERE kind='triage'").run();
  await new Worker(f.store).run(f.store.claim('test-worker')!);
  const t=f.db.prepare("SELECT state,last_error_json FROM tasks WHERE kind='triage'").get() as any;assert.equal(t.state,'failed');assert.match(t.last_error_json,/Job not found/);
}finally{f.close();}});
test('the inbox sorts by recommendation, posting date or company, and pages the same way for each',async()=>{const f=fixture();const app=await createApp(f.store);try{
  await run(f.store,[{...post(101,'Data Engineer I'),first_published:'2026-09-01T12:00:00Z'},{...post(102,'Data Engineer II'),first_published:'2026-09-20T12:00:00Z'},{...post(103,'Analytics Engineer'),first_published:'2026-09-10T12:00:00Z'}]);
  const byTitle=Object.fromEntries(f.store.jobs().map(j=>[j.title,j.id]));const headers={host:'127.0.0.1:4328'};
  f.store.event(byTitle['Data Engineer I'],'triage',{verdict:'APPLY',priority:'HIGH (90/100)'});f.store.event(byTitle['Data Engineer II'],'triage',{verdict:'SKIP',priority:'LOW (10/100)'});
  const list=async(q:string)=>(await app.inject({method:'GET',url:`/api/v1/jobs?view=relevant&fit=all&${q}`,headers})).json();
  // The fit check's skip is out of To decide by default; fit=all lists it last, as here.
  assert.deepEqual((await app.inject({method:'GET',url:'/api/v1/jobs?view=relevant',headers})).json().jobs.map((j:any)=>j.title),['Analytics Engineer','Data Engineer I']);
  assert.equal((await list('')).sort,'recent','To decide opens on the newest posting');
  const rec=await list('sort=recommended');assert.deepEqual(rec.jobs.map((j:any)=>j.title),['Data Engineer I','Analytics Engineer','Data Engineer II']);assert.equal(rec.jobs[0].fitVerdict,'APPLY');
  assert.deepEqual((await list('sort=recent')).jobs.map((j:any)=>j.title),['Data Engineer II','Analytics Engineer','Data Engineer I']);
  const first=await list('sort=recent&limit=2');assert.equal(first.total,3);const rest=await list(`sort=recent&limit=2&cursor=${first.nextCursor}`);assert.deepEqual(rest.jobs.map((j:any)=>j.title),['Data Engineer I']);assert.equal(rest.nextCursor,null);
  assert.equal((await list('sort=company')).jobs.length,3);assert.equal((await app.inject({method:'GET',url:'/api/v1/jobs?cursor=bad',headers})).statusCode,400);
}finally{await app.close();f.close();}});
test('Ashby and Lever boards: collected, verified from the careers page, posting links join the same job, a removed posting is not listed',async()=>{const f=fixture();try{
  const ashby={id:'A906A364-236D-4C41-A844-DCED0C394936',title:'Software Engineer I',location:'San Francisco',secondaryLocations:[{location:'New York'}],publishedAt:'2026-10-01T12:00:00Z',isListed:true,isRemote:false,workplaceType:'Hybrid',jobUrl:'https://jobs.ashbyhq.com/Distyl/a906a364-236d-4c41-a844-dced0c394936',descriptionHtml:'<p>0-2 years of experience. We sponsor visas.</p>'};
  const hidden={...ashby,id:'b906a364-236d-4c41-a844-dced0c394936',title:'Hidden role',isListed:false};
  const lever=(id:string)=>({id,text:'Data Engineer',categories:{location:'Chicago, IL',allLocations:['Chicago, IL']},workplaceType:'onsite',createdAt:Date.parse('2026-10-05T12:00:00Z'),hostedUrl:`https://jobs.lever.co/acme/${id}`,description:'<div>New grads welcome. 1 year of experience.</div>',lists:[{text:'What you will do',content:'<li>Build pipelines</li>'}]});
  let leverPosts=[lever('11111111-2222-3333-4444-555555555555'),lever('66666666-2222-3333-4444-555555555555')];
  const fetcher=async(url:string)=>{
    if(url==='https://distyl.ai/careers')return {body:'<script src="https://jobs.ashbyhq.com/Distyl/embed"></script>',url,status:200};
    if(url==='https://acme.com/jobs')return {body:'<a href="https://jobs.lever.co/acme">Jobs</a>',url,status:200};
    if(url.startsWith('https://api.ashbyhq.com/posting-api/job-board/distyl'))return {body:JSON.stringify({jobs:[ashby,hidden]}),url,status:200};
    if(url==='https://api.lever.co/v0/postings/acme?mode=json')return {body:JSON.stringify(leverPosts),url,status:200};
    throw Error('Unexpected URL '+url);};
  const collect=async(source:string)=>{f.store.enqueue('collect',source,`${Math.random()}`);await new Worker(f.store,fetcher as any).run(f.store.claim('w')!);};
  const a=f.store.addBoard('Distyl','Distyl','https://distyl.ai/careers','ashby'),l=f.store.addBoard('Acme','acme','https://acme.com/jobs','lever');
  await collect(a);await collect(l);
  const jobs=f.store.jobs();assert.equal(jobs.length,3);
  const dj=jobs.find(j=>j.company==='Distyl')!;assert.equal(dj.arrangement,'hybrid');assert.equal(dj.availability,'open');assert.equal(dj.authenticity,'employer_verified');assert.equal(dj.location,'San Francisco; New York');assert.equal(dj.publishedAt,Date.parse('2026-10-01T12:00:00Z'));assert.deepEqual(dj.provider,{board:'distyl',id:'a906a364-236d-4c41-a844-dced0c394936',ats:'ashby'});
  const lj=jobs.filter(j=>j.company==='Acme');assert.equal(lj.length,2);assert.equal(lj[0].arrangement,'onsite');assert.match(lj[0].description,/Build pipelines/);
  assert.deepEqual(makeRole({title:'x',company:'Distyl',text:'x',url:'https://jobs.ashbyhq.com/Distyl/a906a364-236d-4c41-a844-dced0c394936/application'}).provider,dj.provider);
  leverPosts=[leverPosts[0]];await collect(l);
  assert.deepEqual(f.store.jobs().filter(j=>j.company==='Acme').map(j=>j.availability).sort(),['not_listed','open']);
  assert.ok(f.store.sources().every(s=>s.verified));
}finally{f.close();}});
test('SimplifyJobs list: queues each new software/AI posting on a readable board once, newest first; Ashby and Lever links import through their APIs',async()=>{const f=fixture();try{
  const now=Date.now(),day=86400,s=now/1000;
  const row=(o:any)=>({active:true,is_visible:true,category:'Software',company_name:'Acme',title:'Software Engineer, New Grad',sponsorship:'Other',date_posted:s-day,url:'https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555?lever-source=simplify',...o});
  const rows=[row({}),row({url:'https://jobs.ashbyhq.com/Distyl/a906a364-236d-4c41-a844-dced0c394936',company_name:'Distyl',category:'AI/ML/Data',title:'AI Engineer',date_posted:s-60}),
    row({url:'https://x.com/1',title:'Hardware Engineer',category:'Hardware'}),row({url:'https://careers.example.com/2'}),row({url:'https://jobs.lever.co/acme/3',active:false}),
    row({url:'https://jobs.lever.co/acme/4',date_posted:s-9*day}),row({url:'https://jobs.lever.co/acme/5',sponsorship:'U.S. Citizenship is Required'}),row({url:'https://jobs.lever.co/acme/6',title:'Product Manager'})];
  const ashby={id:'A906A364-236D-4C41-A844-DCED0C394936',title:'AI Engineer',location:'San Francisco',jobUrl:'https://jobs.ashbyhq.com/Distyl/a906a364-236d-4c41-a844-dced0c394936',descriptionHtml:'<p>New grads. We sponsor visas.</p>',isListed:true};
  const lever={id:'11111111-2222-3333-4444-555555555555',text:'Software Engineer, New Grad',categories:{location:'Chicago, IL'},hostedUrl:'https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555',description:'<div>New grads welcome.</div>',lists:[]};
  const fetcher=async(url:string,_s?:AbortSignal,limit?:number)=>{
    if(url.includes('SimplifyJobs')){assert.ok(limit!>13*1024*1024);return {body:JSON.stringify(rows),url,status:200};}
    if(url.startsWith('https://api.ashbyhq.com/posting-api/job-board/distyl'))return {body:JSON.stringify({jobs:[ashby]}),url,status:200};
    if(url==='https://api.lever.co/v0/postings/acme/11111111-2222-3333-4444-555555555555?mode=json')return {body:JSON.stringify(lever),url,status:200};
    throw Error('Unexpected URL '+url);};
  const list=async()=>{f.store.enqueue('list','simplify-newgrad',`${Math.random()}`);await new Worker(f.store,fetcher as any).run(f.store.claim('w')!);};
  await list();
  const queued=()=>(f.store.db.prepare("SELECT payload_json p FROM tasks WHERE kind='import' ORDER BY created_at,rowid").all() as {p:string}[]).map(r=>JSON.parse(r.p));
  assert.deepEqual(queued().map(p=>p.company),['Distyl','Acme']);
  assert.equal(queued()[1].url,'https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555');
  for(let i=0;i<2;i++){const t=f.store.claim('w')!;assert.equal(t.kind,'import');await new Worker(f.store,fetcher as any).run(t);}
  await list();assert.equal(queued().length,2,'a link is queued once ever');
  const jobs=f.store.jobs();assert.deepEqual(jobs.map(j=>j.company).sort(),['Acme','Distyl']);
  assert.equal(jobs.find(j=>j.company==='Distyl')!.provider!.ats,'ashby');assert.match(jobs.find(j=>j.company==='Acme')!.description,/New grads welcome/);
}finally{f.close();}});

test('the inbox splits into To apply, Applied, In review and Closed; a submitted job leaves To apply and its count',async()=>{const f=fixture();const app=await createApp(f.store);try{
  await run(f.store,[post(101,'Data Engineer I'),post(102,'Data Engineer II'),post(103,'Analytics Engineer'),post(104,'Data Analyst'),post(105,'Software Engineer I')]);
  const id=Object.fromEntries(f.store.jobs().map(j=>[j.title,j.id]));const headers={host:'127.0.0.1:4328'};
  const get=async(u:string)=>(await app.inject({method:'GET',url:u,headers})).json();
  const titles=async(q:string)=>(await get(`/api/v1/jobs?view=relevant&${q}`)).jobs.map((j:any)=>j.title).sort();
  f.store.event(id['Data Engineer II'],'submitted',{evidence:'confirmation_page'});
  f.store.event(id['Analytics Engineer'],'submitted',{evidence:'user_report'});f.store.event(id['Analytics Engineer'],'reply_received',{});
  f.store.event(id['Data Analyst'],'status',{status:'rejected'});
  f.store.event(id['Software Engineer I'],'legacy_ledger',{ledgerStatus:'applied'});
  assert.deepEqual(await titles(''),['Data Engineer I']);
  assert.deepEqual(await titles('sponsorship=explicit_yes'),['Data Engineer I'],'sponsorship filters still narrow To apply');
  assert.deepEqual(await titles('section=applied'),['Data Engineer II','Software Engineer I']);
  assert.deepEqual(await titles('section=in_review'),['Analytics Engineer']);
  assert.deepEqual(await titles('section=closed'),['Data Analyst']);
  assert.equal((await get('/api/v1/jobs?view=relevant&section=in_review')).jobs[0].stage,'Reply received');
  const s=await get('/api/v1/stats');assert.deepEqual([s.inbox,s.applied,s.inReview,s.closed,s.total],[1,2,1,1,5]);
  // Applying again starts a new attempt: it leaves Applied, and as a started application it is in Pipeline, not To
  // apply (a started job lives in one place).
  f.db.prepare("UPDATE job_events SET kind='submitted_earlier' WHERE job_id=? AND kind='submitted'").run(id['Data Engineer II']);f.store.event(id['Data Engineer II'],'reapply',{});
  assert.deepEqual(await titles('section=applied'),['Software Engineer I']);
  assert.deepEqual(await titles(''),['Data Engineer I']);
  // Started (a resume draft): in Pipeline, not To apply.
  f.store.event(id['Data Engineer I'],'resume_drafted',{ok:true});
  assert.deepEqual(await titles(''),[]);assert.equal((await get('/api/v1/stats')).inbox,0);
}finally{await app.close();f.close();}});
// Posted filter: last 24 hours, 3 days, week, month by the employer's posting date; a posting with no
// date counts from when Studio found it.
test('the jobs list narrows to postings from the last day, 3 days, week or month',async()=>{const f=fixture();const app=await createApp(f.store);try{
  const ago=(d:number)=>new Date(Date.now()-d*86400000).toISOString();
  await run(f.store,[{...post(201,'Data Engineer I'),first_published:ago(0.5)},{...post(202,'Data Engineer II'),first_published:ago(2)},{...post(203,'Analytics Engineer'),first_published:ago(5)},{...post(204,'ML Engineer'),first_published:ago(20)},{...post(205,'Backend Engineer'),first_published:ago(60)},{...post(206,'AI Engineer'),first_published:null}]);
  const headers={host:'127.0.0.1:4328'};
  const titles=async(q:string)=>(await app.inject({method:'GET',url:`/api/v1/jobs?${q}`,headers})).json().jobs.map((j:any)=>j.title).sort();
  assert.deepEqual(await titles('posted=1d'),['AI Engineer','Data Engineer I'],'no posting date: found just now');
  assert.deepEqual(await titles('posted=3d'),['AI Engineer','Data Engineer I','Data Engineer II']);
  assert.deepEqual(await titles('posted=7d'),['AI Engineer','Analytics Engineer','Data Engineer I','Data Engineer II']);
  assert.equal((await titles('posted=30d')).length,5);
  assert.equal((await titles('posted=bogus')).length,6,'an unknown window filters nothing');
}finally{await app.close();f.close();}});
