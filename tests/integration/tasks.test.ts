import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {taskRoutes} from '../../apps/server/src/tasks.ts';
test('task recovery cancels waiting work and retries failed work without touching active workers',async()=>{
 const db=database(':memory:'),store=new Store(db),app=Fastify();taskRoutes(app,store);
 try{
 const id=store.enqueue('import','manual','test',{text:'private input'});
 const act=(action:string)=>app.inject({method:'POST',url:`/api/v1/tasks/${id}/${action}`,payload:{}});
 assert.equal((await act('cancel')).statusCode,200);assert.equal(store.claim('test'),undefined);
 assert.equal((await act('retry')).statusCode,200);const task=store.claim('test')!;
 assert.equal((await act('cancel')).statusCode,409);assert.equal((await act('retry')).statusCode,409);
 store.fail(task,'Network unavailable');assert.equal((await act('retry')).statusCode,200);
 const rows=(await app.inject({url:'/api/v1/tasks'})).json().tasks;
 assert.equal(rows[0].error,null);assert.equal(rows[0].state,'queued');assert.equal(rows[0].payload_json,undefined);
 }finally{await app.close();db.close();}
});

test('an import rate-limited or hit by a server error is retried later; a page with no job fails at once',()=>{
 const db=database(':memory:'),store=new Store(db);
 try{
  const state=(id:string)=>db.prepare('SELECT state,due_at FROM tasks WHERE id=?').get(id) as any;
  const a=store.enqueue('import','manual','a',{url:'https://x.myworkdayjobs.com/j/1'});const t=store.claim('w')!;const before=Date.now();
  store.fail(t,'Source returned HTTP 429.');assert.equal(state(a).state,'queued');assert.ok(state(a).due_at>=before+29000,'not before 30 s');
  db.prepare('UPDATE tasks SET due_at=0 WHERE id=?').run(a);const t2=store.claim('w')!;store.fail(t2,'Source returned HTTP 503.');assert.equal(state(a).state,'queued');
  const b=store.enqueue('import','manual','b',{url:'https://example.com/careers'});db.prepare('UPDATE tasks SET due_at=(CASE id WHEN ? THEN 0 ELSE 9e15 END)').run(b);
  const tb=store.claim('w')!;assert.equal(tb.id,b);store.fail(tb,'This page has no job text a server can read.');assert.equal(state(b).state,'failed');
  db.prepare("UPDATE tasks SET attempts=5,due_at=0 WHERE id=?").run(a);const t5=store.claim('w')!;store.fail(t5,'Source returned HTTP 429.');assert.equal(state(a).state,'failed','gives up after 5 tries');
 }finally{db.close();}
});
