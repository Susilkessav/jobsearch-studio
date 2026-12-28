import {isOwnImport, originOf} from './origin.ts';
import {timedQueue} from './background-status.ts';
import {background} from './model-queue.ts';
import {flushReceiptExports} from './receipt-exports.ts';
import {autoTick} from './auto.ts';
import {beta} from './beta.ts';
import {sendTick} from './sending.ts';
import {randomUUID} from 'node:crypto';
import {Store, makeRole, relevantJob} from './store.ts';
import {safeFetch,greenhouseIdentity,atsIdentity,httpUrl} from './fetch.ts';
import {LISTS,resolveLink} from './lists.ts';
import {fetchIfChanged,learnIntervals,paced} from './poll.ts';
import {sponsorFor} from './sponsors.ts';
import {workdayBoardOf,workdayRole,workdaySearch} from './workday.ts';
import {importHn} from './hn.ts';
import {boardOf,followBoard} from './boards.ts';
import {notifyTick, startupNudge} from './notify.ts';
import {apifyTick} from './apify.ts';
import {blueskyTick} from './bluesky.ts';
import {cleanup} from './retention.ts';
import {careerOf, family, classify} from './classify.ts';
import {id,hash} from './db.ts';
import {triage,tailor} from './studio.ts';
import {buildBrief,companyKey} from './briefs.ts';
import {scanMail} from './mail.ts';
import {scanAlerts} from './alerts.ts';
import {picksToSearch,resolveSweep,searchPicks} from './resolve.ts';
import {findPostJobs, followRoundups} from './posts.ts';
import {refreshYc} from './careers.ts';
import {importYc} from './yc.ts';
import {sendRuleTick} from './send-rule.ts';
import {formdSetting, importFormd} from './formd.ts';
import {draftDue, prepareStartups} from './startup-prep.ts';
import {dayOf} from './startups.ts';
import {fetchPosting, workdayIdentity, type Posting} from './importers.ts';
import type {Job, Role} from '../../../packages/contracts/src/index.ts';
type Fetcher=typeof safeFetch;
export function greenhouseRole(post:any,board:string,company:string):Role {
  if(!post||!Number.isSafeInteger(post.id)||typeof post.title!=='string'||typeof post.content!=='string'||typeof post.absolute_url!=='string')throw new Error('Greenhouse response schema changed or lacks job content.');
  const role=makeRole({title:post.title,company,location:post.location?.name||'',text:post.content,url:post.absolute_url});
  return {...role,provider:{board,id:String(post.id)},publishedAt:post.first_published&&Number.isFinite(Date.parse(post.first_published))?Date.parse(post.first_published):null,updatedAt:post.updated_at&&Number.isFinite(Date.parse(post.updated_at))?Date.parse(post.updated_at):null};
}
const when=(v:unknown)=>{const t=typeof v==='number'?v:typeof v==='string'?Date.parse(v):NaN;return Number.isFinite(t)?t:null;};
const place=(w:unknown)=>{const k=String(w||'').toLowerCase().replace(/[^a-z]/g,'');return k==='remote'?'remote':k==='hybrid'?'hybrid':k==='onsite'?'onsite':null;};
// Ashby posting API (api.ashbyhq.com/posting-api/job-board/<org>): unlisted postings are skipped by the caller.
export function ashbyRole(post:any,board:string,company:string):Role {
  if(!post||typeof post.id!=='string'||typeof post.title!=='string'||typeof post.jobUrl!=='string'||typeof (post.descriptionHtml??post.descriptionPlain)!=='string')throw new Error('Ashby response schema changed or lacks job content.');
  const location=[post.location,...(post.secondaryLocations||[]).map((l:any)=>l?.location)].filter(Boolean).join('; ')+(post.isRemote&&!/remote/i.test(post.location||'')?' (Remote)':'');
  const role=makeRole({title:post.title,company,location,text:post.descriptionHtml??post.descriptionPlain,url:post.jobUrl});
  return {...role,arrangement:place(post.workplaceType)||role.arrangement,provider:{board,id:post.id.toLowerCase(),ats:'ashby'},publishedAt:when(post.publishedAt),updatedAt:when(post.updatedAt)};
}
// Lever postings API (api.lever.co/v0/postings/<org>?mode=json): the description, its bullet lists and the closing section.
export function leverRole(post:any,board:string,company:string):Role {
  if(!post||typeof post.id!=='string'||typeof post.text!=='string'||typeof post.hostedUrl!=='string'||typeof (post.description??post.descriptionPlain)!=='string')throw new Error('Lever response schema changed or lacks job content.');
  const text=[post.description??post.descriptionPlain,...(post.lists||[]).map((l:any)=>`<h3>${l.text||''}</h3><ul>${l.content||''}</ul>`),post.additional||''].join('\n');
  const c=post.categories||{};const location=(Array.isArray(c.allLocations)&&c.allLocations.length?c.allLocations.join('; '):c.location)||'';
  const role=makeRole({title:post.text,company,location,text,url:post.hostedUrl});
  return {...role,arrangement:place(post.workplaceType)||role.arrangement,provider:{board,id:post.id.toLowerCase(),ats:'lever'},publishedAt:when(post.createdAt),updatedAt:null};
}
// Workable (apply.workable.com/api/v1/widget/accounts/<account>?details=true): description, requirements, benefits.
export function workableRole(post:any,board:string,company:string):Role {
  if(!post||typeof post.shortcode!=='string'||typeof post.title!=='string'||typeof post.url!=='string'||typeof post.description!=='string')throw new Error('Workable response schema changed or lacks job content.');
  const location=(Array.isArray(post.locations)&&post.locations.length?post.locations:[post]).map((l:any)=>[l.city,l.region||l.state,l.country].filter(Boolean).join(', ')).filter(Boolean).join('; ')+(post.telecommuting?' (Remote)':'');
  const role=makeRole({title:post.title,company,location,text:[post.description,post.requirements&&`<h3>Requirements</h3>${post.requirements}`,post.benefits&&`<h3>Benefits</h3>${post.benefits}`].filter(Boolean).join('\n'),url:post.url});
  return {...role,arrangement:post.telecommuting?'remote':role.arrangement,provider:{board,id:post.shortcode.toLowerCase(),ats:'workable'},publishedAt:when(post.published_on),updatedAt:null};
}
// Recruitee (<company>.recruitee.com/api/offers/): the offers list carries each description and requirements.
export function recruiteeRole(post:any,board:string,company:string):Role {
  if(!post||post.id===undefined||typeof post.title!=='string'||typeof post.careers_url!=='string'||typeof post.description!=='string')throw new Error('Recruitee response schema changed or lacks job content.');
  const role=makeRole({title:post.title,company:post.company_name||company,location:post.location||[post.city,post.country].filter(Boolean).join(', ')+(post.remote?' (Remote)':''),text:[post.description,post.requirements&&`<h3>Requirements</h3>${post.requirements}`].filter(Boolean).join('\n'),url:post.careers_url});
  return {...role,arrangement:post.remote?'remote':post.hybrid?'hybrid':role.arrangement,provider:{board,id:String(post.id),ats:'recruitee'},publishedAt:when(post.published_at||post.created_at),updatedAt:when(post.updated_at)};
}
// SmartRecruiters (api.smartrecruiters.com/v1/companies/<id>/postings): the list has no description, so a posting's
// details are fetched (as an import does) only for titles that fit you; post._posting holds them.
export function smartRecruitersRole(post:any,board:string,company:string):Role {
  const p=post?._posting;if(!post||typeof post.id!=='string'||typeof post.name!=='string'||!p?.text)throw new Error('SmartRecruiters response schema changed or lacks job content.');
  const role=makeRole({title:post.name,company:post.company?.name||company,location:p.location,text:p.text,url:p.url});
  return {...role,provider:{board,id:post.id.toLowerCase(),ats:'smartrecruiters'},publishedAt:when(post.releasedDate),updatedAt:null};
}
// A board or list posting worth triaging: relevant, and entry-level, borderline or silent about seniority.
export const triageable=(j:Job)=>relevantJob(j)&&['entry_level','borderline','unknown'].includes(j.seniority);
export const untriaged=(store:Store)=>store.jobs().filter(j=>triageable(j)&&!store.db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='triage'").get(j.id));
const BOARD_HOSTS:Record<string,string[]>={greenhouse:['boards.greenhouse.io','job-boards.greenhouse.io'],ashby:['jobs.ashbyhq.com'],lever:['jobs.lever.co'],workable:['apply.workable.com'],recruitee:[],smartrecruiters:['jobs.smartrecruiters.com','careers.smartrecruiters.com'],workday:[]};
const INVENTORY:Record<string,(board:string)=>string>={greenhouse:b=>`https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=true`,ashby:b=>`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(b)}?includeCompensation=true`,lever:b=>`https://api.lever.co/v0/postings/${encodeURIComponent(b)}?mode=json`,
  workable:b=>`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(b)}?details=true`,recruitee:b=>`https://${encodeURIComponent(b)}.recruitee.com/api/offers/`,smartrecruiters:b=>`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(b)}/postings?limit=100&offset=0`};
const ROLE:Record<string,(post:any,board:string,company:string)=>Role>={greenhouse:greenhouseRole,ashby:ashbyRole,lever:leverRole,workable:workableRole,recruitee:recruiteeRole,smartrecruiters:smartRecruitersRole};
// A job worth applying to (one that was prepared: it is in the Auto-apply queue) gets its company's brief, once per
// company, and again when a new job there comes after 30 days ("Rebuild" on the brief runs it at any time). Not when a
// brief task for the company is already waiting or ran in the last day: 32 one employer jobs triaged together had queued 32
// briefs before the first one finished, and a failed brief was retried by every job after it.
export function queueBrief(store:Store,jobId:string,now=Date.now()){
  const db=store.db,v=db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='triage' ORDER BY created_at DESC LIMIT 1").get(jobId) as {d:string}|undefined,j=store.job(jobId);
  if(!j||careerOf(j).status!=='target'||!v||!/^APPLY/.test(JSON.parse(v.d).verdict)||!db.prepare('SELECT 1 FROM auto_apply WHERE job_id=?').get(jobId))return false;
  const key=companyKey(j.company);
  if(db.prepare('SELECT 1 FROM company_briefs WHERE company_key=? AND brief_json IS NOT NULL AND built_at>?').get(key,now-30*86400000))return false;
  if(db.prepare("SELECT 1 FROM tasks WHERE kind='brief' AND input_key=? AND (state IN ('queued','running') OR created_at>?)").get(key,now-86400000))return false;
  store.enqueue('brief',jobId,key);return true;
}
// What each background task is, as the dashboard's activity list says it.
export const TASK_SAY:Record<string,string>={collect:'Checking job sources for new postings',import:'Importing postings',triage:'Checking the fit',tailor:'Writing the resume',brief:'Researching the company',list:'Reading a job list',hn:"Reading HN Who's hiring"};
const QUICK_SLOTS = 3, RESUME_SLOTS = 3;
export class Worker {
  owner=randomUUID();busy=false;slowBusy=false;resumeBusy=false;stopping=false;timer:ReturnType<typeof setInterval>|undefined;
  // autoTriage: imported jobs, and entry-level inbox jobs from boards, get a triage task, which queues the resume draft (on in the app, off in tests).
  // mail: read Gmail for receipts every 15 minutes while an application is open (on in the app, off in tests).
  mailAt=0;alertsAt=0;mailBusy=false;listAt=0;hnAt=0;ycAt=0;prepAt=0;formdAt=0;ruleAt=0;sweepAt=0;resolveAt=0;pickAt=0;resolveBusy=false;sendAt=0;sendBusy=false;notifyAt=0;apifyAt=0;pruneAt=0;
  pending = new Set<Promise<unknown>>();
  private track(work: Promise<unknown>) {
    const done = work.catch(() => {}).finally(() => { this.pending.delete(done); });
    this.pending.add(done);
  }
  // pace (on in the app): one request at a time per site, and a site that refused is left alone until it said to come
  // back (poll.ts). Off in tests, whose fake sites answer at once.
  constructor(public store:Store,public fetcher:Fetcher=safeFetch,public opts:{autoTriage?:boolean;mail?:boolean;lists?:boolean;followBoards?:boolean;pace?:boolean;slowMs?:number}={}){if(opts.pace)this.fetcher=paced(fetcher as any) as Fetcher;}
  // Auto-apply's check: it ran every second and took most of Studio's CPU (comparing every queued job with every
  // applied one). It runs now when anything was written since its last run (total_changes counts every write on this
  // connection), when a scheduled application has newly come due, and at least once a minute.
  autoAt=0;autoChanges=-1;
  autoCheck(now=Date.now()){
    const db=this.store.db,changes=db.prepare('SELECT total_changes() n').pluck().get() as number;
    const due=db.prepare("SELECT 1 FROM auto_apply WHERE state='scheduled' AND due_at<=? AND due_at>?").get(now,this.autoAt);
    if(changes===this.autoChanges&&!due&&now-this.autoAt<60000)return false;
    timedQueue(() => autoTick(this.store));
    this.autoAt=now;this.autoChanges=db.prepare('SELECT total_changes() n').pluck().get() as number;
    return true;
  }
  // Phase B: a lane runs several tasks side by side; they mostly wait on hosted models, TeX and web requests. Each
  // tick claims up to the lane's limit and waits for them all, so a tick still returns with its work done. The claim never
  // takes a task whose job already has the same kind running, and each site's requests still take turns (paced).
  async several(lane:'quick'|'resume',slots:number,go:(t:Record<string,any>)=>Promise<unknown>){
    const runs:Promise<unknown>[]=[];
    for(let i=0;i<slots&&!this.stopping;i++){const task=this.store.claim(this.owner,Date.now(),lane,lane==='resume'?slots:undefined);if(!task)break;
      runs.push(go(task).catch(e=>console.error(`${lane} task:`,(e as Error).message)));}
    await Promise.all(runs);
  }
  start(){this.store.clearWaitingCopies();this.timer=setInterval(()=>{void this.tick();},1000);void this.tick();}
  // A slow check stops at its next posting, keeping what it has.
  async stop(){this.stopping=true;clearInterval(this.timer);while(this.busy||this.slowBusy||this.resumeBusy||this.mailBusy||this.sendBusy||this.resolveBusy||this.pending.size)await new Promise(r=>setTimeout(r,25));}
  async tick(){
    if (this.stopping) return;
    // The early version leaves out mail, outreach and startups (beta.ts).
    const full=!beta(),mail=this.opts.mail&&full,startups=this.opts.lists&&full;
    // R4: approved emails, checked and sent once a minute (only in the app; nothing is sent unless Sending is on).
    if(mail&&!this.sendBusy&&Date.now()-this.sendAt>60000){this.sendAt=Date.now();this.sendBusy=true;void sendTick(this.store).catch(()=>{}).finally(()=>{this.sendBusy=false;});}
    // A Mac notification when something new needs you (only in the app; notify.ts).
    if(this.opts.mail&&Date.now()-this.notifyAt>5*60000){this.notifyAt=Date.now();try{notifyTick(this.store);}catch{}if(full)try{startupNudge(this.store);}catch{}}
    // Hiring posts by Apify, once a day when on (apify.ts; within your monthly cap).
    if(mail&&Date.now()-this.apifyAt>3600000){this.apifyAt=Date.now();this.track(apifyTick(this.store));this.track(blueskyTick(this.store));}
    // Daily: raw board responses nobody reads any more (store.prune), and the working copies you chose to
    // delete after a few days (retention.ts).
    // Daily too: each board's interval, from how often it posted roles that fit you (poll.ts).
    if(this.opts.mail&&Date.now()-this.pruneAt>86400000){this.pruneAt=Date.now();try{this.store.prune();cleanup(this.store);learnIntervals(this.store,c=>!!sponsorFor(this.store,c)?.found);}catch{}}
    // Job-alert emails (alerts.ts): read every 15 minutes, read-only; their fitting job links become imports.
    if(mail&&Date.now()-this.alertsAt>15*60000){this.alertsAt=Date.now();this.track(scanAlerts(this.store));}
    if(mail&&!this.mailBusy&&Date.now()-this.mailAt>15*60000){this.mailAt=Date.now();this.mailBusy=true;void scanMail(this.store).catch(()=>{}).finally(()=>{this.mailBusy=false;});}
    // lists: hourly from 7am to 11pm, the new-grad lists' new postings become imports (on in the app, off in tests).
    // They were read once a day, though the Simplify list had the best yield of any automatic source.
    if(this.opts.lists&&Date.now()-this.listAt>3600000){this.listAt=Date.now();const h=new Date().getHours();if(h>=7&&h<23)for(const k of Object.keys(LISTS))this.store.enqueueOnce('list',k,String(Math.floor(Date.now()/3600000)));}
    // HN "Who is hiring": once a month, from the 2nd (the thread is posted on the 1st or 2nd; the task key is the month).
    // Tomorrow's startups prepared overnight (startup-prep.ts), from 8 PM; the task key is the day they're for.
    if(startups&&Date.now()-this.prepAt>3600000){this.prepAt=Date.now();const h=new Date().getHours();if(h>=20||h<5)this.store.enqueue('startups-prep','tomorrow',dayOf(Date.now()+12*3600000));}
    // SEC Form D's recently raised startups (formd.ts): once a day, only once you've given SEC a contact address.
    if(startups&&Date.now()-this.formdAt>3600000){this.formdAt=Date.now();if(formdSetting(this.store).email)this.store.enqueue('formd','sec',new Date().toISOString().slice(0,10));}
    // Sending by rule (send-rule.ts): every 15 minutes; off unless you turned it on.
    if(mail && Date.now()-this.ruleAt>15*60000){
      this.ruleAt=Date.now();
      try { draftDue(this.store); } catch { /* Retry next tick without interrupting the sending rules. */ }
      try { sendRuleTick(this.store); } catch {}
    }
    // YC's hiring startups (yc.ts): once a day; the task key is the date.
    if(startups&&Date.now()-this.ycAt>3600000){this.ycAt=Date.now();this.store.enqueue('yc','hiring',new Date().toISOString().slice(0,10));}
    if(startups&&Date.now()-this.hnAt>3600000){this.hnAt=Date.now();const d=new Date();if(d.getUTCDate()>=2)this.store.enqueue('hn','whoishiring',d.toISOString().slice(0,7));}
    // Hourly: any relevant job still without a triage gets one (a board posting may arrive before auto-triage or say
    // nothing about seniority; 69 relevant jobs were never triaged). Triage is rule-based and quick.
    // Hourly: job-board ads (LinkedIn, Indeed …) get the employer's own posting of the role, 15 at a time (resolve.ts).
    if(this.opts.lists&&!this.resolveBusy&&Date.now()-this.resolveAt>3600000){this.resolveAt=Date.now();this.resolveBusy=true;void refreshYc().catch(()=>{}).then(()=>resolveSweep(this.store,u=>this.fetcher(u))).catch(()=>{}).then(()=>findPostJobs(this.store)).then(()=>followRoundups(this.store)).catch(()=>{}).finally(()=>{this.resolveBusy=false;});}
    // A job you just applied to whose only link is an ad: its employer's posting is looked for within a minute,
    // not at the next hourly search. The same flag, so one job is never searched twice at once.
    if(this.opts.lists&&!this.resolveBusy&&Date.now()-this.pickAt>30000){this.pickAt=Date.now();if(picksToSearch(this.store).length){this.resolveBusy=true;void searchPicks(this.store,u=>this.fetcher(u)).catch(()=>{}).finally(()=>{this.resolveBusy=false;});}}
    if(this.opts.autoTriage&&Date.now()-this.sweepAt>3600000){this.sweepAt=Date.now();for(const j of untriaged(this.store))this.store.enqueue('triage',j.id,'auto');}
    void this.slowTick().catch(e=>console.error('Slow board checks:',(e as Error).message));
    void this.resumeTick().catch(e => console.error('Resume worker:', (e as Error).message));
    if(this.busy)return;this.busy=true;
    try{flushReceiptExports(this.store);this.autoCheck();this.store.schedule();await this.several('quick',QUICK_SLOTS,task=>background(TASK_SAY[task.kind]||task.kind,()=>this.run(task),this.store.job(task.entity_id)?task.entity_id:undefined,task.id));}finally{this.busy=false;}
  }
  // Workday and SmartRecruiters checks, one at a time beside everything else.
  async slowTick(){
    if(this.slowBusy||this.stopping)return;this.slowBusy=true;
    try{this.store.schedule();const task=this.store.claim(this.owner,Date.now(),'slow');if(task)await background(TASK_SAY.collect,()=>this.run(task),undefined,task.id);}
    finally{this.slowBusy=false;}
  }
  async resumeTick() {
    if (this.resumeBusy || this.stopping) return;
    this.resumeBusy = true;
    try {
      await this.several('resume', RESUME_SLOTS, task => background(TASK_SAY.tailor, () => this.run(task), task.entity_id, task.id));
    } finally { this.resumeBusy = false; }
  }
  async run(t:Record<string,any>){
    // A slow check opens postings for at most 10 minutes; what it found is kept and the rest waits for the next check.
    const until=Date.now()+(this.opts.slowMs??10*60000);let cut=false;
    const outOfTime=()=>cut||(cut=this.stopping||Date.now()>=until);
    const CUT='Stopped before every posting was opened; the next check goes on from here.';
    let runId:string|undefined, importPosting:{url:string|null;title:string}|undefined;let sourceId=t.entity_id;let count=0;const results:string[]=[],existing:string[]=[],fromText:string[]=[],restored:string[]=[];
    const heartbeat=setInterval(()=>{try{this.store.renew(t);}catch{}},30000);
    try{
      if(t.kind==='collect'){
        const s=this.store.source(sourceId);if(s.access_state!=='enabled')throw new Error('Source paused.');
        const cfg=JSON.parse(s.config_json);const company=(this.store.db.prepare('SELECT display_name FROM companies WHERE id=?').get(s.company_id) as {display_name:string}).display_name;
        runId=this.store.startRun(t,sourceId);
        if(s.connector==='workday'){
          // Searched by your role terms; a posting seen before is only seen again, a new one is opened once. Ones that
          // don't fit are remembered (the source's cursor) so they aren't opened on every run.
          const b=workdayBoardOf(`https://${cfg.board}`);if(!b)throw new Error('Not a Workday career site.');
          const cursor=JSON.parse(s.committed_cursor_json||'{}'),skipped=new Set<string>(cursor.skipped||[]);
          for(const p of await workdaySearch((u,body)=>this.fetcher(u,undefined,undefined,{},body),b)){
            const key=(p.bulletFields?.[0]||p.externalPath).toLowerCase();if(skipped.has(key))continue;
            const known=this.store.db.prepare('SELECT l.id FROM listings l JOIN source_documents d ON d.id=l.document_id WHERE d.source_id=? AND d.external_key=?').get(s.id,key) as {id:string}|undefined;
            if(known){this.store.db.prepare('UPDATE listings SET last_seen_at=? WHERE id=?').run(Date.now(),known.id);continue;}
            if(outOfTime())continue;
            const role=await workdayRole(u=>this.fetcher(u),b,p);
            if(cfg.relevantOnly&&(family(role.title)==='other'||classify(role).seniority==='out_of_scope')){skipped.add(key);continue;}
            results.push(this.store.ingest(t,runId,s.id,key,role,JSON.stringify(p),true));count++;
          }
          this.store.db.prepare('UPDATE sources SET committed_cursor_json=? WHERE id=?').run(JSON.stringify({skipped:[...skipped].slice(-500)}),s.id);
          this.store.finishRun(t,runId,cut?'partial':'complete',[],cut?CUT:undefined);
        }else{
        // Verify that the supplied employer careers page links to this exact ATS tenant: once a week, not every run.
        if(!this.store.db.prepare('SELECT 1 FROM verification_checks WHERE source_id=? AND checked_at>?').get(s.id,Date.now()-7*86400000))try{
          const page=await this.fetcher(cfg.careersUrl);const url=httpUrl(page.url);
          const requested=httpUrl(cfg.careersUrl);const officialHost=requested.hostname.replace(/^www\./,'');
          const sameEmployer=url.hostname.replace(/^www\./,'')===officialHost;
          const links=[...plainLinks(page.body,page.url)];
          const found=links.some(link=>{try{const u=new URL(link);return BOARD_HOSTS[s.connector].includes(u.hostname)&&u.pathname.split('/')[1].toLowerCase()===cfg.board.toLowerCase();}catch{return false;}});
          const verified=sameEmployer&&found&&!/(greenhouse\.io|ashbyhq\.com|lever\.co)$/.test(requested.hostname);
          this.store.db.transaction(()=>{this.store.fence(t);this.store.db.prepare('INSERT INTO verification_checks VALUES (?,?,?,?,?,?)').run(id(),s.id,cfg.careersUrl,verified?1:0,Date.now(),verified?`Employer careers page links to this ${s.connector[0].toUpperCase()+s.connector.slice(1)} board.`:'Could not establish an employer-domain link to this board.');})();
        }catch(error){this.store.db.transaction(()=>{this.store.fence(t);this.store.db.prepare('INSERT INTO verification_checks VALUES (?,?,?,?,?,?)').run(id(),s.id,cfg.careersUrl,0,Date.now(),`Verification failed: ${(error as Error).message}`);})();}
        // Only when the board changed: an unchanged one answers 304 and its open listings are simply seen again.
        // 32 MB, as Ashby's list: SpaceX's Greenhouse and Veeva's Lever boards, with every description, are over 10 MB and
        // had never been read.
        const response=await fetchIfChanged(this.store,this.fetcher,INVENTORY[s.connector](cfg.board),32*1024*1024);
        if(!response){
          const open=this.store.db.prepare("SELECT d.external_key k FROM listings l JOIN source_documents d ON d.id=l.document_id WHERE d.source_id=? AND l.availability='open'").all(s.id) as {k:string}[];
          this.store.db.prepare("UPDATE listings SET last_seen_at=? WHERE availability='open' AND document_id IN (SELECT id FROM source_documents WHERE source_id=?)").run(Date.now(),s.id);
          this.store.finishRun(t,runId,'complete',open.map(o=>o.k));
        }else{
        const inventoryHash=hash(response.body);
        const payload=JSON.parse(response.body);
        // Greenhouse states its total; Ashby and Lever return the whole list (or an error object), so an array is the check.
        // Workable and Recruitee return their whole list; SmartRecruiters pages by 100 and states its total, so every page is
        // read (at most 60) and a list shorter than the total is incomplete, like Greenhouse's check.
        let posts:any[]|null=s.connector==='greenhouse'?(Array.isArray(payload.jobs)&&payload.meta&&payload.meta.total===payload.jobs.length?payload.jobs:null):s.connector==='ashby'?(Array.isArray(payload.jobs)?payload.jobs.filter((p:any)=>p.isListed!==false):null)
          :s.connector==='workable'?(Array.isArray(payload.jobs)?payload.jobs:null):s.connector==='recruitee'?(Array.isArray(payload.offers)?payload.offers:null):s.connector==='smartrecruiters'?(Array.isArray(payload.content)?[...payload.content]:null):(Array.isArray(payload)?payload:null);
        // Jobs you already have from this board. The fit filter is only for new postings: one that stops fitting is still
        // listed, so it is updated like any other, never taken as gone.
        const known=new Set((this.store.db.prepare('SELECT d.external_key k FROM listings l JOIN source_documents d ON d.id=l.document_id WHERE d.source_id=?').all(s.id) as {k:string}[]).map(r=>r.k));
        // SmartRecruiters postings on the list whose page didn't open: still listed, so never taken as gone.
        const unopened:string[]=[];let refused:Error|null=null,again=false,onBoard:number|null=null;
        if(posts&&s.connector==='smartrecruiters'){
          for(let page=1;posts.length<payload.totalFound&&page<60;page++){const r=JSON.parse((await this.fetcher(INVENTORY.smartrecruiters(cfg.board).replace('offset=0',`offset=${page*100}`))).body);if(!Array.isArray(r.content)||!r.content.length)break;posts.push(...r.content);}
          onBoard=posts.length;
          if(posts.length<payload.totalFound)posts=null;
          // Details only for titles that fit you, or jobs you have (a board like Bosch's lists thousands).
          // Postings never opened go first, so a check that runs out of time still brings the new ones.
          else{const opened=new Set((this.store.db.prepare('SELECT external_key k FROM source_documents WHERE source_id=?').all(s.id) as {k:string}[]).map(r=>r.k));
          posts.sort((a,b)=>Number(opened.has(String(a.id).toLowerCase()))-Number(opened.has(String(b.id).toLowerCase())));
          for(const p of posts)if(!cfg.relevantOnly||family(p.name)!=='other'||known.has(String(p.id).toLowerCase())){
            if(outOfTime())break;
            try{p._posting=await fetchPosting(`https://jobs.smartrecruiters.com/${cfg.board}/${p.id}`,u=>this.fetcher(u));}
            catch(e){
              // A refusal stops the check here; any other failure is tried again next time, except "not found".
              if(/HTTP (403|429|503)\b/.test((e as Error).message)){refused=e as Error;break;}
              unopened.push(String(p.id).toLowerCase());if(!/HTTP (404|410)\b/.test((e as Error).message))again=true;
            }
          }}
          if(posts)posts=posts.filter(p=>p._posting);
        }
        if(!posts)throw new Error('Feed inventory is incomplete or its schema changed. No absence inference performed.');
        if((onBoard??posts.length)===0&&s.last_success_at!==null&&(this.store.db.prepare('SELECT count(*) n FROM listings l JOIN source_documents d ON d.id=l.document_id WHERE d.source_id=?').get(s.id) as {n:number}).n>0)throw new Error('Unexpected empty board requires review; existing jobs preserved.');
        // The per-posting payloads carry the details. Keep the inventory's identity and count for the run.
        this.store.retainRaw(t,runId,s.id,'board-inventory',JSON.stringify({
          sha256:inventoryHash, entries:onBoard??posts.length,
        }),response.url);
        const seen:string[]=[];
        for(const post of posts){if(s.connector==='greenhouse'&&post.internal_job_id===null)continue;
          const key=String(post.shortcode??post.id).toLowerCase();
          const raw=JSON.stringify(post);
          const role=(ROLE[s.connector]||greenhouseRole)(post,cfg.board,company);
          // A followed board adds only roles that fit you: your role families, not too senior (as the Inbox shows).
          if(cfg.relevantOnly&&!known.has(key)&&(family(role.title)==='other'||classify(role).seniority==='out_of_scope')){
            if(post.id!==undefined||post.shortcode)this.store.retainRaw(t,runId,s.id,key,raw,role.url||null);
            continue;
          }
          results.push(this.store.ingest(t,runId,s.id,key,role,raw,true));seen.push(key);count++;}
        // Refused: what was opened is kept, and the task waits as long as the site asked (store.fail).
        if(refused)throw refused;
        // Cut short: no posting is taken as gone, and the list is read in full again next time (no 304).
        if(cut)this.store.finishRun(t,runId,'partial',seen,CUT);else{this.store.finishRun(t,runId,'complete',[...seen,...unopened]);if(!again)response.save();}}}
      }else if(t.kind==='import'){
        const payload=JSON.parse(t.payload_json);
        importPosting={url:payload.url||null,title:[payload.company,payload.title].filter(Boolean).join(' · ')};
        sourceId=(this.store.db.prepare("SELECT id FROM sources WHERE source_key='manual'").get() as {id:string}).id;runId=this.store.startRun(t,sourceId);
        // Step 8: any link. Greenhouse goes to its API (and step 7's form); other links go through importers.ts,
        // which may also find a Greenhouse form embedded on a company page and hand it back here.
        let identity=payload.url?greenhouseIdentity(payload.url):null;let role!:Role;let raw!:string;let posting:Posting|null=null;
        // Ashby and Lever links go to their posting APIs, like Greenhouse; their pages render in JavaScript.
        // Ashby and Lever only: a SmartRecruiters link has its own importer (importers.ts), its identity is for matching.
        let ats=payload.url?atsIdentity(payload.url):null;if(ats?.ats==='smartrecruiters')ats=null;
        // The page text the extension read (signed in, JavaScript run) is the fallback, not a reason to skip the ATS:
        // a Greenhouse, Ashby or Lever job (or a company page with ?gh_jid=) still comes from its API, which Fill
        // needs, and when that fetch fails (a rate limit, a page built in JavaScript) the text you saw is used instead.
        const structured=!payload.text||!!identity||!!ats||/[?&]gh_jid=\d/.test(payload.url||'');
        try{
          if(!structured)throw new Error('use the page text');
          if(ats){const company=payload.company||ats.board.charAt(0).toUpperCase()+ats.board.slice(1);
            if(ats.ats==='lever'){const r=await this.fetcher(`https://api.lever.co/v0/postings/${encodeURIComponent(ats.board)}/${ats.id}?mode=json`);role=leverRole(JSON.parse(r.body),ats.board,company);raw=r.body;}
            else{const r=await this.fetcher(INVENTORY.ashby(ats.board),undefined,32*1024*1024);const post=(JSON.parse(r.body).jobs||[]).find((p:any)=>String(p.id).toLowerCase()===ats!.id);if(!post)throw new Error('Ashby no longer lists this posting; it may be closed.');role=ashbyRole(post,ats.board,company);raw=JSON.stringify(post);}
          }else{
            if(!identity&&payload.url){posting=await fetchPosting(payload.url,u=>this.fetcher(u));if(posting.greenhouse)identity=posting.greenhouse;}
            if(identity){
              if(/\.eu\.greenhouse\.io/.test(new URL(payload.url).hostname))throw new Error('Regional Greenhouse URLs are not supported yet. Paste the description instead.');
              const response=await this.fetcher(`https://boards-api.greenhouse.io/v1/boards/${identity.board}/jobs/${identity.id}`);const post=JSON.parse(response.body);role=greenhouseRole(post,identity.board,post.company_name||payload.company||identity.board);raw=response.body;
            }else if(posting&&!(payload.text&&posting.fromText)){role=makeRole(posting);raw=JSON.stringify(posting);}
            else throw new Error('For this website, paste the job description, title, company and location.');
          }
        }catch(e){
          if(!payload.text)throw e;
          identity=null;ats=null;posting=null;role=makeRole(payload);raw=JSON.stringify(payload);
        }
        // Stable manual appearance identity follows a URL; text-only imports use the exact supplied role content.
        const wd=workdayIdentity(role.url||payload.url||'');const key=role.provider?`${role.provider.ats||'greenhouse'}:${role.provider.board}:${role.provider.id}`:wd?`workday:${wd}`:role.url||hash(JSON.stringify({title:role.title,company:role.company,location:role.location,text:role.description}));
        const jobId=this.store.ingest(t,runId,sourceId,key,role,raw,Boolean(identity||ats));results.push(jobId);count++;
        // Same posting pasted again (same Greenhouse id or the same link minus tracking): say so instead of a silent re-import.
        if(((this.store.db.prepare('SELECT first_seen_at f FROM jobs WHERE id=?').get(jobId) as any)?.f??Infinity)<t.created_at)existing.push(jobId);
        // A link you paste yourself for a job you dismissed or archived brings it back, saved (re-importing an
        // archived job said "already in your inbox" and left it hidden). Links found in captured posts don't.
        const st=this.store.db.prepare('SELECT state,revision FROM job_user_state WHERE job_id=?').get(jobId) as {state:string;revision:number}|undefined;
        if(t.entity_id==='manual'&&!/^(post|tsenta):/.test(t.input_key)&&st?.state==='dismissed'&&this.store.userState(jobId,'saved',st.revision))restored.push(jobId);
        if(posting?.fromText)fromText.push(jobId);
        this.store.finishRun(t,runId,'complete');
        // Existing collection workflows may follow a board. Importing one posting and links from hiring posts keep just the job.
        const other=boardOf(role.url||payload.url||'');
        const follow=this.opts.followBoards&&!payload.postingOnly&&!String(t.input_key).startsWith('post:');
        const board=follow?(identity?{ats:'greenhouse' as const,board:identity.board}:ats?{ats:ats.ats,board:ats.board}:other&&['workable','recruitee','smartrecruiters'].includes(other.ats)?other:null):null;
        if(board)followBoard(this.store,role.company,{...board,careersUrl:role.url||payload.url});
      }else if(t.kind==='list'){
        // Each posting link is imported once ever (its own task key); imports then triage as usual.
        // A link imported from any list counts as known, so a posting on two lists is imported once. The list's validators
        // are kept only when every pick was taken: a run that stopped at the limit reads the whole list again next hour.
        const list=LISTS[t.entity_id];if(!list)throw new Error(`Unknown list ${t.entity_id}.`);
        const r=await fetchIfChanged(this.store,this.fetcher,list.url,list.limit);
        if(r){const picks=await list.picks(r.body,u=>!!this.store.db.prepare("SELECT 1 FROM tasks WHERE kind='import' AND input_key=?").get(u),u=>resolveLink(this.store.db,this.fetcher,u),Date.now());
          for(const p of picks){this.store.enqueue('import',list.origin,p.url,{url:p.url,company:p.company});count++;}
          if(picks.length<25)r.save();}
      }else if(t.kind==='startups-prep'){
        const r=await prepareStartups(this.store);count=r.prepared;
      }else if(t.kind==='formd'){
        const r=await importFormd(this.store);
        if ('error' in r && r.error) throw new Error(r.error);
        count='added' in r?r.added||0:0;
      }else if(t.kind==='yc'){
        const r=await importYc(this.store,u=>this.fetcher(u,undefined,16*1024*1024));count=r.added+r.followed;
      }else if(t.kind==='hn'){
        const r=await importHn(this.store,u=>this.fetcher(u,undefined,16*1024*1024));count=r.added+r.followed;
      }else if(t.kind==='triage'){
        results.push(t.entity_id);await triage(this.store,t.entity_id);count++;
      }else if(t.kind==='brief'){
        results.push(t.entity_id);await buildBrief(this.store,t.entity_id);count++;
      }else if(t.kind==='tailor'){
        // A job you archived or skipped after its draft was queued gets no draft (116 were queued for jobs
        // already skipped, and the model kept writing them). One in progress when you skip it still finishes.
        if(this.store.job(t.entity_id)?.userState!=='dismissed'){results.push(t.entity_id);await tailor(this.store,t.entity_id);count++;}
      }else throw new Error('Unknown task type.');
      // Where these jobs came from, for those that don't have it yet (origin.ts).
      if(t.kind==='import'||t.kind==='collect'){const connector=t.kind==='collect'?(this.store.db.prepare('SELECT connector FROM sources WHERE id=?').get(t.entity_id) as {connector:string}|undefined)?.connector:null;
        this.store.setOrigin([...new Set(results)],originOf(t.kind,t.entity_id,t.input_key,connector));
        if(t.kind==='import'&&isOwnImport(t.entity_id,t.input_key))this.store.setYours([...new Set(results)]);}
      this.store.complete(t,{jobIds:[...new Set(results)],count,existing,fromText,restored,posting:importPosting});
      // Triage runs as its own task, so the import finishes now, a failure keeps its error (shown on the job), and the
      // queue keeps moving. Every import you paste is triaged; board and SimplifyJobs jobs only when they belong in your inbox and look entry
      // level. The task key makes it once per job ever ("Re-run triage" on the job runs it again).
      if(this.opts.autoTriage&&(t.kind==='import'||t.kind==='collect'))for(const jobId of new Set(results)){
        if(t.kind==='collect'||t.entity_id==='simplify'||t.entity_id==='apify-jobs'||/^tsenta:/.test(t.input_key)){ // list, ad and Tsenta imports: only roles that fit you
        const j=this.store.job(jobId);if(!j||!triageable(j))continue;}
        if(!this.store.db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='triage'").get(jobId))this.store.enqueue('triage',jobId,'auto');
      }
      if(this.opts.autoTriage&&t.kind==='triage')queueBrief(this.store,t.entity_id);
    }catch(error){const message=(error as Error).message;try{if(runId)this.store.finishRun(t,runId,count?'partial':'failed',[],message);this.store.fail(t,message,!!(error as {held?:boolean}).held);}catch{/* Fenced worker must not overwrite replacement results. */}}
    finally{clearInterval(heartbeat);}
  }
}
function plainLinks(html:string,base:string){const links:string[]=[];for(const match of html.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)){try{links.push(new URL(match[1].replace(/&amp;/g,'&'),base).href);}catch{}}return links;}

export {jobPostingFrom} from './importers.ts';
