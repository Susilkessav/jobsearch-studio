import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {learn} from '../../apps/server/src/learn.ts';

test('undo learned answers refuses to overwrite a later correction', async () => {
  const db=database(':memory:'), app=Fastify();let time=1000;
  learn(app,new Store(db),()=>++time);
  try {
    await app.inject({method:'PUT',url:'/api/v1/learn-edits',payload:{days:1}});
    const save=async(value:string)=>{const r=await app.inject({method:'POST',url:'/api/v1/learn-edits',payload:{edits:[{kind:'answer',label:'Portfolio',value}]}});assert.equal(r.statusCode,200,r.body);};
    const undo=async(id:string)=>app.inject({method:'POST',url:`/api/v1/learn-edits/${id}/undo`,payload:{}});
    const edits=()=>db.prepare('SELECT id FROM learned_edits ORDER BY created_at').all() as {id:string}[];
    const value=()=> (db.prepare('SELECT answer_text FROM profile_answers').get() as any)?.answer_text;
    await save('first');await save('second');await save('third');
    const [a,b,c]=edits();
    assert.equal((await undo(b.id)).statusCode,409);
    assert.equal(value(),'third');
    assert.equal((await undo(a.id)).statusCode,409);
    assert.equal((await undo(c.id)).statusCode,200);assert.equal(value(),'second');
    assert.equal((await undo(b.id)).statusCode,200);assert.equal(value(),'first');
    assert.equal((await undo(a.id)).statusCode,200);assert.equal(value(),undefined);
    assert.equal((await undo(a.id)).statusCode,404);
  }finally{await app.close();db.close();}
});
