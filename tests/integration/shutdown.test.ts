import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

test('worker shutdown drains both task and Gmail work before database closure', async()=>{
  const db=database(':memory:'), worker=new Worker(new Store(db));
  try{
    worker.busy=true;worker.mailBusy=true;let stopped=false;
    const stop=worker.stop().then(()=>{stopped=true;});
    await new Promise(r=>setTimeout(r,40));assert.equal(stopped,false);
    worker.busy=false;
    await new Promise(r=>setTimeout(r,40));assert.equal(stopped,false);
    worker.mailBusy=false;await stop;assert.equal(stopped,true);
  }finally{db.close();}
});

test('shutdown waits for employer resolution, and a stopped worker starts no new work', async () => {
  const db = database(':memory:'), store = new Store(db), worker = new Worker(store);
  try {
    worker.resolveBusy = true;
    let stopped = false;
    const stop = worker.stop().then(() => { stopped = true; });
    await new Promise(r => setTimeout(r, 40));
    assert.equal(stopped, false, 'resolution can still read and write the database');
    const collection = Promise.resolve();
    worker.pending.add(collection);
    worker.resolveBusy = false;
    await new Promise(r => setTimeout(r, 40));
    assert.equal(stopped, false, 'collection can still write its results');
    worker.pending.delete(collection);
    await stop;
    let scheduled = 0;
    store.schedule = () => { scheduled++; };
    await worker.tick();
    assert.equal(scheduled, 0, 'a queued tick after stop cannot restart the worker');
  } finally { db.close(); }
});
