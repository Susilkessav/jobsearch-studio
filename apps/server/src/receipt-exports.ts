import {writeFileSync,renameSync,rmSync} from 'node:fs';
import {resolve,sep} from 'node:path';
import type {Store} from './store.ts';

// SQLite is authoritative; a failed file write remains pending for recovery.
export function queueReceiptExport(store:Store,jobId:string,path:string,content:string|null){
  store.db.prepare(`INSERT INTO receipt_exports(path,job_id,content) VALUES (?,?,?)
    ON CONFLICT(path) DO UPDATE SET job_id=excluded.job_id,content=excluded.content,pending=1,error=NULL`).run(path,jobId,content);
}
export function flushReceiptExports(store:Store,root=process.cwd()){
  for(const row of store.db.prepare('SELECT * FROM receipt_exports WHERE pending=1').all() as {path:string;content:string|null}[]){
    const file=resolve(root,row.path), temp=file+'.pending';
    try{
      if(!file.startsWith(resolve(root)+sep))throw new Error('Receipt export is outside the workspace.');
      if(row.content===null)rmSync(file,{force:true});
      else{writeFileSync(temp,row.content,{mode:0o600});renameSync(temp,file);}
      store.db.prepare('UPDATE receipt_exports SET pending=0,error=NULL WHERE path=?').run(row.path);
    }catch(e){store.db.prepare('UPDATE receipt_exports SET error=? WHERE path=?').run((e as Error).message,row.path);}
  }
}
