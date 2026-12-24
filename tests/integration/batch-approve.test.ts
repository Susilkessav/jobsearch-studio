// "Use the best" in Review resumes: only drafts that pass every check with fit 50+, best first, at most 3 per company.
import test from 'node:test';
import assert from 'node:assert/strict';
import {batchPick} from '../../apps/web/src/batch.ts';

test('batch approval takes passing, fitting drafts, best first, at most 3 per company', () => {
  const d = (company: string, fit: number, ok = true) => ({company, fit, ok, title: `${company} ${fit}`});
  const items = [d('Zoox', 64), d('Zoox', 60), d('zoox ', 55), d('Zoox', 70), d('Kira', 69), d('Yara', 49), d('Adyen', 80, false), d('Zoox', 52)];
  assert.deepEqual(batchPick(items).map(x => x.title), ['Zoox 70', 'Kira 69', 'Zoox 64', 'Zoox 60']);
  assert.deepEqual(batchPick([]), []);
});

test('bulk approval freezes the selection, recovers a committed item after restart, and retries only failures', async () => {
  const {mkdirSync, mkdtempSync, writeFileSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join, relative, dirname} = await import('node:path');
  const {default: Fastify} = await import('fastify');
  const {Store} = await import('../../apps/server/src/store.ts');
  const {database} = await import('../../apps/server/src/db.ts');
  const {studio, ROOT} = await import('../../apps/server/src/studio.ts');
  const {resumeBatchRoutes} = await import('../../apps/server/src/resume-batch.ts');
  const dir = mkdtempSync(join(tmpdir(), 'resume-batch-')), db = database(join(dir, 'fixture.sqlite')), store = new Store(db);
  let fails = true;
  const start = () => {
    const app = Fastify();
    studio(app, store, {gates: async file => {
      const jd = String(await import('node:fs').then(fs => fs.readFileSync(join(dirname(file), 'posting.txt'))));
      const ok = !fails || !jd.includes('Retry Co');
      if (ok) writeFileSync(join(dirname(file), 'main.pdf'), 'compiled checked pdf ' + jd);
      return {ok, lint: ok, keywordGap: true, ats: true, fails: ok ? [] : ['Fixture link failed'], warnings: [], pages: 1, pageFill: 90};
    }}, dir);
    const advance = resumeBatchRoutes(app, store);
    return {app, advance};
  };
  let server = start();
  try {
    for (const [id, company] of [['done', 'Done Co'], ['changed', 'Changed Co'], ['retry', 'Retry Co']]) {
      const title = 'Data Engineer', path = join(dir, id); mkdirSync(path);
      writeFileSync(join(path, 'main.tex'), id); writeFileSync(join(path, 'main.pdf'), 'old draft');
      db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES (?,'opening',1,1)").run(id);
      db.prepare('INSERT INTO job_versions(id,job_id,version_number,input_hash,title,normalized_json,created_at) VALUES (?,?,1,?,?,?,1)')
        .run(id, id, id, title, JSON.stringify({title, company, description: 'Python, SQL, data pipelines.', location: 'Boston, MA'}));
      db.prepare("INSERT INTO job_user_state(job_id,state,updated_at) VALUES (?,'seen',1)").run(id);
      store.event(id, 'triage', {verdict: 'APPLY', priority: 'Fit (80/100)'});
      store.event(id, 'resume_drafted', {ok: true, dir: relative(ROOT, path)});
    }
    const rows = (await server.app.inject('/api/v1/resumes/queue?brief=1')).json().items;
    const items = ['done', 'changed', 'retry'].map(id => rows.find((x: any) => x.jobId === id))
      .map(({jobId, texSha256, reviewVersion}: any) => ({jobId, texSha256, reviewVersion}));
    const payload = {id: 'fixture-batch', items};
    const post = await server.app.inject({method: 'POST', url: '/api/v1/resumes/batch', payload});
    assert.equal(post.statusCode, 202, post.body);
    writeFileSync(join(dir, 'changed', 'main.tex'), 'new tex');
    await server.advance();
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE kind='resume_linked' AND job_id='done'").pluck().get(), 1, JSON.stringify((await server.app.inject('/api/v1/resumes/batch')).json()));
    // Simulate a service exit after the receipt was saved and before the item status update reached disk.
    db.prepare("UPDATE resume_approval_items SET state='pending' WHERE job_id='done'").run();
    await server.app.close();
    server = start();
    await server.advance(); await server.advance(); await server.advance();
    const states = async () => (await server.app.inject('/api/v1/resumes/batch')).json().items.map((x: any) => [x.job_id,x.state]);
    assert.deepEqual(await states(), [['done','approved'],['changed','changed'],['retry','failed']]);
    fails = false;
    assert.equal((await server.app.inject({method:'POST', url:'/api/v1/resumes/batch/fixture-batch/retry'})).statusCode, 200);
    await server.advance();
    assert.deepEqual(await states(), [['done','approved'],['changed','changed'],['retry','approved']]);
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE kind='resume_linked'").pluck().get(), 2);
    assert.equal(db.prepare("SELECT count(*) FROM auto_apply").pluck().get(), 0);
    assert.equal((await server.app.inject({method:'POST', url:'/api/v1/resumes/batch', payload})).statusCode, 200);
  } finally { await server.app.close(); db.close(); rmSync(dir,{recursive:true,force:true}); }
});
