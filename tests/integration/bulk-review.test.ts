// Bulk review: a new bullet wording is shown once with the drafts using it, and the batch won't approve a draft until
// you approve that wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import Fastify from 'fastify';
import {Store} from '../../apps/server/src/store.ts';
import {database} from '../../apps/server/src/db.ts';
import {studio, ROOT} from '../../apps/server/src/studio.ts';
import {resumeBatchRoutes} from '../../apps/server/src/resume-batch.ts';

test('new wording is listed once, blocks the batch, and approving it once frees every draft using it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bulk-review-')), db = database(join(dir, 'fixture.sqlite')), store = new Store(db);
  const app = Fastify();
  studio(app, store, {gates: async file => {
    writeFileSync(join(file, '..', 'main.pdf'), 'checked');
    return {ok: true, lint: true, keywordGap: true, ats: true, fails: [], warnings: [], pages: 1, pageFill: 90};
  }}, dir);
  const advance = resumeBatchRoutes(app, store);
  const tex = '\\begin{itemize}\n  \\item Built a fixture pipeline. % f: zz-bulk-fixture\n\\end{itemize}\n';
  try {
    for (const [id, company] of [['a', 'Alpha'], ['b', 'Beta']]) {
      const path = join(dir, id); mkdirSync(path);
      writeFileSync(join(path, 'main.tex'), tex); writeFileSync(join(path, 'main.pdf'), 'draft');
      db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES (?,'opening',1,1)").run(id);
      db.prepare('INSERT INTO job_versions(id,job_id,version_number,input_hash,title,normalized_json,created_at) VALUES (?,?,1,?,?,?,1)')
        .run(id, id, id, 'Data Engineer', JSON.stringify({title: 'Data Engineer', company, description: 'Python, SQL.', location: 'Boston, MA'}));
      db.prepare("INSERT INTO job_user_state(job_id,state,updated_at) VALUES (?,'seen',1)").run(id);
      store.event(id, 'triage', {verdict: 'APPLY', priority: 'Fit (80/100)'});
      store.event(id, 'resume_drafted', {ok: true, dir: relative(ROOT, path)});
    }
    const bulk = async () => (await app.inject('/api/v1/resumes/bulk')).json();
    let b = await bulk();
    assert.equal(b.wordings.length, 1);
    assert.deepEqual(b.wordings[0].jobs.sort(), ['a', 'b']);
    assert.equal(b.wordings[0].now, 'Built a fixture pipeline.');
    const items = b.items.map(({jobId, texSha256, reviewVersion}: any) => ({jobId, texSha256, reviewVersion}));
    // Before the wording is approved, the batch admits nothing.
    const first = (await app.inject({method: 'POST', url: '/api/v1/resumes/batch', payload: {id: 'before', items}})).json();
    assert.deepEqual(first.items.map((x: any) => x.state), ['changed', 'changed']);
    const w = b.wordings[0];
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/resumes/wordings', payload: {fact: w.fact, text: w.now}})).statusCode, 200);
    b = await bulk();
    assert.equal(b.wordings.length, 0);
    assert.ok(b.items.every((x: any) => !x.newWordings.length && x.eligible));
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/resumes/batch', payload: {id: 'after', items}})).statusCode, 202);
    await advance(); await advance();
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE kind='resume_linked'").pluck().get(), 2);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
