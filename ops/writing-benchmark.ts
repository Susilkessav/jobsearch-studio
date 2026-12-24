import {createHash, randomInt} from 'node:crypto';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(import.meta.url);
const ollama = 'http://127.0.0.1:11434';
const model = process.env.RESUME_MODEL || 'qwen3:14b';
const company = 'Example Integration';
const titles = ['Data Engineer', 'Integration Engineer', 'Healthtech Data Engineer', 'Data Engineer', 'Data Engineer',
  'Data Engineer', 'Data Analyst', 'Data Analyst', 'Applied AI Engineer', 'ML Researcher', 'Backend Engineer',
  'Workflow Engineer', 'Data Engineer', 'Data Engineer', 'Data Engineer'];
// Role cases (R01…) carry a real stored posting: its title, company and text, read from the database by job id.
type Case = {id:string; description:string; check:string; role?:string; title?:string; company?:string};
const polishFlag = process.argv.includes('--polish'), judgeFlag = process.argv.includes('--judge');
const json = (path:string, value:unknown) => writeFileSync(path, JSON.stringify(value, null, 2), {mode:0o600});
const moduleAt = (name:string) => import(pathToFileURL(resolve('apps/server/src', name + '.ts')).href);

async function draft(item:Case, output:string) {
  const start=Date.now(), number=Number(item.id);
  const job={company:item.company||company,title:item.title||titles[number-1],description:item.description,location:'US'};
  mkdirSync(output,{mode:0o700});
  if(number===13){
    const {draftLetter}=await moduleAt('cover');
    const result=await draftLetter(job,ollama,model);
    json(join(output,'draft.json'),{text:result.text,checks:result.checks,offeredClaimIds:result.facts});
  }else if(number===14){
    const {database}=await moduleAt('db'), {Store}=await moduleAt('store'), {resolve:resolveAnswers,suggest}=await moduleAt('answers');
    const db=database(':memory:');
    try{
      const fields=[{id:'project',label:'Describe a project in at most 240 characters.',type:'textarea',required:true,maxLength:240}];
      const rows=await suggest(resolveAnswers(new Store(db),fields,job),fields,job,ollama,model);
      json(join(output,'draft.json'),{answer:rows[0],characters:rows[0].value?.length ?? 0});
    }finally{db.close();}
  }else{
    const input=join(output,'example_integration_jd.txt');
    writeFileSync(input,`${job.title}\n${job.company}\n${job.location}\n\n${job.description}\n`);
    const generated=spawnSync(process.execPath,[resolve('resume/generate.js'),input,output,...(polishFlag?[]:['--no-polish'])],
      {env:{...process.env,NO_NET:'1',OLLAMA_URL:ollama},timeout:polishFlag?900_000:90_000,encoding:'utf8'});
    if(!existsSync(join(output,'checks.json'))) throw new Error(generated.error?.message || generated.stderr || 'Résumé generation produced no checks.');
    if(existsSync(join(output,'main.pdf'))){
      const text=await run('pdftotext',['-layout',join(output,'main.pdf'),'-']);
      writeFileSync(join(output,'draft.txt'),text.stdout,{mode:0o600});
    }
  }
  json(join(output,'run.json'),{elapsedMs:Date.now()-start});
}

// Both drafts of a role case scored with today's checks: the checks' verdict, the role written for, the recruiter's
// 30-second check and, with --judge, the hiring manager's read.
async function score(item:Case, folder:string) {
  const {glance}=await moduleAt('requirements'), {judge}=await moduleAt('judge'), {ollamaJson}=await moduleAt('answers'), {resumeBullets}=await moduleAt('profile');
  const out:Record<string,unknown>={};
  for(const v of ['A','B']){
    const dir=join(folder,v), texPath=join(dir,'main.tex');
    if(!existsSync(texPath)){out[v]={error:'no draft'};continue;}
    const c=JSON.parse(readFileSync(join(dir,'checks.json'),'utf8')), tex=readFileSync(texPath,'utf8');
    const g=glance(tex,{title:item.title||'',description:item.description});
    const j:any=judgeFlag?await judge(resumeBullets(tex).map((b:any)=>b.text),item.role,(p:string)=>ollamaJson(ollama,model,p,'resume')):null;
    out[v]={ok:c.ok,fails:(c.fails||[]).length,roleType:c.roleType,lead:c.lead,skim:g.score,missed:g.checks.filter((x:any)=>!x.ok).map((x:any)=>x.name),
      ...(j?{judge:j.available?j.average:null,weakest:j.available?j.weakest.map((w:any)=>`${w.total}: ${w.bullet.slice(0,80)}`):j.why}:{})};
  }
  json(join(folder,'scores.json'),out);
  return out;
}

const worker=process.argv.indexOf('--worker');
if(worker!==-1){
  const [input,output]=process.argv.slice(worker+1);
  try{await draft(JSON.parse(readFileSync(input,'utf8')),output);}
  catch(error){mkdirSync(output,{recursive:true,mode:0o700});json(join(output,'error.json'),{error:(error as Error).message});process.exitCode=1;}
}else{
  const doc=readFileSync('docs/WRITING-QUALITY-BENCHMARK.md','utf8');
  const roleRows=[...doc.matchAll(/^\| (R\d\d) \| (\w+) \| ([0-9a-f]{8}) \| ([^|]+)\| ([^|]+)\|$/gm)];
  const asked=process.argv.find(value=>value.startsWith('--cases='))?.slice(8);
  const selected=asked==='roles' ? roleRows.map(r=>r[1]) : asked?.split(',') || titles.map((_,i)=>String(i+1).padStart(2,'0'));
  const cases:Case[]=[...doc.matchAll(/^\| (\d\d) [^|]+\| ([^|]+)\| ([^|]+)\|$/gm)]
    .map(([,id,description,check])=>({id,description:description.trim(),check:check.trim()}));
  // A role case's posting, read-only from your database by the first 8 characters of its job id.
  const Database=(await import('better-sqlite3')).default;
  const posting=(prefix:string)=>{
    const db=new Database('data/discovery.sqlite',{readonly:true});
    try{
      const row=db.prepare(`SELECT v.normalized_json j FROM job_versions v JOIN jobs ON jobs.id=v.job_id WHERE v.job_id LIKE ? AND jobs.merged_into_id IS NULL
        ORDER BY v.version_number DESC LIMIT 1`).get(`${prefix}%`) as {j:string}|undefined;
      if(!row) throw new Error(`No stored posting for job ${prefix}.`);
      return JSON.parse(row.j) as {title:string;company:string;description:string};
    }finally{db.close();}
  };
  const items=selected.map(id=>{
    const r=roleRows.find(x=>x[1]===id);
    if(r){const p=posting(r[3]);return {id,role:r[2],title:p.title,company:p.company,description:p.description,check:r[5].trim()};}
    const found=cases.find(item=>item.id===id);
    if(!found || Number(id)>titles.length) throw new Error(`Choose draft-generation cases 01–15 or role cases R01–R${String(roleRows.length).padStart(2,'0')}. Case ${id} is outside that range.`);
    return found;
  });
  const baselineArg=process.argv.find(value=>value.startsWith('--baseline='))?.slice(11);
  const project=process.cwd(), sha=execFileSync('git',['rev-parse',baselineArg||'HEAD'],{encoding:'utf8'}).trim();
  const baseline=mkdtempSync(join(tmpdir(),'studio-benchmark-'));
  const output=resolve(process.env.STUDIO_BENCHMARK_DIR || 'data/writing-benchmark',new Date().toISOString().replace(/[:.]/g,'-'));
  mkdirSync(output,{recursive:true,mode:0o700});
  const kb=resolve('resume/kb'), hash=createHash('sha256');
  for(const file of readdirSync(kb,{recursive:true,withFileTypes:true}).filter(file=>file.isFile())
    .map(file=>join(file.parentPath,file.name)).sort()) hash.update(file.slice(kb.length)).update(readFileSync(file));
  try{
    const archive=execFileSync('git',['archive',sha,'apps/server','packages/contracts','db/migrations','resume'],{maxBuffer:30*1024*1024});
    const extract=spawnSync('tar',['-x','-C',baseline],{input:archive});
    if(extract.status!==0) throw new Error('Could not extract the baseline revision.');
    // Against HEAD both versions read today's knowledge base; against an older --baseline, that commit's own (its code
    // may need files today's knowledge base no longer has, such as role_keywords.json before that).
    if(!baselineArg){rmSync(join(baseline,'resume/kb'),{recursive:true,force:true});cpSync(kb,join(baseline,'resume/kb'),{recursive:true});}
    symlinkSync(join(project,'node_modules'),join(baseline,'node_modules'),'dir');
    const variants:Record<string,string>={};
    const failures:string[]=[];
    for(const item of items){
      const folder=join(output,item.id);
      mkdirSync(folder,{mode:0o700});
      const input=join(folder,'case.json');
      json(input,item);
      const versions=randomInt(2) ? [baseline,project] : [project,baseline];
      variants[item.id]=versions[0]===baseline?'A is baseline':'B is baseline';
      for(const [index,source] of versions.entries()){
        const target=join(folder,index===0?'A':'B');
        try{
          await run(process.execPath,['--import',join(project,'node_modules/tsx/dist/loader.mjs'),script,'--worker',input,target],
            {cwd:source,timeout:400_000,env:{...process.env,OLLAMA_URL:ollama,RESUME_MODEL:model}});
        }catch{failures.push(`${item.id}/${index===0?'A':'B'}`);}
      }
      if(item.role){const s:any=await score(item,folder);const line=(v:string)=>s[v].error?s[v].error:`${s[v].ok?'pass':'FAIL'} ${s[v].roleType} skim ${s[v].skim}${s[v].judge!==undefined?` judge ${s[v].judge}`:''}`;
        console.log(`Recorded case ${item.id} (${item.role}): A ${line('A')} | B ${line('B')}.`);}
      else console.log(`Recorded case ${item.id}.`);
    }
    const workingDiff=execFileSync('git',['diff','--binary','HEAD','--','apps/server','resume'],{maxBuffer:30*1024*1024});
    json(join(output,'review-key.json'),{baseline:sha,workingDiffSha256:createHash('sha256').update(workingDiff).digest('hex'),
      knowledgeBaseSha256:hash.digest('hex'),baselineKnowledgeBase:baselineArg?'its own':'today\'s',ollama,model,resumeMode:polishFlag?'balanced (model polish)':'no model polish',variants,failures});
    console.log(output);
    if(failures.length){console.error(`Failed drafts: ${failures.join(', ')}`);process.exitCode=1;}
  }finally{rmSync(baseline,{recursive:true,force:true});}
}
