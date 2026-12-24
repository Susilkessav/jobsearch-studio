import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {duplicateCandidates,duplicatePreview,reconcileDuplicate,canonicalJobId,trackDuplicateWrites} from '../../apps/server/src/duplicates.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extension} from '../../apps/server/src/extension.ts';
import {autoTarget} from '../../apps/server/src/target.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const OWN='https://jobs.ashbyhq.com/litellm/769df1b5-70bb-40fe-b2e2-ef052eb3afa3';
async function fixture(){
  const db=database(':memory:'),store=new Store(db);
  async function add(url:string,company='LiteLLM',title='Forward Deployed Engineer (New Grad)'){
    store.enqueue('import','manual',url,{title,company,location:'United States',text:'Python and debugging.',url});
    await new Worker(store).run(store.claim('test')!);
    return store.jobs().find(j=>j.url===url)!.id;
  }
  const ad=await add('https://panihq.com/jobs/litellm-new-grad'),own=await add(OWN,'Litellm');
  function approve(id:string){
    db.prepare(`INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at)
      VALUES (?,?,?,'tex','facts','manual','{}','unused',1,1)`).run(`artifact-${id}`,id,'a'.repeat(64));
    store.event(id,'resume_linked',{pdfSha256:'a'.repeat(64)});
  }
  return {db,store,add,ad,own,approve};
}

test('same-opening review retains approval, old bookmarks, source history, and safe extension identity',async()=>{
  const f=await fixture(),dir=mkdtempSync(join(tmpdir(),'duplicate-ext-'));
  const ext=Fastify(); extension(ext,f.store,dir,async()=>({body:JSON.stringify({jobs:[]}),url:OWN}));
  const app=await createApp(f.store);
  try{
    f.approve(f.ad);
    const candidates=duplicateCandidates(f.store,f.own);
    assert.equal(candidates.length,1);assert.equal(candidates[0].exact,false);
    assert.equal(candidates[0].keepId,f.ad);assert.equal(candidates[0].blocked,null);
    assert.throws(()=>reconcileDuplicate(f.store,f.own,f.ad,candidates[0].revision,'same',true),/identical posting/);
    const oldEvents=f.db.prepare('SELECT count(*) n FROM job_events WHERE job_id=?').get(f.own);
    reconcileDuplicate(f.store,f.own,f.ad,candidates[0].revision,'same');
    assert.equal(reconcileDuplicate(f.store,f.own,f.ad,candidates[0].revision,'same').canonicalId,f.ad,'lost-response retry is idempotent');
    assert.equal(canonicalJobId(f.store,f.own),f.ad);
    assert.equal(f.store.jobs().length,1);
    assert.deepEqual(f.db.prepare('SELECT count(*) n FROM job_events WHERE job_id=?').get(f.own),oldEvents);
    assert.equal((f.db.prepare('SELECT job_id FROM artifacts').get() as any).job_id,f.ad,'approval was not copied or relabelled');
    const bookmark=await app.inject({url:`/api/v1/jobs/${f.own}`});
    assert.equal(bookmark.statusCode,200);assert.equal(bookmark.json().canonicalId,f.ad);
    assert.equal((await app.inject({method:'PUT',url:`/api/v1/jobs/${f.own}/user-state`,headers:{'content-type':'application/json'},payload:{state:'dismissed',revision:1}})).statusCode,409);
    const match=(await ext.inject({url:'/api/v1/extension/match?url='+encodeURIComponent(OWN)})).json();
    assert.equal(match.match.id,f.ad);assert.equal(match.match.artifactSha,'a'.repeat(64));
    assert.notEqual(match.match.proof,'id');assert.notEqual(autoTarget(f.store,f.ad).url,OWN,'owner reconciliation grants no automatic proof for the newly associated employer page');
    const unattended=(await ext.inject({url:'/api/v1/extension/match?auto=1&jobId='+f.ad+'&url='+encodeURIComponent(OWN)})).json();
    assert.equal(unattended.match,null);
    f.store.enqueue('import','manual','import-again',{title:'Forward Deployed Engineer (New Grad)',company:'Litellm',location:'United States',text:'Python and debugging.',url:OWN});
    await new Worker(f.store).run(f.store.claim('test')!);
    assert.equal(f.store.jobs().length,1,'the old listing is not recreated as a second visible job');
  }finally{await ext.close();await app.close();f.db.close();rmSync(dir,{recursive:true,force:true});}
});

test('different and deferred decisions persist; changed comparisons, conflicting ids, and owner-work collisions stop merging',async()=>{
  const f=await fixture();
  try{
    let p=duplicatePreview(f.store,f.ad,f.own);
    f.store.event(f.ad,'triage',{verdict:'APPLY'});
    assert.throws(()=>reconcileDuplicate(f.store,f.ad,f.own,p.revision,'same'),/changed while/);
    p=duplicatePreview(f.store,f.ad,f.own);reconcileDuplicate(f.store,f.ad,f.own,p.revision,'later');
    assert.equal(duplicateCandidates(f.store,f.ad).length,0);
    f.db.prepare('UPDATE duplicate_decisions SET decided_at=0').run();
    assert.equal(duplicateCandidates(f.store,f.ad).length,1);
    p=duplicatePreview(f.store,f.ad,f.own);reconcileDuplicate(f.store,f.ad,f.own,p.revision,'different');
    assert.equal(duplicateCandidates(f.store,f.ad).length,0);
    f.approve(f.ad);f.store.event(f.own,'resume_edited',{texSha256:'manual-draft'});
    assert.match(duplicatePreview(f.store,f.ad,f.own).blocked!,/Both records/,'an unapproved manual edit is owner work too');
    f.approve(f.own);
    assert.match(duplicatePreview(f.store,f.ad,f.own).blocked!,/Both records/);
    const other=await f.add(OWN.replace('769df1b5','869df1b5'));
    assert.match(duplicatePreview(f.store,f.own,other).blocked!,/different postings/);
    assert.equal(duplicateCandidates(f.store,f.own).some(p=>p.right.id===other),false,'known different requisitions do not burden the review queue');
    const unrelated=await f.add('https://another.example/jobs/1','Another Employer','Analyst');
    assert.match(duplicatePreview(f.store,f.ad,unrelated).blocked!,/cannot be reconciled/);
  }finally{f.db.close();}
});

test('live Fill claims and running tasks block reconciliation; merge cycles fail closed',async()=>{
  const f=await fixture();
  try{
    f.db.prepare("INSERT INTO posting_claims VALUES ('posting',?,'holder','fill',?)").run(f.own,Date.now()+60000);
    let p=duplicatePreview(f.store,f.ad,f.own);assert.match(p.blocked!,/active/);
    assert.throws(()=>reconcileDuplicate(f.store,f.ad,f.own,p.revision,'same'),/active/);
    f.db.prepare('DELETE FROM posting_claims').run();
    for(const state of ['pending','unknown']){
      f.db.prepare('INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES (?,?,?,?,1)').run('dispatch',f.own,OWN,state);
      assert.match(duplicatePreview(f.store,f.ad,f.own).blocked!,/unresolved/);
      f.db.prepare('DELETE FROM auto_dispatches').run();
    }
    f.store.enqueue('tailor',f.own,'pending',{});f.store.claim('worker');
    assert.match(duplicatePreview(f.store,f.ad,f.own).blocked!,/active/);
    f.db.prepare('UPDATE jobs SET merged_into_id=? WHERE id=?').run(f.ad,f.own);
    f.db.prepare('UPDATE jobs SET merged_into_id=? WHERE id=?').run(f.own,f.ad);
    assert.throws(()=>canonicalJobId(f.store,f.ad),/circular/);
  }finally{f.db.close();}
});

test('an in-flight foreground save blocks reconciliation until its handler finishes',async()=>{
  const f=await fixture(),app=Fastify();trackDuplicateWrites(app,f.store);
  let release!:()=>void,entered!:()=>void;
  const waiting=new Promise<void>(r=>{release=r;}),started=new Promise<void>(r=>{entered=r;});
  app.put('/api/v1/jobs/:id/save',async()=>{entered();await waiting;return {ok:true};});
  try{
    const request=app.inject({method:'PUT',url:`/api/v1/jobs/${f.own}/save`,payload:{}}).then(r=>r);
    await started;assert.match(duplicatePreview(f.store,f.ad,f.own).blocked!,/active/);
    release();assert.equal((await request).statusCode,200);
    assert.equal(duplicatePreview(f.store,f.ad,f.own).blocked,null);
  }finally{release();await app.close();f.db.close();}
});

test('startup reconciles only exact identities and respects an owner decision to keep records separate',async()=>{
  for(const separate of [false,true]){
    const f=await fixture();
    try{
      if(separate){const p=duplicatePreview(f.store,f.ad,f.own);reconcileDuplicate(f.store,f.ad,f.own,p.revision,'different');}
      else f.approve(f.ad);
      f.db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.url',?) WHERE job_id=?").run(OWN,f.ad);
      new Store(f.db);
      assert.equal(f.store.jobs().length,separate?2:1);
      if(!separate)assert.equal(canonicalJobId(f.store,f.own),f.ad);
    }finally{f.db.close();}
  }
});

test('the review queue prioritizes approval-bearing groups and excludes remembered different openings',async()=>{
  const f=await fixture(),app=await createApp(f.store);
  try{
    f.approve(f.ad);
    const queue=(await app.inject({url:'/api/v1/duplicates'})).json();
    assert.equal(queue.total,1);assert.equal(queue.groups[0].approvedResumes,1);
    const p=duplicatePreview(f.store,f.ad,f.own);
    const r=await app.inject({method:'POST',url:'/api/v1/duplicates/resolve',headers:{'content-type':'application/json'},payload:{left:f.ad,right:f.own,revision:p.revision,decision:'different'}});
    assert.equal(r.statusCode,200,r.body);
    assert.equal((await app.inject({url:'/api/v1/duplicates'})).json().total,0);
  }finally{await app.close();f.db.close();}
});
