import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import Database from 'better-sqlite3';
import {pathToFileURL} from 'node:url';

test('backup includes editable profile and supplemental uploads, but excludes pairing secrets; restores jobs through the API', async () => {
  const dir=mkdtempSync(join(tmpdir(),'studio-backup-'));
  try {
    cpSync(resolve('db/migrations'),join(dir,'db/migrations'),{recursive:true});
    const files=['data/kb/profile.json','data/kb/entries/job.json','resume/kb/COVER_RULES.md','data/documents/transcript.pdf'];
    for(const file of [...files,'data/extension-token']){mkdirSync(dirname(join(dir,file)),{recursive:true});writeFileSync(join(dir,file),'fixture');}
    const original=database(join(dir,'data/discovery.sqlite')), store=new Store(original);
    store.enqueue('import','manual','restore-drill',{title:'Restore Engineer',company:'Example',location:'US',text:'Python pipelines'});
    await new Worker(store).run(store.claim('restore')!);const jobId=store.jobs()[0].id;
    // The saved employer links are reviewed after a backup, so a restore must bring that history back.
    store.event(jobId,'employer_link',{url:'https://job-boards.greenhouse.io/example/jobs/1'});original.close();
    const dest=execFileSync(process.execPath,['--import',resolve('node_modules/tsx/dist/loader.mjs'),resolve('ops/backup.ts')],{cwd:dir,encoding:'utf8',env:{...process.env,DISCOVERY_DB:join(dir,'data/discovery.sqlite')}}).trim();
    const manifest=JSON.parse(readFileSync(join(dest,'manifest.json'),'utf8'));
    for(const file of files){assert.equal(readFileSync(join(dest,file),'utf8'),'fixture');assert.equal(manifest[file],createHash('sha256').update('fixture').digest('hex'));}
    assert.equal(existsSync(join(dest,'data/extension-token')),false);
    for(const [file,digest] of Object.entries(manifest))assert.equal(createHash('sha256').update(readFileSync(join(dest,file))).digest('hex'),digest);
    const restored=join(dir,'restored');mkdirSync(restored);
    for(const folder of ['data','resume'])cpSync(join(dest,folder),join(restored,folder),{recursive:true});
    const restoredDb=database(join(restored,'data/discovery.sqlite')), app=await createApp(new Store(restoredDb));
    try{
      assert.equal((restoredDb.pragma('integrity_check') as any[])[0].integrity_check,'ok');
      const response=await app.inject({url:`/api/v1/jobs/${jobId}`,headers:{host:'127.0.0.1:4328'}});
      assert.equal(response.statusCode,200);assert.equal(response.json().job.title,'Restore Engineer');
      assert.equal((await app.inject({url:'/api/v1/employer-links',headers:{host:'127.0.0.1:4328'}})).json().links[0].jobId,jobId);
      assert.equal(readFileSync(join(restored,'data/documents/transcript.pdf'),'utf8'),'fixture');
    }finally{await app.close();restoredDb.close();}

  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('npm run restore: checks every file, restores into an empty folder and reads it; a changed file or a live target stops it', async () => {
  const dir=mkdtempSync(join(tmpdir(),'studio-restore-'));
  const run=(args:string[])=>{try{return {ok:true,out:execFileSync(process.execPath,['--import',resolve('node_modules/tsx/dist/loader.mjs'),resolve('ops/restore.ts'),...args],{encoding:'utf8',stdio:'pipe'})};}catch(e:any){return {ok:false,out:String(e.stderr)};}};
  try {
    cpSync(resolve('db/migrations'),join(dir,'db/migrations'),{recursive:true});
    rmSync(join(dir,'db/migrations/023-startup-signals.sql'));
    const dbModule=pathToFileURL(resolve('apps/server/src/db.ts')).href;
    execFileSync(process.execPath,['--import',resolve('node_modules/tsx/dist/loader.mjs'),'--input-type=module','-e',
      `import {database} from ${JSON.stringify(dbModule)}; database('live.sqlite').close();`],{cwd:dir});
    const original=new Database(join(dir,'live.sqlite')), store=new Store(original);
    store.enqueue('import','manual','restore-cli',{title:'Restore Engineer',company:'Example',location:'US',text:'Python pipelines'});
    await new Worker(store).run(store.claim('restore')!);
    original.prepare("INSERT INTO app_settings (key,value_json) VALUES ('auto_mode','\"on\"'),('send_mode','\"on\"'),('mail_receipts_mode','\"on\"')").run();
    original.prepare("INSERT INTO followups (id,job_id,kind,note,due_at,created_at) VALUES ('legacy',?,'application','Legacy follow-up',1,1)").run(store.jobs()[0].id);
    original.close();
    cpSync(resolve('db/migrations/023-startup-signals.sql'),join(dir,'db/migrations/023-startup-signals.sql'));
    const dest=execFileSync(process.execPath,['--import',resolve('node_modules/tsx/dist/loader.mjs'),resolve('ops/backup.ts')],{cwd:dir,encoding:'utf8',env:{...process.env,DISCOVERY_DB:join(dir,'live.sqlite')}}).trim();
    for(const path of [join(dir,'live.sqlite'),join(dest,'data/discovery.sqlite')]){
      const db=new Database(path,{readonly:true});
      try { assert.equal(db.prepare("SELECT count(*) n FROM schema_migrations WHERE name='023-startup-signals.sql'").pluck().get(),0); } finally { db.close(); }
    }
    const good=run([dest,join(dir,'drill')]);
    assert.equal(good.ok,true,good.out);assert.equal(JSON.parse(good.out).jobs,1);assert.equal(JSON.parse(good.out).integrity,'ok');
    const restored=new Database(join(dir,'drill/data/discovery.sqlite'),{readonly:true});
    try {
      assert.equal(restored.prepare("SELECT note FROM followups WHERE id='legacy'").pluck().get(),'Legacy follow-up');
      assert.deepEqual(restored.prepare("SELECT value_json FROM app_settings WHERE key IN ('auto_mode','mail_receipts_mode','send_mode') ORDER BY key").pluck().all().map(v=>JSON.parse(String(v))),['off','shadow','off']);
      assert.deepEqual(restored.pragma('foreign_key_check'),[]);
    } finally { restored.close(); }
    assert.match(run([dest,join(dir,'drill')]).out,/not empty/,'never restores over existing files');
    assert.match(run([dest,resolve('data/restore-here')]).out,/part of this installation/);
    writeFileSync(join(dest,'data/discovery.sqlite'),'tampered');
    const tampered=run([dest,join(dir,'drill2')]);
    assert.equal(tampered.ok,false);assert.match(tampered.out,/missing or changed since the backup: data\/discovery\.sqlite/);
    assert.equal(existsSync(join(dir,'drill2')),false,'nothing copied when a file fails its check');
  }finally{rmSync(dir,{recursive:true,force:true});}
});
