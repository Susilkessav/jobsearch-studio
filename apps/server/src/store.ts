import type Database from 'better-sqlite3';
import {gzipSync} from 'node:zlib';
import {tableRevision} from './db-revision.ts';
import {originOf, OWN_IMPORT_SQL} from './origin.ts';
import {careerOf, classify, family, plain, unglue} from './classify.ts';
import {id, hash} from './db.ts';
import {me, needsVisa} from './person.ts';
import {announce} from './live.ts';
import {greenhouseIdentity, atsIdentity, httpUrl} from './fetch.ts';
import {postingKey} from './importers.ts';
import {comparePosting} from './posting-match.ts';
import {postingChanged} from './posting-change.ts';
import {unresolvedDispatch} from './auto-dispatch.ts';
import {canonicalJobId, duplicatePreview, reconcileDuplicate} from './duplicates.ts';
import {backoff,workdayRefused} from './poll.ts';
import type {Role, Job, Source} from '../../../packages/contracts/src/index.ts';
type Row=Record<string,any>;
export const RULES='deterministic-5';
// Employer job boards collected as full inventories; their listings outrank pasted copies and set open / not listed.
// An import that failed for a reason that passes (rate limit, server error, timeout, dropped connection) is tried again
// later with the same backoff as board collection (30 s, 2, 8, 32 min; a rate limit waits 1, 4, then 12 hours: poll.ts);
// anything else fails at once with its message.
export const PERMANENT=/exceeds the [\d.]+ MiB response limit|HTTP (404|410)\b/;
const TRANSIENT=/HTTP (429|5\d\d)\b|timed? ?out|timeout|aborted|ECONNRESET|ECONNREFUSED|fetch failed|socket hang up/i;
// Boards read posting by posting, so one check takes minutes (median: Workday 31 s, Sopra Steria's SmartRecruiters 5 min).
export const SLOW_BOARDS=['workday','smartrecruiters'];
export const BOARDS=['greenhouse','ashby','lever','workable','recruitee','smartrecruiters','workday'];const BOARD_SQL=`(${BOARDS.map(b=>`'${b}'`).join(',')})`;
export class Store {
  constructor(public db:Database.Database){
    if(!db.prepare('SELECT id FROM preference_versions LIMIT 1').get())db.prepare('INSERT INTO preference_versions VALUES (?,?,?,?)').run(id(),1,JSON.stringify({country:'US',families:['data','ai','backend','analytics'],arrangements:['remote','hybrid','onsite'],sponsorshipPrioritized:true}),Date.now());
    if(!db.prepare("SELECT id FROM sources WHERE source_key='manual'").get())this.createManual();
    this.rederiveFamilies();
    this.backfillOrigins();
    this.dedupeJobs();
    this.reassessOutdated();
  }
  // Every job gets its posting key; two jobs with the same key are one posting: the one you've done more with is kept
  // (submitted, resume linked, queued, triaged, then the first seen), the other is merged into it (kept, hidden) and
  // leaves the auto-apply queue. Titles from apply pages and job-site names as employers are corrected too.
  dedupeJobs(){
    const db=this.db,ev=(j:string,k:string)=>!!db.prepare('SELECT 1 FROM job_events WHERE job_id=? AND kind=?').get(j,k);
    const rows=db.prepare(`SELECT j.id,j.first_seen_at,v.id vid,v.normalized_json n FROM jobs j JOIN job_versions v ON v.id=(SELECT id FROM job_versions WHERE job_id=j.id ORDER BY version_number DESC LIMIT 1) WHERE j.merged_into_id IS NULL`).all() as Row[];
    const score=(r:Row)=>unresolvedDispatch(this,r.id)?5:ev(r.id,'submitted')?4:ev(r.id,'resume_linked')?3:db.prepare("SELECT 1 FROM auto_apply WHERE job_id=? AND state<>'removed'").get(r.id)?2:ev(r.id,'triage')?1:0;
    const merged:string[]=[];
    db.transaction(()=>{
      const byKey=new Map<string,Row[]>();
      for(const r of rows){const n=JSON.parse(r.n);
        // A posting stored as run-on text (before unglue) gets its line breaks back here too.
        const fixed={...n,title:String(n.title||'').replace(/^\s*(application|apply)( for)?\s*[:\-–]\s*/i,''),company:employerOf(String(n.company||''),String(n.description||'')),...(typeof n.description==='string'?{description:unglue(n.description)}:{})};
        if(fixed.title!==n.title||fixed.company!==n.company||fixed.description!==n.description)db.prepare('UPDATE job_versions SET normalized_json=? WHERE id=?').run(JSON.stringify(fixed),r.vid);
        // One posting by its job system's id (board, posting id), whichever way it came: a followed board's copy and the
        // same link imported (SBT Global's and NielsenIQ's SmartRecruiters postings were two jobs each).
        const p=n.provider||(n.url?greenhouseIdentity(n.url)||atsIdentity(n.url):null),ik=p?`id:${(p as any).ats||'greenhouse'}:${String(p.board).toLowerCase()}:${String(p.id).toLowerCase()}`:null;
        let k:string;if(ik)k=ik;else{if(!n.url||n.provider)continue;const pk=postingKey(n.url);if(!pk)continue;k=`${pk}|${titleKey(fixed.title)}`;}
        byKey.set(k,[...(byKey.get(k)||[]),r]);}
      for(const [k,list] of byKey){
        const lv=(db.prepare('SELECT ji.listing_version_id lv FROM job_identifiers ji WHERE ji.job_id=? LIMIT 1').get(list[0].id) as Row|undefined)?.lv;
        list.sort((a,b)=>score(b)-score(a)||a.first_seen_at-b.first_seen_at);let keep=list[0];
        if(lv&&!k.startsWith('id:')&&!db.prepare("SELECT 1 FROM job_identifiers WHERE namespace='posting' AND value=?").get(k))db.prepare('INSERT OR IGNORE INTO job_identifiers VALUES (?,?,?,?)').run('posting',k,keep.id,lv);
        for(const d of list.slice(1)){
          const p=duplicatePreview(this,keep.id,d.id);
          if(p.blocked||!p.exact)continue;
          const result=reconcileDuplicate(this,keep.id,d.id,p.revision,'same',true);
          merged.push(result.canonicalId===keep.id?d.id:keep.id);
          keep=list.find(r=>r.id===result.canonicalId)!;}
      }
    })();
    return merged;
  }
  rederiveFamilies(){
    this.db.transaction(()=>{
      for(const v of this.db.prepare(`SELECT v.* FROM job_versions v JOIN jobs j ON j.id=v.job_id WHERE j.merged_into_id IS NULL AND v.version_number=(SELECT max(version_number) FROM job_versions WHERE job_id=v.job_id)`).all() as Row[]){
        const role=JSON.parse(v.normalized_json) as Role;const next=family(role.title);if(role.family===next)continue;role.family=next;
        const inputs=(this.db.prepare('SELECT listing_version_id FROM job_version_inputs WHERE job_version_id=?').all(v.id) as Row[]).map(x=>x.listing_version_id);
        const newId=id();this.db.prepare('INSERT INTO job_versions VALUES (?,?,?,?,?,?,?,?)').run(newId,v.job_id,v.version_number+1,hash(JSON.stringify({role:{...role,updatedAt:null},inputs})),role.title,role.url,JSON.stringify(role),Date.now());
        for(const input of inputs)this.db.prepare('INSERT INTO job_version_inputs VALUES (?,?)').run(newId,input);
        this.db.prepare('UPDATE jobs SET revision=revision+1 WHERE id=?').run(v.job_id);
      }
    })();
  }
  reassessOutdated(){
    this.db.transaction(()=>{
      const pref=(this.db.prepare('SELECT id FROM preference_versions ORDER BY version_number DESC LIMIT 1').get() as Row).id;
      for(const jv of this.db.prepare(`SELECT v.* FROM job_versions v JOIN jobs j ON j.id=v.job_id WHERE j.merged_into_id IS NULL AND v.version_number=(SELECT max(version_number) FROM job_versions WHERE job_id=v.job_id) AND NOT EXISTS (SELECT 1 FROM assessments a WHERE a.job_version_id=v.id AND a.rules_version=? AND a.preference_version_id=?)`).all(RULES,pref) as Row[]){
        const role=JSON.parse(jv.normalized_json) as Role;
        const source=this.db.prepare(`SELECT s.id,s.connector,l.availability,l.last_seen_at FROM job_listings jl JOIN listings l ON l.id=jl.listing_id JOIN source_documents d ON d.id=l.document_id JOIN sources s ON s.id=d.source_id WHERE jl.job_id=? ORDER BY CASE WHEN s.connector IN ${BOARD_SQL} THEN 0 ELSE 1 END,l.last_seen_at DESC LIMIT 1`).get(jv.job_id) as Row|undefined;
        const assessed=classify(role,source?this.verified(source.id):false,source?.availability==='open');const now=Date.now();
        this.db.prepare('INSERT INTO assessments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),jv.id,jv.job_id,pref,RULES,`${jv.id}:${RULES}:${id()}`,assessed.sponsorship,assessed.seniority,assessed.geography,assessed.authenticity,assessed.availability,JSON.stringify({...assessed,verifiedAt:BOARDS.includes(source?.connector??'')?source!.last_seen_at:null}),now,now+6*3600000);
      }
    })();
  }
  createManual(){this.db.prepare('INSERT INTO sources (id,source_key,connector,config_json,access_state,coverage_kind,scope_key,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id(),'manual','manual','{}','enabled','manual','manual',Date.now());}
  source(sourceId:string):Row {const source=this.db.prepare('SELECT * FROM sources WHERE id=?').get(sourceId) as Row|undefined;if(!source)throw new Error('Source not found.');return source;}
  sources():Source[]{return (this.db.prepare(`SELECT s.*,c.display_name company FROM sources s LEFT JOIN companies c ON c.id=s.company_id WHERE connector <> 'manual'`).all() as Row[]).map(s=>{
      const run=this.db.prepare('SELECT r.state,t.last_error_json FROM source_runs r JOIN tasks t ON t.id=r.task_id WHERE source_id=? ORDER BY started_at DESC LIMIT 1').get(s.id) as Row|undefined;
      return {id:s.id,connector:s.connector,company:s.company,config:JSON.parse(s.config_json),access_state:s.access_state,last_success_at:s.last_success_at,next_due_at:s.next_due_at,error:run?.last_error_json?JSON.parse(run.last_error_json).message:null,runState:run?.state||null,verified:this.verified(s.id),count:(this.db.prepare('SELECT count(*) n FROM source_documents WHERE source_id=?').get(s.id) as Row).n,interval:s.interval_seconds};
    });}
  verified(sourceId:string){const row=this.db.prepare('SELECT verified,checked_at FROM verification_checks WHERE source_id=? ORDER BY checked_at DESC LIMIT 1').get(sourceId) as Row|undefined;return Boolean(row?.verified&&row.checked_at>Date.now()-30*86400_000);}
  // ats: which job board the employer uses; board is its name there (greenhouse token, Ashby or Lever org).
  // relevantOnly: keep only posts that fit you (a board found by the board finder; Figma-sized boards are mostly other roles).
  addBoard(company:string,board:string,careersUrl:string,ats:'greenhouse'|'ashby'|'lever'|'workable'|'recruitee'|'smartrecruiters'|'workday'='greenhouse',opts:{relevantOnly?:boolean}={}){
    httpUrl(careersUrl);if(!BOARDS.includes(ats))throw new Error('Unsupported job board.');if(!(ats==='greenhouse'?/^[a-zA-Z0-9._-]{1,100}$/:ats==='workday'?/^[a-zA-Z0-9-]+\.wd\d+\.myworkdayjobs\.com\/[\w.-]{1,100}$/:/^[\w .&'-]{1,100}$/).test(board))throw new Error('Invalid job board name.'); // Ashby's "bioscope ai" has a space
    if(ats!=='greenhouse')board=board.toLowerCase();
    return this.db.transaction(()=>{const old=this.db.prepare('SELECT id FROM sources WHERE source_key=?').get(`${ats}:${board}`) as Row|undefined;if(old)return old.id;
      const companyId=id(),sourceId=id(),now=Date.now();this.db.prepare('INSERT INTO companies (id,display_name,careers_url,domain,created_at) VALUES (?,?,?,?,?)').run(companyId,company,careersUrl,new URL(careersUrl).hostname,now);
      this.db.prepare(`INSERT INTO sources (id,source_key,connector,company_id,config_json,access_state,coverage_kind,scope_key,interval_seconds,next_due_at,created_at) VALUES (?,?,?,?,?,'enabled',?,?,?,?,?)`).run(sourceId,`${ats}:${board}`,ats,companyId,JSON.stringify({board,careersUrl,...(opts.relevantOnly?{relevantOnly:true}:{})}),
        // A Workday board is searched, not listed in full (workday.ts): a "window" never infers a closed posting, and it starts at 6 hours.
        ats==='workday'?'window':'inventory',`${ats}:${board}:all`,ats==='workday'?21600:10800,now,now);
      return sourceId;
    })();
  }
  enqueue(kind:string,entity:string,key:string,payload:unknown={}){
    const taskId=id();this.db.prepare(`INSERT OR IGNORE INTO tasks (id,kind,entity_id,input_key,work_key,payload_json,state,due_at,created_at) VALUES (?,?,?,?,?,?,'queued',?,?)`).run(taskId,kind,entity,key,`${kind}:${entity}:${key}`,JSON.stringify(payload),Date.now(),Date.now());return (this.db.prepare('SELECT id FROM tasks WHERE work_key=?').get(`${kind}:${entity}:${key}`) as Row).id as string;
  }
  // A repeating check (a board, a list): one waiting or running at a time. Each due time used to add another even when
  // the last hadn't run, so after the Mac slept 764 checks waited for 193 boards, and an employer could be
  // asked several times in a row. One waiting out a refusal counts too: a new one would go around its wait.
  enqueueOnce(kind:'collect'|'list',entity:string,key:string){
    const open=this.db.prepare("SELECT id FROM tasks WHERE kind=? AND entity_id=? AND state IN ('queued','running') ORDER BY state='running' DESC,attempts DESC LIMIT 1").get(kind,entity) as Row|undefined;
    return open?open.id as string:this.enqueue(kind,entity,key);
  }
  // Copies already waiting (called when the worker starts): one is kept per board or list, a running or tried one
  // first, so a wait after a refusal stands. Only copies that never ran are deleted; nothing else refers to them.
  clearWaitingCopies(){
    return this.db.transaction(()=>{
      const rows=this.db.prepare("SELECT id,kind,entity_id,state,attempts FROM tasks WHERE kind IN ('collect','list') AND state IN ('queued','running') ORDER BY state='running' DESC,attempts DESC,due_at,created_at").all() as Row[];
      const kept=new Set<string>();let cleared=0;
      for(const r of rows){const k=`${r.kind}:${r.entity_id}`;if(!kept.has(k)){kept.add(k);continue;}
        if(r.state==='queued'&&r.attempts===0)cleared+=this.db.prepare('DELETE FROM tasks WHERE id=? AND NOT EXISTS (SELECT 1 FROM source_runs WHERE task_id=tasks.id)').run(r.id).changes;}
      return cleared;
    }).immediate();
  }
  schedule(now=Date.now()){
    this.db.transaction(()=>{for(const s of this.db.prepare("SELECT * FROM sources WHERE access_state='enabled' AND next_due_at<=? AND connector!='manual'").all(now) as Row[]){
      this.enqueueOnce('collect',s.id,`${s.config_revision}:${Math.floor(now/(s.interval_seconds*1000))}`);
      // Up to a tenth of the interval at random, so the boards don't all fall due in the same minute.
      this.db.prepare('UPDATE sources SET next_due_at=? WHERE id=?').run(Math.round(now+s.interval_seconds*1000*(1+Math.random()*0.1)),s.id);
    }})();
  }
  // A bounded head start favors the stronger sources while older work and future retry times keep their place.
  // Slow boards and resume writes each have a slot beside imports and triage. Without a lane, claim any due task.
  claim(owner:string,now=Date.now(),lane?:'quick'|'slow'|'resume',resumeSlots=1):Row|undefined {
    const slow=`(kind='collect' AND entity_id IN (SELECT id FROM sources WHERE connector IN (${SLOW_BOARDS.map(b=>`'${b}'`).join(',')})))`;
    const only = lane === 'resume'
      ? ` AND kind='tailor' AND (SELECT count(*) FROM tasks WHERE kind='tailor' AND state='running')<${Math.max(1, Math.floor(resumeSlots))}`
      : lane === 'slow' ? ` AND ${slow}` : lane === 'quick' ? ` AND kind!='tailor' AND NOT ${slow}` : '';
    return this.db.transaction(()=>{
      this.db.prepare("UPDATE source_runs SET state='abandoned',finished_at=? WHERE state='running' AND task_id IN (SELECT id FROM tasks WHERE state='running' AND lease_until<=?)").run(now,now);
      this.db.prepare("UPDATE tasks SET state='queued',lease_owner=NULL,lease_until=NULL WHERE state='running' AND lease_until<=?").run(now);
      const t=this.db.prepare(`SELECT * FROM tasks WHERE state='queued' AND due_at<=? AND (kind!='collect' OR NOT EXISTS (SELECT 1 FROM source_runs WHERE source_id=tasks.entity_id AND state='running'))${only} AND NOT EXISTS (SELECT 1 FROM tasks r WHERE r.state='running' AND r.kind=tasks.kind AND r.entity_id=tasks.entity_id) ORDER BY due_at - CASE
        -- An import you pressed goes before everything due, however long the backlog: you're waiting for it.
        -- They run one at a time, so a pasted list of links leaves the other slots to the rest.
        WHEN ${OWN_IMPORT_SQL} THEN 1000000000000000
        WHEN kind='list' AND entity_id='simplify-newgrad' THEN 600000
        WHEN kind='import' AND entity_id='simplify' THEN 300000
        WHEN kind='collect' AND entity_id IN (SELECT id FROM sources WHERE connector='ashby') THEN 300000
        ELSE 0 END, due_at, created_at LIMIT 1`).get(now) as Row|undefined;if(!t)return;
      this.db.prepare("UPDATE tasks SET state='running',attempts=attempts+1,lease_generation=lease_generation+1,lease_owner=?,lease_until=? WHERE id=?").run(owner,now+120000,t.id);announce('task',t.entity_id);
      return this.db.prepare('SELECT * FROM tasks WHERE id=?').get(t.id) as Row;
    }).immediate();
  }
  fence(t:Row){const current=this.db.prepare('SELECT * FROM tasks WHERE id=?').get(t.id) as Row;if(current.state!=='running'||current.lease_owner!==t.lease_owner||current.lease_generation!==t.lease_generation||current.lease_until<=Date.now())throw new Error('Worker lease no longer valid.');}
  renew(t:Row){this.db.transaction(()=>{this.fence(t);this.db.prepare('UPDATE tasks SET lease_until=? WHERE id=?').run(Date.now()+120000,t.id);})();}
  startRun(t:Row,sourceId:string){return this.db.transaction(()=>{this.fence(t);const s=this.source(sourceId);const runId=id();this.db.prepare(`INSERT INTO source_runs (id,source_id,task_id,lease_generation,config_revision,scope_key,coverage_kind,state,started_at) VALUES (?,?,?,?,?,?,?,'running',?)`).run(runId,s.id,t.id,t.lease_generation,s.config_revision,s.scope_key,s.coverage_kind,Date.now());return runId;})();}
  retainRaw(t:Row,runId:string,sourceId:string,key:string,raw:string,url:string|null=null){
    this.db.transaction(()=>{this.fence(t);const s=this.source(sourceId);const run=this.db.prepare('SELECT * FROM source_runs WHERE id=?').get(runId) as Row;
      if(run.source_id!==sourceId||run.config_revision!==s.config_revision||run.state!=='running')throw new Error('Source scope changed.');
      const now=Date.now();let doc=this.db.prepare('SELECT id FROM source_documents WHERE source_id=? AND external_key=?').get(sourceId,key) as Row|undefined;
      if(!doc){doc={id:id()};this.db.prepare('INSERT INTO source_documents VALUES (?,?,?,?,?,?)').run(doc.id,sourceId,key,url,now,now);}else this.db.prepare('UPDATE source_documents SET last_seen_at=max(last_seen_at,?) WHERE id=?').run(now,doc.id);
      let version=this.db.prepare('SELECT id FROM document_versions WHERE document_id=? AND raw_sha256=?').get(doc.id,hash(raw)) as Row|undefined;
      if(!version){version={id:id()};this.db.prepare('INSERT INTO document_versions VALUES (?,?,?,?,?,?,?,?)').run(version.id,doc.id,hash(raw),'application/json+gzip',gzipSync(raw),JSON.stringify({url}),now+90*86400000,now);}
    })();
  }
  ingest(t:Row,runId:string,sourceId:string,externalKey:string,role:Role,raw:string,open=false){
    return this.db.transaction(()=>{
      this.fence(t);const s=this.source(sourceId);const run=this.db.prepare('SELECT * FROM source_runs WHERE id=?').get(runId) as Row;
      if(run.source_id!==sourceId||run.config_revision!==s.config_revision||run.state!=='running')throw new Error('Source scope changed.');
      const now=Date.now();let doc=this.db.prepare('SELECT * FROM source_documents WHERE source_id=? AND external_key=?').get(sourceId,externalKey) as Row|undefined;
      if(!doc){doc={id:id()};this.db.prepare('INSERT INTO source_documents VALUES (?,?,?,?,?,?)').run(doc.id,sourceId,externalKey,role.url,now,now);}else this.db.prepare('UPDATE source_documents SET last_seen_at=max(last_seen_at,?) WHERE id=?').run(now,doc.id);
      const rawHash=hash(raw);let version=this.db.prepare('SELECT id FROM document_versions WHERE document_id=? AND raw_sha256=?').get(doc.id,rawHash) as Row|undefined;
      if(!version){version={id:id()};this.db.prepare('INSERT INTO document_versions VALUES (?,?,?,?,?,?,?,?)').run(version.id,doc.id,rawHash,'application/json+gzip',gzipSync(raw),JSON.stringify({url:role.url,updatedAt:role.updatedAt,publishedAt:role.publishedAt}),now+90*86400000,now);}
      let listing=this.db.prepare("SELECT id,availability FROM listings WHERE document_id=? AND local_key='role'").get(doc.id) as Row|undefined;
      if(!listing){listing={id:id()};this.db.prepare('INSERT INTO listings VALUES (?,?,?,?,?,?)').run(listing.id,doc.id,'role',now,now,open?'open':'unknown');}else this.db.prepare('UPDATE listings SET last_seen_at=?,availability=CASE WHEN ? THEN ? ELSE availability END WHERE id=?').run(now,open?1:0,'open',listing.id);
      const back=open&&listing.availability==='not_listed'; // marked as gone, and on its board again
      const normalized=JSON.stringify(role);const meaningful=hash(JSON.stringify({...role,updatedAt:null}));let lv=this.db.prepare('SELECT id FROM listing_versions WHERE listing_id=? AND document_version_id=? AND extractor_version=? AND meaningful_hash=?').get(listing.id,version.id,RULES,meaningful) as Row|undefined;
      if(!lv){lv={id:id()};this.db.prepare('INSERT INTO listing_versions VALUES (?,?,?,?,?,?,?,?)').run(lv.id,listing.id,doc.id,version.id,RULES,meaningful,normalized,now);}
      const identifier:{board:string;id:string;ats?:string}|null=role.provider|| (role.url?greenhouseIdentity(role.url)||atsIdentity(role.url):null);
      const namespace=identifier?`${identifier.ats||'greenhouse'}:${identifier.board}:posting`:role.url?'exact_url':`manual:${doc.id}`;const value=identifier?identifier.id:role.url||doc.id;
      const assigned=this.db.prepare('SELECT job_id FROM job_listings WHERE listing_id=?').get(listing.id) as Row|undefined;
      // Without an ATS id, the posting key also matches: the same link with tracking or an /apply suffix, a Workday
      // requisition on another career site.
      const pk=!identifier&&role.url?postingKey(role.url):null,pkey=pk?`${pk}|${titleKey(role.title)}`:null;
      const matched=(this.db.prepare('SELECT job_id FROM job_identifiers WHERE namespace=? AND value=?').get(namespace,value)||(pkey?this.db.prepare("SELECT ji.job_id FROM job_identifiers ji JOIN jobs j ON j.id=ji.job_id WHERE ji.namespace='posting' AND ji.value=? AND j.merged_into_id IS NULL").get(pkey):undefined)) as Row|undefined;
      const follow=(j?:string)=>j?canonicalJobId(this,j):undefined;
      const jobId=follow(assigned?.job_id)||follow(matched?.job_id)||id();const isNew=!this.db.prepare('SELECT id FROM jobs WHERE id=?').get(jobId);
      if(isNew){this.db.prepare('INSERT INTO jobs (id,company_id,kind,first_seen_at,created_at) VALUES (?,?,?,?,?)').run(jobId,s.company_id,open?'opening':'lead',now,now);this.db.prepare('INSERT INTO job_user_state VALUES (?,?,NULL,1,?)').run(jobId,'unread',now);}
      if(assigned&&matched&&follow(assigned.job_id)!==follow(matched.job_id))throw new Error('Conflicting posting identity requires review.');
      this.db.prepare('INSERT OR IGNORE INTO job_listings VALUES (?,?,?,?)').run(listing.id,jobId,'exact_identity',now);
      this.db.prepare('INSERT OR IGNORE INTO job_identifiers VALUES (?,?,?,?)').run(namespace,value,jobId,lv.id);
      if(pkey)this.db.prepare('INSERT OR IGNORE INTO job_identifiers VALUES (?,?,?,?)').run('posting',pkey,jobId,lv.id);
      if(s.company_id)this.db.prepare("UPDATE jobs SET company_id=coalesce(company_id,?),kind=CASE WHEN ? THEN 'opening' ELSE kind END WHERE id=?").run(s.company_id,open?1:0,jobId);
      // Employer feeds outrank pasted text in the canonical projection. All appearances are retained.
      const selected=this.db.prepare(`SELECT l.id listing_id, v.*,s.id source_id,s.connector,l.availability,l.last_seen_at FROM job_listings jl JOIN listings l ON jl.listing_id=l.id JOIN sources s ON s.id=(SELECT source_id FROM source_documents WHERE id=l.document_id) JOIN listing_versions v ON v.id=(SELECT id FROM listing_versions WHERE listing_id=l.id ORDER BY created_at DESC,rowid DESC LIMIT 1) WHERE jl.job_id=? ORDER BY CASE WHEN s.connector IN ${BOARD_SQL} THEN 0 ELSE 1 END,l.last_seen_at DESC`).all(jobId) as Row[];
      const best=selected[0];const projected=JSON.parse(best.normalized_json) as Role;
      const inputHash=hash(JSON.stringify({role:{...projected,updatedAt:null},inputs:selected.map(v=>[v.listing_id,v.meaningful_hash]).sort()}));let jv=this.db.prepare('SELECT * FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(jobId) as Row|undefined;
      const changed=!jv||jv.input_hash!==inputHash,was=changed&&jv?JSON.parse(jv.normalized_json) as Role:null;
      if(changed){const number=(jv?.version_number||0)+1;jv={id:id(),version_number:number};this.db.prepare('INSERT INTO job_versions VALUES (?,?,?,?,?,?,?,?)').run(jv.id,jobId,number,inputHash,projected.title,projected.url,JSON.stringify(projected),now);this.db.prepare('UPDATE jobs SET revision=revision+1 WHERE id=?').run(jobId);}
      if(changed)for(const v of selected)this.db.prepare('INSERT INTO job_version_inputs VALUES (?,?)').run(jv!.id,v.id);
      const verified=this.verified(best.source_id);const assessment=classify(projected,verified,best.availability==='open');
      const preference=(this.db.prepare('SELECT id FROM preference_versions ORDER BY version_number DESC LIMIT 1').get() as Row).id;
      const assessedJson=JSON.stringify({...assessment,verifiedAt:BOARDS.includes(best.connector??'')?best.last_seen_at:null});
      // An unchanged verdict refreshes its row (freshness, open check) instead of adding one per collection run.
      const prior=this.db.prepare('SELECT id FROM assessments WHERE job_version_id=? AND preference_version_id=? AND rules_version=? AND sponsorship=? AND seniority=? AND geography=? AND authenticity=? AND availability=? AND id=(SELECT id FROM assessments WHERE job_id=? ORDER BY assessed_at DESC,rowid DESC LIMIT 1)').get(jv!.id,preference,RULES,assessment.sponsorship,assessment.seniority,assessment.geography,assessment.authenticity,assessment.availability,jobId) as Row|undefined;
      if(prior)this.db.prepare('UPDATE assessments SET details_json=?,assessed_at=?,valid_until=? WHERE id=?').run(assessedJson,now,now+6*3600000,prior.id);
      else this.db.prepare('INSERT INTO assessments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),jv!.id,jobId,preference,RULES,`${jv!.id}:${runId}:${doc.id}:${now}`,assessment.sponsorship,assessment.seniority,assessment.geography,assessment.authenticity,assessment.availability,assessedJson,now,now+6*3600000);
      if(changed)for(const reason of assessment.reasons)this.db.prepare('INSERT INTO field_evidence VALUES (?,?,?,?,?,?,?,?,?,?)').run(id(),jv!.id,best.id,reason.field,JSON.stringify(reason.state),null,reason.excerpt,'inferred',now,null);
      if(isNew||changed)this.event(jobId,isNew?'discovered':'changed',{title:projected.title,baseline:s.last_success_at===null&&s.connector!=='manual'});
      // Now surely another posting (one Workday requisition is one job here, and can be posted in two cities): what was
      // approved for the old one stops counting. The same id on the same board is the same posting, whatever its link.
      const sameId=!!was?.provider&&JSON.stringify(was.provider)===JSON.stringify(projected.provider);
      if(was?.url&&projected.url&&!sameId&&comparePosting(was.url,projected.url)==='different')postingChanged(this,jobId,was.url,projected.url);
      if(back)this.event(jobId,'listed_again',{sourceId:s.id});
      return jobId as string;
    })();
  }
  event(jobId:string,kind:string,details:unknown){this.db.prepare('INSERT INTO job_events VALUES (?,?,?,?,?,?)').run(id(),jobId,`${jobId}:${kind}:${id()}`,kind,JSON.stringify(details),Date.now());announce(kind,jobId);}
  finishRun(t:Row,runId:string,state:'complete'|'failed'|'partial',seen:string[]=[],error?:string){
    this.db.transaction(()=>{this.fence(t);const run=this.db.prepare('SELECT * FROM source_runs WHERE id=?').get(runId) as Row;const s=this.source(run.source_id);
      if(run.config_revision!==s.config_revision)throw new Error('Source configuration changed.');
      this.db.prepare('UPDATE source_runs SET state=?,finished_at=?,coverage_json=? WHERE id=?').run(state,Date.now(),JSON.stringify({scopeKey:run.scope_key,absenceComparable:state==='complete'&&s.coverage_kind==='inventory',itemCount:seen.length,error}),runId);
      if(state==='complete'){
        this.db.prepare('UPDATE sources SET last_success_at=? WHERE id=?').run(Date.now(),s.id);
        // Only complete employer inventories infer omission, never confirmed closure.
        if(s.coverage_kind==='inventory')for(const l of this.db.prepare('SELECT l.id,d.external_key,jl.job_id FROM listings l JOIN source_documents d ON d.id=l.document_id JOIN job_listings jl ON jl.listing_id=l.id WHERE d.source_id=? AND l.availability=?').all(s.id,'open') as Row[]){
          if(seen.includes(l.external_key))continue;this.db.prepare("UPDATE listings SET availability='not_listed' WHERE id=?").run(l.id);this.event(l.job_id,'not_listed',{sourceId:s.id});
          // Expire existing assessment; API renders omission evidence immediately.
          this.db.prepare('UPDATE assessments SET valid_until=max(assessed_at+1,?) WHERE job_id=? AND valid_until>?').run(Date.now(),l.job_id,Date.now());
        }
      }
    })();
  }
  complete(t:Row,result:unknown){this.db.transaction(()=>{this.fence(t);this.db.prepare("UPDATE tasks SET state='succeeded',lease_owner=NULL,lease_until=NULL,payload_json=?,last_error_json=NULL WHERE id=?").run(JSON.stringify(result),t.id);})();announce('task',t.entity_id);}
  fail(t:Row,message:string,held=false){this.db.transaction(()=>{this.fence(t);const b=backoff(message,t.attempts);
    const refused=t.kind==='import'&&!held&&workdayRefused(JSON.parse(t.payload_json).url,message);
    // Its site is asked once more, after the wait; how often it refused is kept, since a wait counts as an attempt too.
    const refusals=(JSON.parse(t.last_error_json||'{}').refusals||0)+(refused?1:0);
    // A board that has listed no jobs for 3 days is most likely really empty: one check a day, and it says so (
    // Arrive Logistics was asked 62 times in 10 days). Its saved jobs stay as they are.
    const quiet=t.kind==='collect'&&/^Unexpected empty board/.test(message)?this.db.prepare('SELECT last_success_at at FROM sources WHERE id=? AND last_success_at<?').get(t.entity_id,Date.now()-3*86400000) as {at:number}|undefined:undefined;
    if(quiet){message=`This board has listed no jobs since ${new Date(quiet.at).toLocaleDateString('en-US',{month:'short',day:'numeric'})}. Its saved jobs are kept; it is checked once a day.`;
      this.db.prepare('UPDATE sources SET next_due_at=max(next_due_at,?) WHERE id=?').run(Date.now()+86400000,t.entity_id);}
    const retry=!quiet&&!(refused&&refusals>1)&&(t.kind==='collect'||(t.kind==='import'&&TRANSIENT.test(message)))&&b.retry;
    if(refused&&!retry)message=`Workday refused this link (HTTP ${/HTTP (\d+)/.exec(message)![1]}), and Studio doesn't ask again by itself. Open the posting and import it with the extension, or paste the description in Import.`;
    this.db.prepare('UPDATE tasks SET state=?,lease_owner=NULL,lease_until=NULL,last_error_json=?,due_at=? WHERE id=?').run(retry?'queued':'failed',JSON.stringify({message,...(refusals&&{refusals})}),Date.now()+b.wait,t.id);
    // A board that fails the same permanent way 3 times in 3 days (too big to read, or gone) is paused, not retried
    // forever: SpaceX's board failed 7 times and showed as "failed today" though nothing was yours to do.
    // Settings → Sources shows it Paused with its error, and Resume brings it back.
    if(t.kind==='collect'&&PERMANENT.test(message)&&(this.db.prepare("SELECT count(*) n FROM tasks WHERE kind='collect' AND entity_id=? AND json_extract(last_error_json,'$.message')=? AND created_at>?").get(t.entity_id,message,Date.now()-3*86400000) as {n:number}).n>=3)
      this.db.prepare("UPDATE sources SET access_state='paused' WHERE id=? AND access_state='enabled'").run(t.entity_id);})();announce('task',t.entity_id);}
  // One query for the list or for one job: listing counts are subqueries, not a query per job (the dashboard polls this).
  // The whole job list is read by most requests (and several times by /needs): 6,700 rows took ~1 s each time, so
  // the server spent 9 of 16 s in it while the dashboard waited. Kept until a table it reads changes.
  // ponytail: any assessment refresh (each collect run) rebuilds it; column-level triggers if that stays too often.
  private allJobs?: {rev: string; rows: (Job & {validUntil?: number})[]; byId: Map<string, Job & {validUntil?: number}>};
  jobs(jobId?: string | string[]): Job[] {
    const rev = jobsRevision(this.db);
    // Callers may change the objects they get; each gets its own copy. stale depends on the clock, so it is worked
    // out now, not when the list was read.
    const now = Date.now(), copy = (j: Job & {validUntil?: number}) => ({...j, stale: !j.validUntil || j.validUntil <= now});
    if (jobId === undefined) {
      if (this.allJobs?.rev !== rev) { const rows = this.readJobs(); this.allJobs = {rev, rows, byId: new Map(rows.map(j => [j.id, j]))}; }
      return this.allJobs.rows.map(copy);
    }
    // One job (or a few) from the list when it is current: /needs asks for hundreds, one query each.
    if (this.allJobs?.rev === rev) {
      const byId = this.allJobs.byId, ids = [...new Set(Array.isArray(jobId) ? jobId : [jobId])];
      return ids.flatMap(id => byId.has(id) ? [copy(byId.get(id)!)] : []).sort((x, y) => y.firstSeenAt - x.firstSeenAt || (x.id < y.id ? 1 : -1));
    }
    return this.readJobs(jobId);
  }
  // The first source of each job, set once (origin.ts). Jobs from before that get it here: a board listing's
  // connector, else the first import that returned them. Cheap when nothing is missing.
  setYours(jobIds: string[], at = Date.now()) {
    const set = this.db.prepare('UPDATE jobs SET yours_at=? WHERE id=?');
    for (const jobId of jobIds) set.run(at, jobId);
  }
  setOrigin(jobIds: string[], origin: string) {
    const set = this.db.prepare('UPDATE jobs SET origin=? WHERE id=? AND origin IS NULL');
    for (const jobId of jobIds) set.run(origin, jobId);
  }
  backfillOrigins() {
    if (!this.db.prepare('SELECT 1 FROM jobs WHERE origin IS NULL LIMIT 1').get()) return;
    this.db.transaction(() => {
      this.db.exec(`UPDATE jobs SET origin=(SELECT s.connector FROM job_listings jl JOIN listings l ON l.id=jl.listing_id
        JOIN source_documents d ON d.id=l.document_id JOIN sources s ON s.id=d.source_id
        WHERE jl.job_id=jobs.id AND s.connector<>'manual' ORDER BY l.first_seen_at LIMIT 1) WHERE origin IS NULL`);
      const imports = this.db.prepare(`SELECT entity_id, input_key, payload_json FROM tasks WHERE kind='import' AND state='succeeded'
        AND payload_json LIKE '%"jobIds":[%' ORDER BY created_at`).all() as {entity_id: string; input_key: string; payload_json: string}[];
      for (const t of imports) {
        const ids = (JSON.parse(t.payload_json).jobIds || []) as string[];
        if (ids.length) this.setOrigin(ids, originOf('import', t.entity_id, t.input_key));
      }
    })();
  }
  // Changes whenever anything the job list shows changes (kept answers about jobs use it).
  jobsRevision(){return jobsRevision(this.db);}
  private readJobs(jobId?: string | string[]): Job[] {
    const subset = Array.isArray(jobId) ? 'AND j.id IN (SELECT value FROM json_each(?))' : jobId ? 'AND j.id=?' : '';
    const params = Array.isArray(jobId) ? [JSON.stringify(jobId)] : jobId ? [jobId] : [];
    // Listing counts in one grouped pass (three per-job subqueries before; same numbers).
    const counts = `SELECT jl.job_id, count(*) n, sum(s.connector IN ${BOARD_SQL}) gh, sum(s.connector IN ${BOARD_SQL} AND l.availability='open') gho
      FROM job_listings jl JOIN listings l ON l.id=jl.listing_id JOIN source_documents d ON d.id=l.document_id JOIN sources s ON s.id=d.source_id
      ${subset.replace('AND j.id', 'WHERE jl.job_id')} GROUP BY jl.job_id`;
    const rows = this.db.prepare(`WITH c AS (${counts}) SELECT j.*,v.normalized_json,u.state userState,u.revision userRevision,
      a.details_json,a.valid_until,a.assessed_at,coalesce(c.n,0) source_count,coalesce(c.gh,0) gh_count,coalesce(c.gho,0) gh_open
      FROM jobs j LEFT JOIN c ON c.job_id=j.id JOIN job_versions v ON v.id=(SELECT id FROM job_versions WHERE job_id=j.id ORDER BY version_number DESC LIMIT 1)
      JOIN job_user_state u ON u.job_id=j.id LEFT JOIN assessments a ON a.id=(SELECT id FROM assessments
        WHERE job_id=j.id ORDER BY assessed_at DESC,rowid DESC LIMIT 1)
      WHERE merged_into_id IS NULL ${subset} ORDER BY j.first_seen_at DESC,j.id DESC`).all(...params, ...params) as Row[];
    return rows.map(j => {
      const detail=JSON.parse(j.details_json||'{}');const availability=j.gh_count?j.gh_open?'open':'not_listed':detail.availability;
      return {...JSON.parse(j.normalized_json),...detail,id:j.id,revision:j.revision,firstSeenAt:j.first_seen_at,origin:j.origin||null,yoursAt:j.yours_at??null,userState:j.userState,userRevision:j.userRevision,sourceCount:j.source_count,stale:!j.valid_until||j.valid_until<=Date.now(),availability,validUntil:j.valid_until??undefined};
    });}
  job(jobId:string){return this.jobs(jobId)[0];}
  // Raw board responses were kept forever (144 MB of 309 MB) though nothing reads them after parsing: the job,
  // listing and version rows hold what was read. Each posting keeps its newest raw response; an older one loses its
  // body after 7 days, any past its retained_until too (the hash stays, so an unchanged response is still recognised).
  // Daily from the worker.
  prune(now=Date.now()){const DAY=86400000;return this.db.transaction(()=>({
    raw:this.db.prepare('UPDATE document_versions SET payload=NULL WHERE payload IS NOT NULL AND (retained_until<? OR (created_at<? AND EXISTS (SELECT 1 FROM document_versions n WHERE n.document_id=document_versions.document_id AND n.created_at>document_versions.created_at)))').run(now,now-7*DAY).changes}))();}
  detail(jobId:string){const job=this.job(jobId);if(!job)return null;return {job,sources:this.db.prepare('SELECT s.connector,d.original_url,d.first_seen_at,d.last_seen_at FROM job_listings jl JOIN listings l ON l.id=jl.listing_id JOIN source_documents d ON d.id=l.document_id JOIN sources s ON s.id=d.source_id WHERE jl.job_id=?').all(jobId),history:this.db.prepare('SELECT * FROM job_events WHERE job_id=? ORDER BY created_at DESC').all(jobId)};}
  userState(jobId:string,state:string,revision:number){return this.db.transaction(()=>{const result=this.db.prepare('UPDATE job_user_state SET state=?,revision=revision+1,updated_at=? WHERE job_id=? AND revision=?').run(state,Date.now(),jobId,revision);if(!result.changes)return false;this.event(jobId,'user_state',{state});return true;})();}
}
const jobsRevision = tableRevision('studio_jobs_revision', ['jobs:revision,merged_into_id,first_seen_at,origin,yours_at', 'job_versions', 'job_user_state', 'assessments', 'job_listings', 'listings:availability,document_id', 'source_documents:source_id', 'sources:connector']);
// The inbox rule: in your role families and scope, possibly open, not dismissed (api.ts counts; worker.ts auto-triage).
export const relevantJob=(j:Job)=>placeShown(j)&&j.family!=='other'&&(!me().families||j.yoursAt||me().families!.includes(j.family))&&careerOf(j).status!=='out'&&(j.geography!=='explicit_conflict'||inYourPlaces(j))&&!(j.sponsorship==='explicit_no'&&needsVisa())&&j.availability!=='not_listed'&&j.availability!=='closed_confirmed'&&j.userState!=='dismissed';
// Where the job is: 'us', or anything else for every country you look in.
// The Jobs list and the deck both use it.
const INDIA=/\b(india|bengaluru|bangalore|hyderabad|pune|chennai|mumbai|gurugram|gurgaon|noida|delhi|kolkata|ahmedabad)\b/i;
// Places outside the US the classifier can leave unresolved (a city with no country): enough to keep them out of "US".
const ABROAD=/\b(canada|montr[eé]al|toronto|vancouver|ontario|qu[eé]bec|london|united kingdom|england|uk|germany|berlin|munich|paris|france|ireland|dublin|singapore|china|shanghai|beijing|japan|tokyo|australia|sydney|mexico|brazil|poland|netherlands|amsterdam|spain|israel|tel aviv|philippines|vietnam|korea|taiwan|belgium|brussels|italy|milan|norway|oslo|deutschland|bundesweit|tbilisi|batumi)\b/i;
// A trailing country code a US state can't be ("Nantes, Pays de la Loire, FR"); DE, IL, IN and CA are states too.
const ABROAD_CODE=/,\s*(?:FR|BE|IT|NO|GB|ES|NL|SE|DK|FI|PL|PT|CH|AT|IE|CZ|RO)\s*$/;
// Strictly: a place counts only when it shows it. Before, any place not on a
// list of foreign countries passed as maybe-US, so "Riyadh" (one employer's Middle East role) reached Needs you.
// A listing of several places counts when one of them does; "Remote" alone counts only when the posting says US.
const US_CODES=new Set('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR'.split(' '));
const US_NAMES=/\b(united states|usa|u\.s\.a?\.?|alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington,? d\.?c\.?|west virginia|wisconsin|wyoming|san francisco|bay area|silicon valley|seattle|boston|chicago|los angeles|austin|denver|atlanta|miami|nyc|manhattan|brooklyn|mountain view|palo alto|menlo park|sunnyvale|san jose|cambridge, ma|pittsburgh|philadelphia|dallas|houston|san diego|portland, or|salt lake city|minneapolis|detroit|raleigh|phoenix|indianapolis|ann arbor|reston|san bernardino)\b/i;
// The city alone: "San Carlos  - Hybrid", "Greater Indianapolis", "Dallas Warehouse" (US jobs were dropped).
const bare=(p:string)=>p.trim().replace(/\s*(?:[-–]\s*|\()(?:hybrid|remote|on-?site|in[- ]office)\)?\s*$/i,'').replace(/^greater\s+/i,'').replace(/\s+(?:area|metro|warehouse|office|campus|hq)$/i,'').trim();
// "City, ST" with a US state is the US even when the city's name is also abroad ("Paris, TX", "Dublin, OH"); with
// a code that is also a country (CA, DE, IL, IN) a foreign city stays abroad ("Toronto, CA", "Munich, DE").
const TWO_WAY=new Set(['CA','DE','IL','IN']);
const cityState=(t:string)=>{const m=/^([^,]+),\s*([A-Z]{2})$/.exec(t);return !!m&&US_CODES.has(m[2])&&!(TWO_WAY.has(m[2])&&ABROAD.test(m[1]));};
const usPlace=(p:string)=>{const t=bare(p);if(t&&cityState(t)&&!INDIA.test(t))return true;
  if(!t||ABROAD.test(t)||ABROAD_CODE.test(t)||INDIA.test(t))return false;
  if(US_NAMES.test(t)||/\bUS\b|\bU\.S\.|^US[-\s]/.test(t))return true;
  // A state code first, Workday's way: "VA - Reston, 11951 Freedom Dr", "UT - Sandy" (spaces around the dash, so
  // "DE-Berlin-Trion Building" stays Germany).
  const codes=[...t.matchAll(/(?:,\s*|\bUS-)([A-Z]{2})\b/g)].map(m=>m[1]),lead=/^([A-Z]{2})\s+-\s/.exec(t)?.[1];
  // "Smithfield VA Finance Building": city then state with no comma. Not a code that is also a country's.
  const plain=/^[A-Z][a-z]+(?: [A-Z][a-z]+)? ([A-Z]{2})(?:\s|$)/.exec(t)?.[1];
  return [...codes,lead,plain&&!TWO_WAY.has(plain)?plain:undefined].some(c=>!!c&&US_CODES.has(c));};
// Only a lowercase "or"/"and" joins places: "Portland, OR" is Oregon, not "Portland" or something.
const parts=(loc:string)=>loc.split(/\s*(?:;|\||\/|\bor\b|\band\b)\s*/).filter(Boolean);
// No place, "Remote", or a bare city ("Long Beach", "Ann Arbor"): the posting's own text decides. A bare city counts
// when the text names it with a US state ("Long Beach, CA"); no place or remote when it says the US.
const US_TEXT=/\b(remote[- ]?\(?us\)?|us[- ]based|based in the (us|united states)|within the (us|united states)|anywhere in the (us|united states)|united states)\b/i;
const remoteUs=(j:{location?:string;description?:string})=>{const loc=(j.location||'').trim(),d=j.description||'';
  if(!loc||/^(remote|anywhere|distributed)\b/i.test(loc))return US_TEXT.test(d)&&!ABROAD.test(loc);
  if(ABROAD.test(loc)||INDIA.test(loc))return false;
  return parts(loc).map(bare).some(c=>{if(!c||/[,(]/.test(c))return false;
    const m=new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')},\\s*([A-Z]{2})\\b`).exec(d);return !!m&&US_CODES.has(m[1]);});};
export const inUs=(j:{location?:string;description?:string})=>parts(j.location||'').some(usPlace)||remoteUs(j);
export const inIndia=(j:{location?:string})=>INDIA.test(j.location||'');
// The countries you look in (profile.json jobSearch.countries; the US when you haven't said). The US and India are read
// from a city or state too; any other country counts when the posting names it.
const countryIn=(c:string,j:{location?:string;description?:string})=>/^(us|usa|united states)$/i.test(c)?inUs(j):/^india$/i.test(c)?inIndia(j)
  :new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`,'i').test(j.location||'');
export const inYourPlaces=(j:{location?:string;description?:string})=>me().countries.some(c=>countryIn(c,j));
// When a job was posted, or found when the posting gives no date: every "newest first" list sorts by it.
export const postedOf = (j: {publishedAt?: number | null; firstSeenAt: number}) => j.publishedAt ?? j.firstSeenAt;
// What the screens show: your countries, and any job you imported yourself, whatever its place says.
// Studio acting on its own (lane C, the Auto-apply queue, reading forms ahead) keeps to inYourPlaces.
export const placeShown=(j:{location?:string;description?:string;yoursAt?:number|null})=>!!j.yoursAt||inYourPlaces(j);
// Every place named is outside the US ("Berlin ; London"); for a posting matched to a US ad with no city (resolve.ts).
export const onlyAbroad=(location:string)=>!!location&&!inUs({location})&&parts(location).every(p=>ABROAD.test(p)||ABROAD_CODE.test(p));
export function inWhere(j:Job,where:string){
  if(j.yoursAt)return true;
  if(where==='us'&&me().countries.some(c=>/^(us|usa|united states)$/i.test(c)))return inUs(j);
  return inYourPlaces(j);
}
// Same posting and same title: a generic careers link shared by two roles is never one job.
export const titleKey=(t:string)=>t.toLowerCase().replace(/^\s*(application|apply)( for)?\s*[:\-–]\s*/,'').replace(/[^a-z0-9]+/g,' ').trim();
// A job site's name is not the employer ("Rippling Recruiting"): the employer is taken from "About <Name>" in the text.
const ATS_NAME=/^(rippling|greenhouse|lever|ashby|workday|smartrecruiters|bamboohr|jobvite|icims|workable|breezy|jazzhr|recruitee)( recruiting| jobs| careers| hr| ats)?$/i;
export function employerOf(company:string,text:string){if(!ATS_NAME.test(company.trim()))return company;const m=/\bAbout ((?:[A-Z][\w&'.-]*)(?: (?:[A-Z][\w&'.-]*|of|and|&)){0,4})/.exec(text);return m?m[1].replace(/\s+(?:of|and|&)$/,''):company;}
export function makeRole(input:{title:string;company:string;location?:string;text:string;url?:string}):Role {
  const description=plain(input.text);const url=input.url?httpUrl(input.url).href:null;
  // An apply page's heading ("Application: Data Engineer") is still the job's title.
  input={...input,title:input.title.replace(/^\s*(application|apply)( for)?\s*[:\-–]\s*/i,''),company:employerOf(input.company,description)};
  return {title:input.title.trim(),company:input.company.trim(),location:input.location?.trim()||'',description,url,family:family(input.title),arrangement:/hybrid/i.test(`${input.location} ${description}`)?'hybrid':/\bremote\b/i.test(`${input.location} ${description}`)?'remote':/on.site|onsite/i.test(description)?'onsite':'unknown',publishedAt:null,updatedAt:null,...(url&&(greenhouseIdentity(url)||atsIdentity(url))?{provider:(greenhouseIdentity(url)||atsIdentity(url))!}:{})};
}
