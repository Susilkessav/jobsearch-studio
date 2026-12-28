import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {activity, modelStatus} from './model-queue.ts';
import {TASK_SAY} from './worker.ts';
import {canonicalJobId} from './duplicates.ts';
import {announce} from './live.ts';
import {dueSay} from './auto.ts';
import {workdayRefused} from './poll.ts';

const TASK_FIELDS = 'id,kind,entity_id,state,attempts,due_at,created_at,payload_json,last_error_json';
function taskView(store: Store, row: any, list = false) {
 const isImport = row.kind === 'import';
 const payload = !list || isImport ? JSON.parse(row.payload_json) : null;
 if (isImport && row.state === 'succeeded') {
  for (const key of ['jobIds', 'existing', 'fromText', 'restored']) {
   if (Array.isArray(payload[key])) payload[key] = [...new Set(payload[key].map((id: string) => canonicalJobId(store, id)))];
  }
 }
 const {payload_json, last_error_json, ...task} = row;
 return {...task, label: TASK_SAY[row.kind] || row.kind, result: row.state === 'succeeded' && (!list || isImport) ? payload : null,
  posting: isImport ? row.state === 'succeeded' ? payload.posting ?? null
   : {url: payload.url || null, title: [payload.company, payload.title].filter(Boolean).join(' · ')} : null,
  error: last_error_json ? JSON.parse(last_error_json).message : null};
}
export function taskRoutes(app:FastifyInstance,store:Store){
 const db=store.db;
 // Everything Studio is doing right now, for the dashboard's "Working now": work in the activity list (fit
 // checks, resume writing, drafts you asked for, background tasks), Auto-apply filling a form, what is waiting its
 // turn, the next Auto-apply run, and background work that failed today.
 app.get('/api/v1/activity',async()=>{
  const now=Date.now(),name=(id:string|null)=>{const j=id?store.job(id):null;return j?`${j.company} · ${j.title}`:null;};
  const filling=(db.prepare("SELECT job_id,updated_at FROM auto_apply WHERE state='running'").all() as {job_id:string;updated_at:number}[])
   .map(r=>({what:'Auto-apply is filling the form',step:(db.prepare("SELECT json_extract(details_json,'$.text') t FROM job_events WHERE job_id=? AND kind='auto_step' ORDER BY rowid DESC LIMIT 1").get(r.job_id) as {t:string}|undefined)?.t??null,waitingForModel:false,seconds:Math.round((now-r.updated_at)/1000),jobId:r.job_id,job:name(r.job_id)}));
  const working=activity().map(d=>({what:d.label,step:d.step,waitingForModel:d.queued,seconds:Math.round((now-d.since)/1000),jobId:d.jobId,job:name(d.jobId),taskId:d.taskId}));
  const waiting=(db.prepare("SELECT kind,count(*) n FROM tasks WHERE state='queued' AND due_at<=? GROUP BY kind").all(now) as {kind:string;n:number}[]).map(r=>({what:TASK_SAY[r.kind]||r.kind,n:r.n}));
  const next=db.prepare("SELECT job_id,due_at FROM auto_apply WHERE state='scheduled' ORDER BY due_at LIMIT 1").get() as {job_id:string;due_at:number}|undefined;
  const failed=(db.prepare("SELECT count(*) n FROM tasks WHERE state='failed' AND created_at>=?").get(now-86400000) as {n:number}).n;
  // Of those, the ones you can act on: a link you pasted yourself that couldn't be read (the error says what to do).
  // A board, list or draft that failed is Studio's to retry or pause, so the sidebar calls it nothing for you.
  const yours=(db.prepare("SELECT count(*) n FROM tasks WHERE state='failed' AND created_at>=? AND kind='import' AND entity_id='manual' AND input_key NOT LIKE 'post:%'").get(now-86400000) as {n:number}).n;
  return {working:[...filling,...working],waiting,nextAuto:next?{jobId:next.job_id,job:name(next.job_id),at:next.due_at,say:dueSay(store,next.due_at,now)}:null,failed,yours,clickWaitSeconds:modelStatus().clickWaitSeconds};
 });
 app.get('/api/v1/tasks',async req=>{
  const {scope} = req.query as {scope?: string};
  const where = scope === 'imports'
   ? "kind='import' AND entity_id='manual' AND input_key NOT LIKE 'post:%' AND input_key NOT LIKE 'ledger:%'"
   : "(state!='succeeded' OR (kind IN ('import','collect') AND created_at>=?))";
  const rows = db.prepare(`SELECT ${TASK_FIELDS.replace('payload_json', "CASE WHEN kind='import' THEN payload_json ELSE '{}' END AS payload_json")} FROM tasks WHERE ${where}
   ORDER BY (state IN ('queued','running')) DESC, created_at DESC, rowid DESC LIMIT 100`)
   .all(...(scope === 'imports' ? [] : [Date.now()-86400000])).map(row => taskView(store, row, true));
  const ids = rows.flatMap(r => r.kind === 'import' ? r.result?.jobIds || [] : []);
  const jobs = scope === 'imports' && ids.length ? store.jobs([...new Set<string>(ids)])
   .map(({id, title, company}) => ({id, title, company})) : [];
  return {tasks: rows, jobs};
 });
 // Imports that failed, in one list (phase 5: 443 sat in the task log with nowhere to act on them), grouped by
 // where they came from and why. Retry only once the site's own wait is over (a refusal is respected); Clear sets
 // them aside (cancelled), and either can be undone by the other.
 app.get('/api/v1/imports/failed',async()=>({groups:failedImports(store)}));
 app.post('/api/v1/imports/failed',{schema:{body:{type:'object',additionalProperties:false,required:['key','action'],properties:{key:{type:'string',maxLength:200},action:{enum:['retry','clear']}}}}},async req=>{
  const {key,action}=req.body as {key:string;action:'retry'|'clear'},now=Date.now();
  const ids=failedImportRows(store).filter(r=>groupKey(r)===key&&(action==='clear'||r.due_at<=now&&!workdayRefused(r.url,r.error))).map(r=>r.id);
  const run=action==='retry'?db.prepare("UPDATE tasks SET state='queued',attempts=0,due_at=?,last_error_json=NULL WHERE id=? AND state='failed'"):db.prepare("UPDATE tasks SET state='cancelled' WHERE id=? AND state='failed'");
  // Retries go 5 s apart: 150 at once from one list is what made it answer 429.
  let n=0;db.transaction(()=>{ids.forEach((id,i)=>{n+=(action==='retry'?run.run(now+i*5000,id):run.run(id)).changes;});})();
  announce('task');return {changed:n};
 });
 app.get('/api/v1/tasks/:id',async(req,reply)=>{
  const row = db.prepare(`SELECT ${TASK_FIELDS} FROM tasks WHERE id=?`).get((req.params as {id: string}).id);
  return row ? taskView(store, row) : reply.code(404).send({error:'Task not found.'});
 });
 app.post('/api/v1/tasks/:id/:action',{schema:{body:{type:'object',additionalProperties:false,properties:{}}}},async(req,reply)=>{
  const {id,action}=req.params as {id:string;action:string};
  if(!['retry','cancel'].includes(action))return reply.code(404).send({error:'Unknown task action.'});
  const task=db.prepare(`SELECT state,kind,entity_id,due_at,json_extract(last_error_json,'$.message') error FROM tasks WHERE id=?`).get(id) as
    {state:string;kind:string;entity_id:string;due_at:number;error:string|null}|undefined;
  if(!task)return reply.code(404).send({error:'Task not found.'});
  if(action==='retry'&&['failed','cancelled'].includes(task.state)){
   if(task.kind==='collect'&&store.source(task.entity_id).access_state!=='enabled')
    return reply.code(409).send({error:'Resume this board in Sources before retrying.'});
   if(task.due_at>Date.now()&&/HTTP (403|429|503)\b/.test(task.error||''))
    return reply.code(409).send({error:`The site asked Studio to wait until ${new Date(task.due_at).toLocaleString()}.`});
  }
  // Running document generators can write files before lease checks; never pretend cancellation stops them.
  const result=action==='cancel'?db.prepare("UPDATE tasks SET state='cancelled' WHERE id=? AND state='queued'").run(id):db.prepare("UPDATE tasks SET state='queued',attempts=0,due_at=?,last_error_json=NULL WHERE id=? AND state IN ('failed','cancelled')").run(Date.now(),id);
  if(!result.changes)return reply.code(409).send({error:action==='cancel'?'Only waiting tasks can be cancelled. Running work must finish.':'Only failed or cancelled tasks can be retried.'});
  announce('task');
  return {ok:true};
 });
}

// ---- Failed imports, grouped (phase 5).
type FailedImport={id:string;entity_id:string;input_key:string;url:string|null;error:string|null;due_at:number};
const failedImportRows=(store:Store)=>store.db.prepare(`SELECT id,entity_id,input_key,json_extract(payload_json,'$.url') url,json_extract(last_error_json,'$.message') error,due_at
  FROM tasks WHERE kind='import' AND state='failed' ORDER BY created_at DESC`).all() as FailedImport[];
const FROM:Record<string,string>={manual:'Links you imported',speedyapply:'SpeedyApply new-grad list',simplify:'Simplify new-grad list','apify-jobs':'Apify job ads'};
const fromOf=(r:FailedImport)=>r.input_key.startsWith('post:')?'Links in hiring posts':r.input_key.startsWith('ledger:')?'Your old ledger':FROM[r.entity_id]||r.entity_id;
const whyOf=(e:string|null)=>!e?'No reason recorded':/HTTP 429/.test(e)?'The site asked Studio to slow down (429)':/HTTP 403/.test(e)?'The site refused the request (403)'
  :/HTTP 404|HTTP 410/.test(e)?'The posting is gone (404)':/HTTP 5\d\d/.test(e)?'The site was down (5xx)':/no job text/i.test(e)?'The page shows no job text without sign-in: paste the description in Import'
  :/paste the job description|not supported yet/i.test(e)?'This site can\'t be read: paste the description in Import':/UNIQUE constraint/.test(e)?'Studio error: a duplicate run record (safe to retry)':/timeout|aborted|fetch failed|Failed to fetch/i.test(e)?'The site didn\'t answer in time':e.split('\n')[0].slice(0,90);
const why=(r:FailedImport)=>workdayRefused(r.url,r.error)?'Workday refused these: open a posting and import it with the extension, or paste the description in Import':whyOf(r.error);
const groupKey=(r:FailedImport)=>`${fromOf(r)}|${why(r)}`;
export function failedImports(store:Store,now=Date.now()){
  const groups=new Map<string,{key:string;from:string;why:string;n:number;ready:number;waitUntil:number|null;examples:{id:string;url:string|null}[]}>();
  for(const r of failedImportRows(store)){const key=groupKey(r);
    const g=groups.get(key)??{key,from:fromOf(r),why:why(r),n:0,ready:0,waitUntil:null,examples:[]};groups.set(key,g);
    g.n++;if(!workdayRefused(r.url,r.error)){if(r.due_at<=now)g.ready++;else g.waitUntil=Math.max(g.waitUntil||0,r.due_at);}
    if(g.examples.length<3)g.examples.push({id:r.id,url:r.url||(/^https?:/.test(r.input_key)?r.input_key:null)});}
  return [...groups.values()].sort((a,b)=>b.n-a.n);
}
