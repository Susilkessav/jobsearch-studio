import {monitorEventLoopDelay} from 'node:perf_hooks';
import {backgroundStatus} from './background-status.ts';
import {canonicalJobId, duplicateRoutes, trackDuplicateWrites} from './duplicates.ts';
import {taskRoutes} from './tasks.ts';
import {live, announce, SAY, type Change} from './live.ts';
import {runnerRoutes} from './runner.ts';
import {forms} from './forms.ts';
import {ownImportRoutes} from './own-imports.ts';
import {timeline} from './timeline.ts';
import Fastify from 'fastify';
import staticPlugin from '@fastify/static';
import {accessSync, constants, existsSync, readFileSync, readdirSync} from 'node:fs';
import {delimiter, join, resolve} from 'node:path';
import {hash} from './db.ts';
import {careerOf} from './classify.ts';
import {me, needsVisa, startEmpty} from './person.ts';
import {Store,relevantJob,inWhere} from './store.ts';
import {applicationStates} from './application-state.ts';
import {appliedTwins, inboxSections} from './stage.ts';
import {startedJobs} from './pipeline.ts';
import {firstListings, fitSkipped, toDecide} from './counts.ts';
import {httpUrl,safeFetch} from './fetch.ts';
import {findBoard,WORKDAY_OFF, followBoard} from './boards.ts';
import {studio} from './studio.ts';
import {tracking} from './tracking.ts';
import {extension,extensionToken} from './extension.ts';
import {accounts} from './accounts.ts';
import {cover} from './cover.ts';
import {resumeBatchRoutes} from './resume-batch.ts';
import {flipRoutes} from './flip.ts';
import {sampleRoutes} from './samples.ts';
import {laneRoutes} from './lanes.ts';
import {briefs} from './briefs.ts';
import {mailMode,mailReceipts} from './mail.ts';
import {recipesApi} from './recipes.ts';
import {learn} from './learn.ts';
import {outreach} from './outreach.ts';
import {autoMode,autoRoutes} from './auto.ts';
import {beta,leftOut,NOT_YET} from './beta.ts';
import {requirementRoutes} from './requirements.ts';
import {judgeRoutes} from './judge.ts';
import {insightRoutes} from './insights.ts';
import {researchExportRoutes} from './research-export.ts';
import {handoffRoutes} from './handoff.ts';
import {runInsightRoutes} from './run-insights.ts';
import {flowRoutes} from './flow.ts';
import {modelRoutes} from './models.ts';
import {prepareRoutes} from './prepare.ts';
import {postRoutes} from './posts.ts';
import {fillHelpRoutes} from './fill-help.ts';
import {recipeStudy} from './recipe-study.ts';
import {sendingRoutes} from './sending.ts';
import {finderRoutes} from './finder.ts';
import {sponsorRoutes} from './sponsors.ts';
import {searchRoutes} from './search.ts';
import {startupRoutes} from './startups.ts';
import {startupInsightRoutes} from './startup-insights.ts';
import {prepRoutes} from './startup-prep.ts';
import {sendRuleRoutes} from './send-rule.ts';
import {blueskyRoutes} from './bluesky.ts';
import {yieldRoutes} from './yield.ts';
import {leadRoutes} from './leads.ts';
import {deckRoutes} from './deck.ts';
import {resolveRoutes} from './resolve.ts';
import {navigateRoutes} from './navigate.ts';
import {freshnessRoutes} from './freshness.ts';
import {notifyRoutes} from './notify.ts';
import {apifyRoutes} from './apify.ts';
import {reviewRoutes} from './insights.ts';
import {modelStatus} from './model-queue.ts';
import {tsentaListings} from './tsenta.ts';
import {looksFor, setupRoutes} from './setup.ts';
const string=(maxLength=500)=>({type:'string',maxLength});
const object=(properties:Record<string,unknown>,required:string[]=[])=>({type:'object',additionalProperties:false,properties,required});
// The inbox and its counts use the same rules, so a sidebar number is the length of the list it opens.
type J=ReturnType<Store['jobs']>[number];
const needsReview=(j:J)=>needsVisa()&&['unknown','conditional','conflicting'].includes(j.sponsorship)||j.authenticity!=='employer_verified'||j.geography==='unresolved';
const toVerify=(j:J)=>needsVisa()&&!['explicit_yes','explicit_no'].includes(j.sponsorship);
// Timing in Settings → System: how long the server's one thread is held up, and the slowest recent requests, so
// slowness shows with its cause.
const loop = monitorEventLoopDelay({resolution: 20}); loop.enable();
const slow: {url: string; ms: number; at: number}[] = [];
export async function createApp(store:Store, readTsenta = tsentaListings()){
  const app=Fastify({logger:false,bodyLimit:1024*1024});
  app.addHook('onResponse',async(req,reply)=>{const ms=reply.elapsedTime;if(ms<300||req.url.startsWith('/api/v1/events'))return;
    slow.unshift({url:req.url.split('?')[0],ms:Math.round(ms),at:Date.now()});slow.length=Math.min(slow.length,10);});
  trackDuplicateWrites(app,store);
  app.addHook('onRequest',async(req,reply)=>{
    if(leftOut(req.routeOptions.url))return reply.code(404).send({error:NOT_YET});
    const host=req.headers.host||'';if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))return reply.code(403).send({error:'Local access only.'})
    // The Chrome extension is the only other origin allowed in, and only with the pairing token.
    if(req.headers.origin?.startsWith('chrome-extension://')){
      if(req.headers['x-studio-token']!==extensionToken()||req.url.startsWith('/api/v1/extension/token'))return reply.code(403).send({error:'Extension not paired. Paste the token from the dashboard (Answers view) into the extension.'})
      return
    };
    if(!['GET','HEAD','OPTIONS'].includes(req.method)){
      const origin=req.headers.origin; if(origin&&origin!==`http://${host}`)return reply.code(403).send({error:'Cross-origin writes are not allowed.'});
      if(!req.headers['content-type']?.startsWith('application/json'))return reply.code(415).send({error:'JSON content required.'});
    }
  });
  // Studio previews drafts, approved resumes and letters in its own frames.
  app.addHook('onSend', async (req, reply, payload) => {
    const own = /^\/api\/v1\/(?:jobs\/[^/]+\/(?:draft\.pdf|cover\.pdf|linked\/[0-9a-f]{64}\/resume\.pdf)|artifacts\/[0-9a-f]{64}\/resume\.pdf|setup\/preview\/[a-z]+)(\?|$)/.test(req.url);
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
      .header('X-Frame-Options', own ? 'SAMEORIGIN' : 'DENY')
      .header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
        `img-src 'self' data:; connect-src 'self'; frame-ancestors ${own ? "'self'" : "'none'"}; base-uri 'none'; form-action 'self'`);
    return payload;
  });
  app.setErrorHandler((err,req,reply)=>{reply.code((err as any).validation?400:(err as any).statusCode||400).send({error:(err as Error).message});});
  app.addHook('preValidation', async (req,reply) => {
    if (!req.routeOptions.url?.startsWith('/api/v1/jobs/:id')) return;
    const params=req.params as {id:string}, canonical=canonicalJobId(store,params.id);
    if(canonical===params.id)return;
    // Reads keep old bookmarks useful. A stale form may not silently write or approve under another identity.
    if(!['GET','HEAD'].includes(req.method))return reply.code(409).send({error:'This job was reconciled with another record. Open the retained application before making changes.',canonicalId:canonical});
    params.id=canonical;reply.header('X-Studio-Canonical-Job',canonical);
  });
  function replay(req:any,reply:any,action:()=>unknown){
    const key=req.headers['idempotency-key'];if(typeof key!=='string'||key.length<8||key.length>200)return reply.code(400).send({error:'An Idempotency-Key of 8–200 characters is required.'});
    const requestHash=hash(JSON.stringify(req.body));const route=req.routeOptions.url;
    const result=store.db.transaction(()=>{const previous=store.db.prepare('SELECT * FROM api_request_receipts WHERE principal_key=? AND route_key=? AND idempotency_key=?').get('local',`${route}:${JSON.stringify(req.params)}`,key) as any;
      if(previous)return previous.request_sha256===requestHash?{status:previous.response_status,body:JSON.parse(previous.response_json)}:{status:409,body:{error:'Idempotency key was already used for different input.'}};
      const body=action();const status=202;store.db.prepare('INSERT INTO api_request_receipts VALUES (?,?,?,?,?,?,?,?)').run('local',`${route}:${JSON.stringify(req.params)}`,key,requestHash,status,JSON.stringify(body),Date.now(),Date.now()+7*86400000);return {status,body};})();
    return reply.code(result.status).send(result.body);
  }
  startEmpty(); // your folder before you've filled it in: every screen opens, and #setup fills it
  taskRoutes(app,store);
  setupRoutes(app,store);
  // The commit it runs (set by main.ts).
  app.get('/health',async()=>({ok:true,...(process.env.STUDIO_COMMIT?{commit:process.env.STUDIO_COMMIT}:{})}));
  app.post('/api/v1/extension/heartbeat', {schema:{body:object({version:string(32), jobSitePermission:{type:'boolean'}},['version','jobSitePermission'])}}, async req => {
    if (req.headers['x-studio-token'] !== extensionToken()) throw Object.assign(new Error('Extension not paired.'), {statusCode: 403});
    store.db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('extension_heartbeat',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json")
      .run(JSON.stringify({...req.body as object, at: Date.now()}));
    // The version on disk, so an extension older than its files reloads itself.
    let onDisk: string | null = null; try { onDisk = JSON.parse(readFileSync(resolve('extension/manifest.json'), 'utf8')).version; } catch {}
    return {ok:true, onDisk};
  });
  app.get('/api/v1/system-status', async () => {
    const db = store.db;
    const setting = (key: string) => {
      const row = db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(key) as {value_json:string} | undefined;
      return row ? JSON.parse(row.value_json) : null;
    };
    const count = (sql: string) => (db.prepare(sql).get() as {n:number}).n;
    let extensionVersion = null;
    try { extensionVersion = JSON.parse(readFileSync(resolve('extension/manifest.json'), 'utf8')).version; } catch {}
    let lastBackup = null;
    try { lastBackup = readdirSync(resolve('data/backups'), {withFileTypes:true}).filter(d => d.isDirectory() && d.name.startsWith('studio-')).map(d => d.name).sort().at(-1) || null; } catch {}
    const missingTools = ['tectonic','pdfinfo','pdftotext'].filter(tool => !(process.env.PATH || '').split(delimiter).filter(Boolean).some(dir => {
      try { accessSync(join(dir, tool), constants.X_OK); return true; } catch { return false; }
    }));
    return {
      migration: db.prepare('SELECT name,applied_at FROM schema_migrations ORDER BY name DESC LIMIT 1').get(),
      extension: {onDisk: extensionVersion, loaded: setting('extension_heartbeat')},
      model: modelStatus(), missingTools, lastBackup, background: backgroundStatus,
      timing: {loopP99Ms: Math.round(loop.percentile(99) / 1e6), loopMaxMs: Math.round(loop.max / 1e6), slow: slow.slice(0, 5)},
      looksFor: looksFor(), importsFailed: count("SELECT count(*) n FROM tasks WHERE state='failed' AND kind='import'"),
      sources: db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE access_state='paused') AS paused,
        max(last_success_at) AS lastSuccess FROM sources WHERE connector!='manual'`).get(),
      apply: {mode: autoMode(store), oldestDue: (db.prepare("SELECT min(due_at) AS at FROM auto_apply WHERE state='scheduled'").get() as {at:number|null}).at,
        pending: count("SELECT count(*) n FROM auto_dispatches WHERE state='pending'"),
        unknown: count("SELECT count(*) n FROM auto_dispatches WHERE state='unknown'")},
      gmail: {readMode: mailMode(store), lastScan: Number(setting('mail_last_scan')) || null, error: setting('mail_error') || null,
        sendMode: setting('send_mode') || 'off', unknown: count("SELECT count(*) n FROM sends WHERE state='unknown'")},
      pendingReceiptExports: count('SELECT count(*) n FROM receipt_exports WHERE pending=1'),
      // What just happened, newest first: fills, auto-apply runs, sends, submissions, saved answers, approvals.
      recent: (db.prepare(`SELECT kind, created_at, job_id, details_json FROM job_events WHERE kind IN ('autofill','auto_apply','message_sent','submitted','answers_saved','resume_linked','status') ORDER BY created_at DESC, rowid DESC LIMIT 20`).all() as {kind: string; created_at: number; job_id: string; details_json: string}[]).map(e => {
        const d = JSON.parse(e.details_json || '{}'), j = store.job(e.job_id), s = d.summary || {};
        const to = e.kind === 'message_sent' ? (db.prepare('SELECT c.name FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.id=?').get(d.messageId) as {name: string} | undefined)?.name : null;
        const what = e.kind === 'autofill' ? `Fill: ${s.filled ?? 0} filled, ${s.requiredOpen ?? 0} required open`
          : e.kind === 'auto_apply' ? `Auto-apply: ${String(d.outcome || '').replace(/_/g, ' ')}${d.reason ? ` (${String(d.reason).slice(0, 120)})` : ''}`
          : e.kind === 'message_sent' ? `Sent ${d.box === 'note' ? 'a connection note' : `a ${d.channel || ''} message`}${d.kind ? ` (${d.kind})` : ''}${to ? ` to ${to}` : ''}`
          : e.kind === 'submitted' ? 'Recorded as submitted' : e.kind === 'answers_saved' ? `Saved ${d.saved ?? ''} answers` : e.kind === 'resume_linked' ? 'Resume approved' : `Marked ${d.status || 'changed'}`;
        return {at: e.created_at, jobId: e.job_id, job: j ? `${j.company} · ${j.title}` : null, what};
      }),
    };
  });
  app.get('/api/v1/jobs',async(req,reply)=>{
    const q=req.query as Record<string,string>;const limit=Math.min(100,Math.max(1,Number(q.limit)||100));let jobs=store.jobs();
    if(q.search){const term=q.search.toLowerCase();jobs=jobs.filter(j=>`${j.title} ${j.company} ${j.location} ${j.description}`.toLowerCase().includes(term));}
    for(const field of ['sponsorship','family','arrangement','seniority','userState'] as const)if(q[field])jobs=jobs.filter(j=>j[field]===q[field]);
    // Where the job is: the US, or every country you look in.
    if(q.where)jobs=jobs.filter(j=>inWhere(j,q.where));
    // Which source found it (origin.ts).
    if(q.origin)jobs=jobs.filter(j=>j.origin===q.origin);
    // Posted within a window: the employer's posting date, else when Studio found it, as "Newest posted" sorts.
    const days=({'1d':1,'3d':3,'7d':7,'30d':30} as Record<string,number>)[q.posted];if(days){const since=Date.now()-days*86400000;jobs=jobs.filter(j=>(j.publishedAt??j.firstSeenAt)>=since);}
    const relevant=q.view==='relevant';const sections=inboxSections(store),started=startedJobs(store);
    // Applied, In review and Closed list every job in that section; the Inbox itself (To apply) leaves them out.
    if(['applied','in_review','closed'].includes(q.section))jobs=jobs.filter(j=>sections.get(j.id)?.section===q.section);
    else if(relevant||q.view==='review')jobs=jobs.filter(j=>relevantJob(j)&&!sections.has(j.id)&&!started.has(j.id)); // started: it's in Pipeline
    // The fit check's skips are out of To decide; fit=skipped lists only them, fit=all both.
    let fitSkips=0;if(relevant){const skipped=fitSkipped(store),before=jobs.length;if(q.fit==='skipped')jobs=jobs.filter(j=>skipped.has(j.id));else if(q.fit!=='all'){jobs=jobs.filter(j=>!skipped.has(j.id));fitSkips=before-jobs.length;}}
    if(q.career==='stretch')jobs=jobs.filter(j=>careerOf(j).status==='stretch');
    if(q.view==='review')jobs=jobs.filter(needsReview);
    if(q.tab==='verify')jobs=jobs.filter(toVerify);
    // To decide opens on the newest posting (recent), so you apply early.
    // Sorts: recommended = evidence score (sponsorship, entry level, freshness) plus the fit-check verdict where one ran;
    // recent = employer's posting date (discovery time when unknown); found = discovery time; company = A-Z.
    const fit=new Map((store.db.prepare("SELECT job_id,details_json FROM job_events WHERE kind='triage' ORDER BY created_at").all() as {job_id:string;details_json:string}[]).map(r=>[r.job_id,JSON.parse(r.details_json)]));
    const score=(j:typeof jobs[number])=>{
      const age=j.publishedAt?Math.max(0,(Date.now()-j.publishedAt)/86400000):Infinity;const f=fit.get(j.id);
      const verdict=!f?0:f.verdict==='SKIP'?-200:Number(/\((\d+)\/100\)/.exec(f.priority||'')?.[1]||0)*(f.verdict==='APPLY'?1:0.8);
      return (needsVisa()&&j.sponsorship==='explicit_yes'?100:0)+((me().years??0)>3?(careerOf(j).status==='target'?35:0):j.seniority==='entry_level'?35:j.seniority==='borderline'?10:0)+Math.min(90,Math.max(0,90-Math.floor(age)))+verdict;
    };
    const sort=['recommended','recent','found','company'].includes(q.sort)?q.sort:relevant?'recent':'found';
    const key=new Map(jobs.map(j=>[j.id,sort==='recommended'?score(j):sort==='recent'?j.publishedAt??j.firstSeenAt:j.firstSeenAt]));
    jobs.sort((a,b)=>(sort==='company'?a.company.localeCompare(b.company,undefined,{sensitivity:'base'}):key.get(b.id)!-key.get(a.id)!)||b.firstSeenAt-a.firstSeenAt||b.id.localeCompare(a.id));
    // Cursor is an offset into the sorted list: the list is local and small, and any sort pages the same way.
    if(relevant)jobs=firstListings(jobs); // one per listing, the best-sorted copy kept
    const total=jobs.length;let offset=0;if(q.cursor){try{offset=JSON.parse(Buffer.from(q.cursor,'base64url').toString()).offset;if(!Number.isInteger(offset)||offset<0)throw new Error();}catch{return reply.code(400).send({error:'Invalid page cursor.'});}}
    const shown=jobs.slice(offset,offset+limit),twins=appliedTwins(store,shown.map(j=>j.id),sections);
    const workflows = applicationStates(store, shown.filter(job => started.has(job.id)));
    const page=shown.map(({description,reasons,...summary})=>({...summary,...(twins.has(summary.id)?{appliedTwin:twins.get(summary.id)}:{}),...(fit.has(summary.id)?{fitVerdict:fit.get(summary.id).verdict}:{}),...(sections.has(summary.id)?{stage:sections.get(summary.id)!.label}:{}),...((w)=>w?{workflow:{tab:w.tab,label:w.label,next:w.next}}:{})(workflows.get(summary.id))}));
    return {jobs:page,total,fitSkips,sort,nextCursor:offset+limit<total?Buffer.from(JSON.stringify({offset:offset+limit})).toString('base64url'):null};
  });
  app.get('/api/v1/jobs/:id',async(req,reply)=>{const id=(req.params as any).id,detail=store.detail(id);if(!detail)return reply.code(404).send({error:'Job not found.'});return {...detail,canonicalId:id,appliedTwin:appliedTwins(store,[id]).get(id)||null};});
  app.put('/api/v1/jobs/:id/user-state',{schema:{body:object({state:{type:'string',enum:['unread','seen','saved','dismissed']},revision:{type:'integer',minimum:1}},['state','revision'])}},async(req,reply)=>{const body=req.body as any;return store.userState((req.params as any).id,body.state,body.revision)?{ok:true}:reply.code(409).send({error:'Job changed. Refresh and try again.'});});
  app.post('/api/v1/imports',{schema:{body:object({title:string(300),company:string(300),location:string(500),text:string(500000),url:string(2000)},[])}},async(req,reply)=>{
    const body=req.body as any;if(body.url)httpUrl(body.url);if(!body.url&&!body.text)return reply.code(400).send({error:'Supply a job URL or description.'});
    if(body.text&&(!body.title?.trim()||!body.company?.trim()))return reply.code(400).send({error:'Title and company are required with pasted descriptions.'});
    return replay(req,reply,()=>({taskId:store.enqueue('import','manual',String(req.headers['idempotency-key']),{...body,postingOnly:true})}));
  });
  app.post<{Body: {page?: number}}>('/api/v1/imports/tsenta', {
    schema: {body: object({page: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1}})},
  }, async (req, reply) => {
    const page = req.body.page ?? 1;
    const {postings, matches, hasMore, skipped} = await readTsenta(page);
    const taskIds = store.db.transaction(() => {
      const ids: string[] = [];
      const exists = store.db.prepare('SELECT 1 FROM tasks WHERE work_key=?');
      for (const [key, url] of postings) {
        const input = `tsenta:${hash(key)}`;
        if (exists.get(`import:manual:${input}`)) continue;
        ids.push(store.enqueue('import', 'manual', input, {url, postingOnly: true}));
      }
      return ids;
    })();
    return reply.code(202).send({
      taskIds, matches, skipped, alreadyQueued: postings.size - taskIds.length, nextPage: hasMore ? page + 1 : null,
    });
  });
  app.get('/api/v1/sources',async()=>({sources:store.sources()}));
  app.post('/api/v1/sources',{schema:{body:object({company:string(300),board:string(100),careersUrl:string(2000),ats:{type:'string',enum:['greenhouse','ashby','lever','workable','recruitee','smartrecruiters']}},['company','board','careersUrl'])}},async(req,reply)=>replay(req,reply,()=>{const body=req.body as any;return followBoard(store,body.company.trim(),{board:body.board.trim(),careersUrl:body.careersUrl,ats:body.ats||'greenhouse'},false);}));
  // Board finder: the company's Greenhouse, Ashby or Lever board from its careers page (or a job link), followed and
  // keeping only roles that fit you.
  app.post('/api/v1/sources/find',{schema:{body:object({company:string(300),url:string(2000)},['company','url'])}},async(req,reply)=>{
    const b=req.body as {company:string;url:string};const found=await findBoard(u=>safeFetch(u),b.url.trim());
    if(!found)return reply.code(404).send({error:"No Greenhouse, Ashby or Lever board found on that page or its /careers and /jobs pages. Paste the board link instead."});
    if(found.ats==='workday')return reply.code(409).send({error:WORKDAY_OFF});
    const r=followBoard(store,b.company.trim(),found);return {...found,...r};
  });
  // HN "Who is hiring" now (it also runs by itself once a month): fitting companies become startup leads, boards are followed.
  app.post('/api/v1/sources/hn',{schema:{body:object({})}},async()=>({taskId:store.enqueue('hn','whoishiring',`now:${Date.now()}`)}));
  app.post('/api/v1/sources/:id/refresh',{schema:{body:object({})}},async(req,reply)=>replay(req,reply,()=>{const source=store.source((req.params as any).id);if(source.access_state!=='enabled')throw new Error('Resume this source before refreshing.');const latest=store.db.prepare('SELECT started_at FROM source_runs WHERE source_id=? ORDER BY started_at DESC LIMIT 1').get(source.id) as any;if(latest&&latest.started_at>Date.now()-60000)throw new Error('Please wait one minute between source refreshes.');const taskId=store.enqueueOnce('collect',source.id,String(req.headers['idempotency-key']));store.db.prepare("UPDATE tasks SET due_at=min(due_at,?) WHERE id=? AND state='queued' AND coalesce(last_error_json,'') NOT LIKE '%HTTP 403%' AND coalesce(last_error_json,'') NOT LIKE '%HTTP 429%' AND coalesce(last_error_json,'') NOT LIKE '%HTTP 503%'").run(Date.now(),taskId);return {taskId};}));
  app.patch('/api/v1/sources/:id',{schema:{body:object({state:{type:'string',enum:['enabled','paused']}},['state'])}},async(req,reply)=>{const source=store.source((req.params as any).id);if((req.body as any).state==='enabled'&&source.connector==='workday')return reply.code(409).send({error:WORKDAY_OFF});store.db.prepare('UPDATE sources SET access_state=?,next_due_at=? WHERE id=?').run((req.body as any).state,Date.now(),source.id);return {ok:true};});
  app.get('/api/v1/export',async(_req,reply)=>{reply.header('Content-Disposition','attachment; filename="job-discovery.json"');return {schemaVersion:1,exportedAt:new Date().toISOString(),jobs:store.jobs().map(j=>store.detail(j.id)),sources:store.sources()};});
  app.get('/api/v1/stats',async()=>{const jobs=store.jobs(),sections=inboxSections(store),started=startedJobs(store),relevant=toDecide(store,jobs,sections,started);const n=(s:string)=>[...sections.values()].filter(x=>x.section===s).length;return {total:jobs.length,inbox:relevant.length,applied:n('applied'),appliedLedger:[...sections.values()].filter(x=>x.label==='Applied (old ledger)').length,inReview:n('in_review'),closed:n('closed'),needsReview:relevant.filter(needsReview).length,saved:jobs.filter(j=>j.userState==='saved').length,confirmed:relevant.filter(j=>j.sponsorship==='explicit_yes').length,review:relevant.filter(j=>j.sponsorship!=='explicit_yes').length,lastUpdated:Date.now()};});
  studio(app,store)
  resumeBatchRoutes(app,store)
  tracking(app,store)
  sponsorRoutes(app,store)
  searchRoutes(app,store)
  startupRoutes(app,store)
  startupInsightRoutes(app,store)
  prepRoutes(app,store)
  sendRuleRoutes(app,store)
  blueskyRoutes(app,store)
  freshnessRoutes(app,store)
  notifyRoutes(app,store)
  apifyRoutes(app,store)
  reviewRoutes(app,store)
  flipRoutes(app,store)
  sampleRoutes(app,store)
  laneRoutes(app,store)
  yieldRoutes(app,store)
  leadRoutes(app,store);deckRoutes(app,store);resolveRoutes(app,store);navigateRoutes(app,store);duplicateRoutes(app,store)
  extension(app,store)
  accounts(app,store)
  forms(app,store)
  timeline(app,store);ownImportRoutes(app,store);
  cover(app,store)
  briefs(app,store)
  mailReceipts(app,store)
  recipesApi(app,store)
  learn(app,store);outreach(app,store);autoRoutes(app,store);runnerRoutes(app,store);requirementRoutes(app,store);judgeRoutes(app,store);insightRoutes(app,store);researchExportRoutes(app,store);runInsightRoutes(app,store);flowRoutes(app,store);handoffRoutes(app,store);modelRoutes(app,store);prepareRoutes(app,store);postRoutes(app,store);fillHelpRoutes(app,store);recipeStudy(app);sendingRoutes(app,store);finderRoutes(app,store)
  // The event stream (live.ts): one line per change for as long as a tab or the side panel keeps it open. A change
  // worth a line in the activity list also carries its wording and the job's name.
  const streams=new Set<import('node:http').ServerResponse>();
  app.get('/api/v1/events',(_req,reply)=>{
    reply.hijack();const out=reply.raw;out.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});out.write('retry: 3000\n\n');
    const send=(c:Change)=>{const j:any=c.jobId&&SAY[c.kind]?store.job(c.jobId):null;out.write(`data: ${JSON.stringify({...c,...(j?{say:SAY[c.kind],job:`${j.company} · ${j.title}`}:{})})}\n\n`);};
    const beat=setInterval(()=>out.write(': still here\n\n'),25000);
    live.on('change',send);streams.add(out);
    out.on('close',()=>{live.off('change',send);clearInterval(beat);streams.delete(out);});
  });
  // Open streams would keep the server from closing (a restart, the end of a test).
  app.addHook('preClose',async()=>{for(const out of streams)out.end();});
  // Anything you or the extension changed through the API (a saved answer, a message marked sent, a setting).
  // It names the job when the request was about one (a /jobs/:id route, or a jobId in the body), so a view showing
  // another job doesn't reload for it.
  app.addHook('onResponse',async(req,reply)=>{if(req.method!=='GET'&&req.url.startsWith('/api/v1/')&&!['/api/v1/jobs/:id/resume/check','/api/v1/model-proxy/api/chat'].includes(req.routeOptions.url || '')&&reply.statusCode<400){const p=req.params as any,b=req.body as any;
    const jobId=(req.url.startsWith('/api/v1/jobs/')&&typeof p?.id==='string'?p.id:null)||(typeof b?.jobId==='string'?b.jobId:undefined);announce('api',jobId||undefined);}});
  // Tells the dashboard which parts to leave out (beta.ts); the file it replaces is empty.
  app.get('/beta.js',async(_req,reply)=>reply.type('text/javascript').header('Cache-Control','no-store').send(beta()?'window.STUDIO_BETA=true;':''));
  const dist=resolve('apps/web/dist');if(existsSync(dist))await app.register(staticPlugin,{root:dist});else app.get('/',async(_req,reply)=>reply.type('text/plain').send('Build the dashboard with npm run build, then restart.'));
  return app;
}
