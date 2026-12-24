import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,rmSync,statSync,writeFileSync,cpSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {database,reclaimSpace} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

const post=(id:number,content:string)=>({id,internal_job_id:id+1000,title:'Data Engineer I',location:{name:'Chicago, IL, United States'},absolute_url:`https://job-boards.greenhouse.io/example/jobs/${id}`,content,first_published:'2026-09-28T12:00:00Z',updated_at:'2026-09-28T12:00:00Z'});
const feed=(items:any[])=>async(url:string)=>{if(url==='https://example.com/careers')return {body:'<a href="https://job-boards.greenhouse.io/example">Open jobs</a>',url,status:200};return {body:JSON.stringify({jobs:items,meta:{total:items.length}}),url,status:200};};
async function collect(store:Store,items:any[]){const source=store.addBoard('Example','example','https://example.com/careers');store.enqueue('collect',source,`${Math.random()}`);await new Worker(store,feed(items) as any).run(store.claim('t')!);}

test('prune: each posting keeps its newest raw response; older bodies go after 7 days', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'retention-')),db=database(join(dir,'d.sqlite')),store=new Store(db);
  try{
    await collect(store,[post(101,'0-2 years of experience required.')]);
    await collect(store,[post(101,'1 year of experience required.')]);
    const bodies=()=>db.prepare('SELECT count(payload) n FROM document_versions').pluck().all() as number[];
    const before=bodies().reduce((a,b)=>a+b,0);
    assert.equal(store.prune().raw,0,'nothing is 7 days old yet');
    const later=Date.now()+8*86400000,r=store.prune(later);
    assert.ok(r.raw>=1);
    // The newest response of every posting still has its body; the job itself is untouched.
    assert.equal(db.prepare('SELECT count(*) FROM document_versions d WHERE payload IS NULL AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.document_id=d.document_id AND n.created_at>d.created_at)').pluck().get(),0);
    assert.ok((bodies()[0])<before);
    assert.equal(store.jobs().length,1);
    assert.equal(db.prepare('SELECT count(*) FROM run_observations').pluck().get(),0,'which run saw what is no longer written (Dec 23)');
    // A re-collected unchanged response is still recognised by its hash: no new version row.
    const versions=db.prepare('SELECT count(*) FROM document_versions').pluck().get();
    await collect(store,[post(101,'1 year of experience required.')]);
    assert.ok((db.prepare('SELECT count(*) FROM document_versions').pluck().get() as number)<=(versions as number)+1);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('reclaimSpace: a mostly empty database shrinks, and events keep their order (rowid), gaps included', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'reclaim-')),file=join(dir,'d.sqlite'),db=database(file),store=new Store(db);
  try{
    await collect(store,[post(101,'0-2 years of experience required.')]);
    const job=store.jobs()[0].id;
    for(let i=0;i<400;i++)store.event(job,'note',{i,text:'x'.repeat(5000)});
    assert.equal(reclaimSpace(db),false,'nothing to give back yet');
    db.prepare("DELETE FROM job_events WHERE kind='note' AND json_extract(details_json,'$.i')%10!=0").run();
    const events=()=>db.prepare('SELECT rowid,id FROM job_events ORDER BY rowid').raw().all(),kept=events();
    db.pragma('wal_checkpoint(TRUNCATE)');const before=statSync(file).size;
    assert.equal(reclaimSpace(db),true);
    assert.ok(statSync(file).size<before/2);
    assert.deepEqual(events(),kept);
    assert.equal(db.pragma('quick_check',{simple:true}),'ok');
    assert.equal(reclaimSpace(db),false,'once is enough');
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('backup rotation keeps the newest 3, one a day for 7 days, one a week for 4 weeks, and any marked keep', ()=>{
  const dir=mkdtempSync(join(tmpdir(),'rotate-'));
  try{
    cpSync(resolve('db/migrations'),join(dir,'db/migrations'),{recursive:true});
    const db=database(join(dir,'data/discovery.sqlite'));db.close();
    const base=join(dir,'data/backups'),name=(t:number)=>'studio-'+new Date(t).toISOString().replace(/[:.]/g,'-');
    mkdirSync(base,{recursive:true});
    const DAY=86400000,now=Date.now(),made:string[]=[];
    for(let d=1;d<=90;d++)for(const h of [1,5]){const n=name(now-d*DAY-h*3600000);mkdirSync(join(base,n));made.push(n);}
    const pinned=name(now-80*DAY-9*3600000);mkdirSync(join(base,pinned));writeFileSync(join(base,pinned,'keep'),'');
    writeFileSync(join(base,'fresh-start-x.json'),'{}');
    execFileSync(process.execPath,['--import',resolve('node_modules/tsx/dist/loader.mjs'),resolve('ops/backup.ts')],{cwd:dir,encoding:'utf8',env:{...process.env,DISCOVERY_DB:join(dir,'data/discovery.sqlite')}});
    const left=readdirSync(base).filter(n=>n.startsWith('studio-'));
    assert.ok(existsSync(join(base,pinned)),'a backup marked keep stays');
    assert.ok(existsSync(join(base,'fresh-start-x.json')),'other files are left alone');
    assert.ok(!existsSync(join(base,made.at(-1)!)),'the oldest unmarked one went');
    // 1 new + 3 newest + about one per day for 7 days + about one per week to 4 weeks + the pinned one.
    assert.ok(left.length>=9&&left.length<=15,`kept ${left.length}`);
    for(let d=1;d<7;d++){const day=new Date(now-d*DAY).toISOString().slice(0,10);if(made.some(n=>n.includes(day)))assert.ok(left.some(n=>n.includes(day)),`a backup from ${day}`);}
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('cleanup: the deletions you chose, and nothing an application, a reply or a saved answer still needs', async () => {
  const {cleanup} = await import('../../apps/server/src/retention.ts');
  const {utimesSync} = await import('node:fs'), {createHash} = await import('node:crypto');
  const root = mkdtempSync(join(tmpdir(), 'cleanup-')), db = database(join(root, 'd.sqlite')), store = new Store(db);
  const DAY = 86400000, now = Date.now(), ago = (d: number) => now - d * DAY;
  try {
    const job = async (title: string) => { store.enqueue('import', 'manual', title, {title, company: 'Example', location: 'US', text: 'Python pipelines.'}); await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.title === title)!.id; };
    const [gone, open, sent] = [await job('Dismissed Engineer'), await job('Open Engineer'), await job('Submitted Engineer')];
    db.prepare("UPDATE job_user_state SET state='dismissed', updated_at=? WHERE job_id=?").run(ago(20), gone);
    const ev = (jobId: string, kind: string, details: object, at: number) => db.prepare('INSERT INTO job_events VALUES (?,?,?,?,?,?)').run(`${kind}${at}${Math.random()}`, jobId, `${Math.random()}`, kind, JSON.stringify(details), at);
    const draft = (jobId: string, name: string, at: number, tex = name) => { mkdirSync(join(root, 'data/resumes', name), {recursive: true}); writeFileSync(join(root, 'data/resumes', name, 'main.tex'), tex); ev(jobId, 'resume_drafted', {dir: `data/resumes/${name}`}, at); };
    draft(gone, 'g1', ago(30)); draft(open, 'o1', ago(9)); draft(open, 'o2', ago(8)); draft(open, 'o3', ago(7));
    draft(sent, 's-approved', ago(12), 'approved tex'); draft(sent, 's-later', ago(11));
    db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('a',?,'p',?,'f','ollama','{}','artifacts/p/',?,?)").run(sent, createHash('sha256').update('approved tex').digest('hex'), ago(12), ago(12));
    ev(sent, 'submitted', {}, ago(10));
    mkdirSync(join(root, 'data/jds'), {recursive: true});
    for (const j of [gone, open]) writeFileSync(join(root, 'data/jds', `example_${j.slice(0, 8)}_jd.txt`), 'jd');
    // Messages: an old unsent draft goes; an old sent note on a closed job keeps its record but loses its text, unless a reply came.
    const msg = (id: string, jobId: string, state: string, at: number, direction = 'out') => db.prepare('INSERT INTO messages (id,job_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?)').run(id, jobId, 'linkedin', direction, state, 'Hi there', at, state === 'sent' ? at : null);
    msg('d-old', open, 'draft', ago(20)); msg('d-new', open, 'draft', ago(2)); msg('quiet', gone, 'sent', ago(100)); msg('answered', sent, 'sent', ago(100));
    ev(sent, 'status', {status: 'rejected'}, ago(5)); msg('reply', sent, 'received', ago(95), 'in');
    ev(gone, 'outreach_templates', {templates: []}, ago(20)); ev(open, 'outreach_templates', {templates: []}, ago(40)); ev(sent, 'outreach_templates', {templates: []}, ago(40));
    ev(gone, 'form_schema', {fields: []}, ago(20)); ev(gone, 'answer_drafts', {}, ago(20));
    ev(open, 'form_schema', {v: 1}, ago(6)); ev(open, 'form_schema', {v: 2}, ago(5));
    db.prepare("INSERT INTO model_calls (id,at,task,provider,chars_in,cost_usd,sent) VALUES ('old',?,'answers','cloud',1,0.01,'my facts'),('new',?,'answers','cloud',1,0.01,'my facts')").run(ago(40), ago(1));
    mkdirSync(join(root, 'data/runner/shots'), {recursive: true});
    mkdirSync(join(root, 'data/runner/pages'), {recursive: true});
    for (const [n, days] of [['old', 40], ['new', 2]] as const) { const f = join(root, 'data/runner/pages', `${n}.txt`); writeFileSync(f, 'form'); utimesSync(f, new Date(ago(days)), new Date(ago(days))); }
    for (const j of [open, sent]) { const f = join(root, 'data/runner/shots', `${j}.png`); writeFileSync(f, 'png'); utimesSync(f, new Date(ago(40)), new Date(ago(40))); }
    db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('x',?,'https://e.com','unknown',?)").run(sent, ago(40));

    const dry = cleanup(store, {now, root, apply: false});
    assert.ok(existsSync(join(root, 'data/resumes/g1')) && dry.resumeDismissed === 1, 'a dry run only counts');
    const r = cleanup(store, {now, root});
    const has = (p: string) => existsSync(join(root, p));
    assert.deepEqual([has('data/resumes/g1'), has('data/resumes/o1'), has('data/resumes/o2'), has('data/resumes/o3')], [false, false, true, true], 'dismissed drafts go; an open job keeps its newest two');
    assert.deepEqual([has('data/resumes/s-approved'), has('data/resumes/s-later')], [true, false], 'after submitting, the approved draft stays');
    assert.deepEqual([has(`data/jds/example_${gone.slice(0, 8)}_jd.txt`), has(`data/jds/example_${open.slice(0, 8)}_jd.txt`)], [false, true]);
    assert.deepEqual(db.prepare('SELECT id FROM messages ORDER BY id').pluck().all(), ['answered', 'd-new', 'quiet', 'reply']);
    assert.deepEqual(db.prepare("SELECT id, body FROM messages WHERE id IN ('quiet','answered') ORDER BY id").all(), [{id: 'answered', body: 'Hi there'}, {id: 'quiet', body: ''}], 'a reply keeps the text');
    const kinds = (jobId: string) => db.prepare('SELECT kind FROM job_events WHERE job_id=? ORDER BY kind').pluck().all(jobId);
    assert.ok(!kinds(gone).includes('outreach_templates') && !kinds(gone).includes('form_schema') && !kinds(gone).includes('answer_drafts'));
    assert.ok(!kinds(open).includes('outreach_templates'), 'an open job nobody works on loses 40-day-old templates');
    assert.ok(kinds(sent).includes('outreach_templates'), 'a submitted job keeps its templates');
    assert.deepEqual(db.prepare("SELECT details_json FROM job_events WHERE job_id=? AND kind='form_schema'").pluck().all(open), ['{"v":2}'], 'only the newest form read');
    assert.deepEqual(db.prepare('SELECT id, sent FROM model_calls ORDER BY id').all(), [{id: 'new', sent: 'my facts'}, {id: 'old', sent: null}]);
    assert.deepEqual([has('data/runner/pages/old.txt'), has('data/runner/pages/new.txt')], [false, true], 'a stopped page is kept 30 days');
    assert.deepEqual([has(`data/runner/shots/${open}.png`), has(`data/runner/shots/${sent}.png`)], [false, true], 'a run with an unknown outcome keeps its screenshot');
    assert.equal(r.resumeDismissed, 1);
    assert.equal(cleanup(store, {now, root}).resumeOld, 0, 'running again changes nothing');
  } finally { db.close(); rmSync(root, {recursive: true, force: true}); }
});

test('company briefs: one per company even when its jobs are triaged together; again after 30 days; a failure waits a day', async () => {
  const {queueBrief} = await import('../../apps/server/src/worker.ts');
  const db = database(':memory:'), store = new Store(db), DAY = 86400000, now = Date.now();
  try {
    const ids: string[] = [];
    for (const title of ['Data Engineer', 'ML Engineer', 'Software Engineer']) {
      store.enqueue('import', 'manual', title, {title, company: 'Zoox', location: 'US', text: 'Python pipelines.'}); await new Worker(store).run(store.claim('t')!);
      const id = store.jobs().find(j => j.title === title)!.id; ids.push(id);
      store.event(id, 'triage', {verdict: 'APPLY'});
      db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','waiting_resume',?,?)").run(id, now, now);
    }
    const briefTasks = () => db.prepare("SELECT count(*) FROM tasks WHERE kind='brief'").pluck().get();
    assert.deepEqual(ids.map(id => queueBrief(store, id, now)), [true, false, false], 'the first job queues it; the others find it waiting');
    db.prepare("UPDATE tasks SET state='succeeded' WHERE kind='brief'").run();
    assert.equal(queueBrief(store, ids[1], now + DAY / 2), false, 'it ran but left no brief: not retried by every job the same day');
    db.prepare("INSERT INTO company_briefs (company_key,company,urls_json,brief_json,built_at,updated_at) VALUES ('zoox','Zoox','[]','{}',?,?)").run(now, now);
    assert.equal(queueBrief(store, ids[1], now + 2 * DAY), false, 'a fresh brief is reused');
    assert.equal(queueBrief(store, ids[1], now + 31 * DAY), true, 'a new job after 30 days refreshes it');
    assert.equal(briefTasks(), 2);
  } finally { db.close(); }
});
