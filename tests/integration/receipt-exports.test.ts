import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {undoSubmission} from '../../apps/server/src/mail.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {queueReceiptExport,flushReceiptExports} from '../../apps/server/src/receipt-exports.ts';

test('receipt exports recover after write failure and restart, then delete on undo',async()=>{
 const root=mkdtempSync(join(tmpdir(),'receipt-export-')),path=join(root,'db.sqlite');let db=database(path);
 try{
  let store=new Store(db);store.enqueue('import','manual','receipt-test',{title:'Engineer',company:'Example',text:'Python',location:'US'});
  await new Worker(store).run(store.claim('test')!);const job=store.jobs()[0].id;
  queueReceiptExport(store,job,join(root,'packet/receipt.json'),'{"submitted":true}');flushReceiptExports(store,root);
  assert.equal((db.prepare('SELECT pending FROM receipt_exports').get() as any).pending,1);
  assert.ok((db.prepare('SELECT error FROM receipt_exports').get() as any).error);
  db.close();db=database(path);store=new Store(db);mkdirSync(join(root,'packet'));flushReceiptExports(store,root);
  assert.equal(readFileSync(join(root,'packet/receipt.json'),'utf8'),'{"submitted":true}');
  assert.equal((db.prepare('SELECT pending FROM receipt_exports').get() as any).pending,0);
  store.event(job,'submitted',{evidence:'user_report'});
  assert.equal(undoSubmission(store,job).ok,true);flushReceiptExports(store,root);
  assert.equal(db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(job),undefined);
  assert.equal(existsSync(join(root,'packet/receipt.json')),false);
  flushReceiptExports(store,root);
  queueReceiptExport(store,job,'../outside.json','bad');flushReceiptExports(store,root);
  assert.match((db.prepare("SELECT error FROM receipt_exports WHERE path='../outside.json'").get() as any).error,/outside/);
 }finally{db.close();rmSync(root,{recursive:true,force:true});}
});
