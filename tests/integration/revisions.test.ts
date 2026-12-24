import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {saveAnswers} from '../../apps/server/src/forms.ts';
import {profileBlanks,setProfileBlank} from '../../apps/server/src/profile.ts';
test('stale answer save rolls back the entire batch',async()=>{
 const db=database(':memory:'),store=new Store(db);
 try{
 store.enqueue('import','manual','revision-test',{title:'Engineer',company:'Example',location:'US',text:'Python'});
 await new Worker(store).run(store.claim('test')!);const job=store.jobs()[0].id;
 saveAnswers(store,job,[{id:'a',label:'Custom question',value:'new',baseValue:null}]);
 assert.throws(()=>saveAnswers(store,job,[{id:'b',label:'Other question',value:'value',baseValue:null},{id:'a',label:'Custom question',value:'stale',baseValue:null}]),/changed in another session/);
 assert.equal(db.prepare("SELECT value FROM job_answers WHERE field_id='b'").get(),undefined);
 assert.equal((db.prepare("SELECT value FROM job_answers WHERE field_id='a'").get() as any).value,'new');
 saveAnswers(store,job,[{id:'a',label:'Custom question',value:'next',baseValue:'new'}]);
 }finally{db.close();}
});
test('profile refuses a stale value without touching the file',()=>{
 const field=profileBlanks()[0];
 assert.throws(()=>setProfileBlank(field.path,'replacement','__stale_fixture__'),/changed in another session/);
 assert.equal(profileBlanks()[0].value,field.value);
});

test('answer library rejects a stale correction',async()=>{
 const {default:Fastify}=await import('fastify');const {tracking}=await import('../../apps/server/src/tracking.ts');
 const db=database(':memory:'),app=Fastify();tracking(app,new Store(db));
 try{
 const save=(answer:string,baseAnswer:string|null)=>app.inject({method:'PUT',url:'/api/v1/answers',payload:{question:'Custom preference',answer,baseAnswer}});
 assert.equal((await save('first',null)).statusCode,200);
 assert.equal((await save('second','first')).statusCode,200);
 assert.equal((await save('obsolete','first')).statusCode,409);
 assert.equal((await app.inject({url:'/api/v1/answers'})).json().answers[0].answer_text,'second');
 }finally{await app.close();db.close();}
});
