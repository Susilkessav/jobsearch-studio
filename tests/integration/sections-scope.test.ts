// Whole-Studio plan phase 6: each section keeps to its own job. Applications from the old ledger are in
// Pipeline (Submitted), so the Inbox's Applied tabs can be links there; People shows one name per company ("abbvie"
// and "AbbVie" were two).
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

test('old-ledger applications are in Pipeline; People shows one name per company', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9';
  const db = database(':memory:'), store = new Store(db);
  for (const [title, company] of [['Data Engineer I', 'AbbVie'], ['ML Engineer I', 'Acme']]) {
    store.enqueue('import', 'manual', company, {title, company, location: 'Boston, MA, US', text: `${title}\nPython and SQL.\n0-2 years.`});
    await new Worker(store).run(store.claim('t')!);
  }
  const [abbvie, acme] = ['AbbVie', 'Acme'].map(c => store.jobs().find(j => j.company === c)!.id), app = await createApp(store);
  try {
    store.event(acme, 'legacy_ledger', {line: 'Acme, ML Engineer I'});
    const rows = (await app.inject('/api/v1/applications')).json().applications;
    const ledger = rows.find((r: any) => r.id === acme);
    assert.deepEqual([ledger?.tab, ledger?.label], ['submitted', 'Applied (old ledger)']);
    assert.equal((await app.inject('/api/v1/counts')).json().stages.submitted, 1, "the Inbox's Submitted link shows Pipeline's count");

    // Two people at AbbVie: one added with the bare key, one through the job. One company, one name.
    db.prepare("INSERT INTO contacts (id,name,role,relationship,source,created_at,company_key) VALUES ('c1','Pat Lee','Recruiter','recruiter','manual',1,'abbvie')").run();
    db.prepare("INSERT INTO contacts (id,name,role,relationship,source,created_at,company_key,job_id) VALUES ('c2','Sam Kim','Engineer','public','manual',2,'abbvie',?)").run(abbvie);
    const people = (await app.inject('/api/v1/people')).json().people;
    assert.deepEqual([...new Set(people.map((p: any) => p.company))], ['AbbVie']);

    // Another posting of the same role (another city) is the same role in Pipeline, shown together (phase 7).
    store.enqueue('import', 'manual', 'AbbVie2', {title: 'Data Engineer I', company: 'AbbVie Inc.', location: 'Chicago, IL, US', text: 'Data Engineer I\nPython and SQL.\n0-2 years.'});
    await new Worker(store).run(store.claim('t')!);
    const other = store.jobs().find(j => j.location?.startsWith('Chicago'))!.id;
    for (const id of [abbvie, other]) store.event(id, 'prepare_queued', {});
    const roles = (await app.inject('/api/v1/applications')).json().applications.filter((r: any) => [abbvie, other].includes(r.id)).map((r: any) => r.role);
    assert.equal(roles.length, 2); assert.equal(roles[0], roles[1]);
  } finally { await app.close(); }
});
