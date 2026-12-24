import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {hash} from './db.ts';
import {norm,companyKey} from './names.ts';
import {comparePosting} from './posting-match.ts';
import {announce} from './live.ts';

const fail = (message: string) => { throw Object.assign(new Error(message), {statusCode: 409}); };
const activeWrites=new WeakMap<Store,Map<string,number>>();
export function trackDuplicateWrites(app:FastifyInstance,store:Store){
  const jobs=new Map<string,number>(),requests=new WeakMap<object,string[]>();activeWrites.set(store,jobs);
  app.addHook('preHandler',async req=>{
    if(['GET','HEAD','OPTIONS'].includes(req.method)||req.routeOptions.url==='/api/v1/duplicates/resolve')return;
    const params=req.params as any,body=req.body as any,route=req.routeOptions.url||'';
    const ids=[...new Set([/^\/api\/v1\/(jobs|deck|auto)\//.test(route)?params?.jobId||params?.id:null,
      body?.jobId,...(Array.isArray(body?.jobIds)?body.jobIds:[])].filter((id):id is string=>typeof id==='string'))];
    requests.set(req,ids);for(const id of ids)jobs.set(id,(jobs.get(id)||0)+1);
  });
  const finish=(req:object)=>{for(const id of requests.get(req)||[]){const n=(jobs.get(id)||1)-1;if(n)jobs.set(id,n);else jobs.delete(id);}requests.delete(req);};
  app.addHook('onResponse',async req=>finish(req));
  app.addHook('onError',async req=>finish(req));
}
export function canonicalJobId(store: Store, id: string): string {
  const seen = new Set<string>(); let current = id;
  for (;;) {
    if (seen.has(current)) fail('The job has a circular duplicate link. No action was taken.');
    seen.add(current);
    const row = store.db.prepare('SELECT merged_into_id next FROM jobs WHERE id=?').get(current) as {next: string | null} | undefined;
    if (!row?.next) return current;
    current = row.next;
  }
}

function record(store: Store, id: string) {
  const db = store.db, job = store.job(id); if (!job) fail('This job changed or was already reconciled. Refresh the comparison.');
  const members = db.prepare(`WITH RECURSIVE members(id) AS (SELECT ? UNION
    SELECT j.id FROM jobs j JOIN members m ON j.merged_into_id=m.id) SELECT id FROM members`).all(id) as {id:string}[];
  const ids=JSON.stringify(members.map(m=>m.id));
  const events = db.prepare('SELECT rowid,kind,details_json,created_at FROM job_events WHERE job_id=? ORDER BY rowid').all(id) as any[];
  const artifacts = db.prepare('SELECT * FROM artifacts WHERE job_id=? ORDER BY id').all(id) as any[];
  const answers = db.prepare('SELECT * FROM job_answers WHERE job_id=? ORDER BY field_id').all(id);
  const auto = db.prepare('SELECT * FROM auto_apply WHERE job_id=?').get(id) as any;
  const busy = members.some(m=>(activeWrites.get(store)?.get(m.id)||0)>0) || !!db.prepare(`SELECT 1 FROM auto_apply WHERE job_id IN (SELECT value FROM json_each(?)) AND state='running'
    UNION SELECT 1 FROM auto_dispatches WHERE job_id IN (SELECT value FROM json_each(?)) AND state IN ('pending','unknown')
    UNION SELECT 1 FROM auto_runs WHERE job_id IN (SELECT value FROM json_each(?)) AND ended_at IS NULL
    UNION SELECT 1 FROM posting_claims WHERE job_id IN (SELECT value FROM json_each(?)) AND until>?
    UNION SELECT 1 FROM tasks WHERE entity_id IN (SELECT value FROM json_each(?)) AND state='running' LIMIT 1`).get(ids,ids,ids,ids,Date.now(),ids);
  const historicalWork=!!db.prepare(`SELECT 1 FROM artifacts WHERE job_id<>? AND job_id IN (SELECT value FROM json_each(?)) AND approved_at IS NOT NULL
    UNION SELECT 1 FROM job_answers WHERE job_id<>? AND job_id IN (SELECT value FROM json_each(?)) LIMIT 1`).get(id,ids,id,ids);
  const owned = artifacts.some(a => a.approved_at) || answers.length > 0 ||
    !['unread','seen'].includes(job!.userState) || events.some(e =>
      /^(resume_linked|resume_edited|resume_imported|answers_saved|cover_edited|cover_approved|autofill|submitted|status|message_sent|reply_received|reapply)$/.test(e.kind)) ||
    !!db.prepare('SELECT 1 FROM messages WHERE job_id=? LIMIT 1').get(id) ||
    !!db.prepare('SELECT 1 FROM contacts WHERE job_id=? LIMIT 1').get(id) ||
    !!db.prepare('SELECT 1 FROM auto_packet_reviews WHERE job_id=? LIMIT 1').get(id);
  return {job: job!, events, artifacts, answers, auto, busy, owned, historicalWork,members:members.map(m=>m.id).sort()};
}

export function duplicatePreview(store: Store, left: string, right: string) {
  if (left === right) fail('Choose two separate job records.');
  const a = record(store,left), b = record(store,right);
  const exact = !!a.job.url && !!b.job.url && comparePosting(a.job.url,b.job.url) === 'same';
  const conflict = !!a.job.url && !!b.job.url && comparePosting(a.job.url,b.job.url) === 'different';
  const comparable=exact||companyKey(a.job.company)===companyKey(b.job.company)&&norm(a.job.title)===norm(b.job.title);
  const [first,second]=[left,right].sort();
  const prior=store.db.prepare('SELECT decision,decided_at FROM duplicate_decisions WHERE left_id=? AND right_id=?').get(first,second) as any;
  const keep = a.owned ? left : b.owned ? right : a.job.firstSeenAt <= b.job.firstSeenAt ? left : right;
  const blocked = a.busy || b.busy ? 'An application, Fill, or background task is active, or its submission outcome is unresolved. Try again after it finishes.'
    : a.historicalWork || b.historicalWork ? 'An earlier reconciliation left approvals or answers on a historical record. Review that retained history before reconciling again.'
    : conflict ? 'These addresses identify different postings. Keep these openings separate.'
    : !comparable ? 'These records do not share a posting identity or the same company and title. They cannot be reconciled here.'
    : a.owned && b.owned ? 'Both records contain your work. Keep them separate until their approvals, answers, and histories can be reviewed individually.'
    : prior?.decision==='different' ? 'You marked these as different openings. They will remain separate.'
    : prior?.decision==='later'&&prior.decided_at>Date.now()-7*86400000 ? 'You deferred this comparison for seven days.' : null;
  return {left: a.job, right: b.job, keepId: keep, exact, blocked,
    revision: hash(JSON.stringify([a,b])),
    evidence: exact ? 'Both addresses identify the same posting.' : 'Company and title match; the addresses do not prove this is the same opening.',
    work: [a,b].map(x => ({id:x.job.id, approvedResumes:x.artifacts.filter(a => a.approved_at).length,
      savedAnswers:x.answers.length, historyEvents:x.events.length, hasOwnerWork:x.owned}))};
}

export function duplicateCandidates(store: Store, jobId: string) {
  const mine = store.job(jobId); if (!mine) return [];
  const db = store.db, company = companyKey(mine.company), title = norm(mine.title);
  return store.jobs().filter(j => j.id !== jobId && companyKey(j.company) === company && norm(j.title) === title).flatMap(j => {
    if(mine.url&&j.url&&comparePosting(mine.url,j.url)==='different')return [];
    const [a,b] = [jobId,j.id].sort();
    const prior = db.prepare('SELECT decision,decided_at FROM duplicate_decisions WHERE left_id=? AND right_id=?').get(a,b) as any;
    if (prior?.decision === 'different' || prior?.decision === 'later' && prior.decided_at > Date.now()-7*86400000) return [];
    return [duplicatePreview(store,jobId,j.id)];
  });
}

export function reconcileDuplicate(store: Store, left: string, right: string, revision: string, decision: 'same'|'different'|'later', automatic = false) {
  const result = store.db.transaction(() => {
    const [first,second]=[left,right].sort();
    const prior=store.db.prepare('SELECT decision,keep_id,evidence_json FROM duplicate_decisions WHERE left_id=? AND right_id=?').get(first,second) as any;
    if(decision==='same'&&prior?.decision==='same'&&JSON.parse(prior.evidence_json).revision===revision)
      return {ok:true,canonicalId:canonicalJobId(store,prior.keep_id)};
    const p = duplicatePreview(store,left,right);
    if (p.revision !== revision) fail('The jobs changed while you reviewed them. Refresh the comparison before deciding.');
    if (decision === 'same' && (p.blocked || automatic && !p.exact)) fail(p.blocked || 'Only identical posting identities can be reconciled automatically.');
    const db = store.db, [a,b] = [left,right].sort(), from = p.keepId === left ? right : left;
    db.prepare(`INSERT INTO duplicate_decisions VALUES (?,?,?,?,?,?)
      ON CONFLICT(left_id,right_id) DO UPDATE SET decision=excluded.decision,keep_id=excluded.keep_id,
      evidence_json=excluded.evidence_json,decided_at=excluded.decided_at`).run(a,b,decision,decision === 'same' ? p.keepId : null,
        JSON.stringify({evidence:p.evidence,work:p.work,revision:p.revision,automatic}),Date.now());
    if (decision === 'same') {
      // Keep original rows and files: approvals and submission proof are never copied to a different job.
      db.prepare('UPDATE jobs SET merged_into_id=?,revision=revision+1 WHERE id=?').run(p.keepId,from);
      db.prepare('UPDATE jobs SET merged_into_id=? WHERE merged_into_id=?').run(p.keepId,from);
      db.prepare('UPDATE jobs SET yours_at=coalesce(yours_at,(SELECT yours_at FROM jobs WHERE id=?)) WHERE id=?').run(from,p.keepId); // still one you imported
      db.prepare("UPDATE auto_apply SET state='removed',reason='Duplicate reconciled; use the retained application',updated_at=? WHERE job_id=?").run(Date.now(),from);
      db.prepare("UPDATE tasks SET state='cancelled' WHERE entity_id=? AND state='queued'").run(from);
      store.event(p.keepId,'merged',{from,decision:automatic ? 'exact_posting' : 'owner_same_opening',approvalCopied:false});
    }
    return {ok:true,canonicalId:decision === 'same' ? p.keepId : null};
  })();
  announce('duplicates',left); announce('duplicates',right);
  return result;
}

export function duplicateRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/duplicates', async req => {
    const groups=new Map<string,ReturnType<Store['jobs']>>();
    for(const j of store.jobs()){
      const key=`${companyKey(j.company)}|${norm(j.title)}`;
      groups.set(key,[...(groups.get(key)||[]),j]);
    }
    const counts=new Map((store.db.prepare('SELECT job_id,count(*) n FROM artifacts WHERE approved_at IS NOT NULL GROUP BY job_id').all() as any[]).map(r=>[r.job_id,r.n]));
    const decisions=new Map((store.db.prepare('SELECT * FROM duplicate_decisions').all() as any[]).map(r=>[`${r.left_id}|${r.right_id}`,r]));
    const rows=[...groups.values()].filter(g=>g.length>1).flatMap(g=>{
      const first=g.find(a=>g.some(b=>{
        if(a.id===b.id)return false;
        if(a.url&&b.url&&comparePosting(a.url,b.url)==='different')return false;
        const d=decisions.get([a.id,b.id].sort().join('|'));
        return !d || d.decision==='later'&&d.decided_at<=Date.now()-7*86400000;
      }));
      return first ? [{jobId:first.id,company:first.company,title:first.title,records:g.length,
        approvedResumes:g.reduce((sum,j)=>sum+(counts.get(j.id)||0),0)}] : [];
    }).sort((a,b)=>b.approvedResumes-a.approvedResumes||a.company.localeCompare(b.company)||a.jobId.localeCompare(b.jobId));
    const q=req.query as any,offset=Math.max(0,Math.floor(Number(q.offset)||0)),limit=50;
    return {total:rows.length,groups:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
  });
  app.get('/api/v1/jobs/:id/duplicates', async req => ({candidates:duplicateCandidates(store,(req.params as any).id),
    reconciled: store.db.prepare(`SELECT id FROM jobs WHERE merged_into_id=?`).all((req.params as any).id)}));
  app.get('/api/v1/duplicates/history/:id', async req => {
    const id = (req.params as any).id;
    return {canonicalId:canonicalJobId(store,id), events:store.db.prepare('SELECT kind,created_at FROM job_events WHERE job_id=? ORDER BY created_at').all(id)};
  });
  app.post('/api/v1/duplicates/resolve', {schema:{body:{type:'object',additionalProperties:false,
    required:['left','right','revision','decision'],properties:{left:{type:'string',maxLength:64},right:{type:'string',maxLength:64},
      revision:{type:'string',pattern:'^[0-9a-f]{64}$'},decision:{enum:['same','different','later']}}}}}, async req => {
    const b = req.body as any; return reconcileDuplicate(store,b.left,b.right,b.revision,b.decision);
  });
}
