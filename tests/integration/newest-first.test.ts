// The newest posting comes first where you approve resumes and on Today, ahead of a better fit, a job
// Auto-apply waits on, or a draft quicker to approve. A posting with no date counts from when Studio found it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import Fastify from 'fastify';
import {Store} from '../../apps/server/src/store.ts';
import {database} from '../../apps/server/src/db.ts';
import {studio, ROOT} from '../../apps/server/src/studio.ts';
import {cover} from '../../apps/server/src/cover.ts';
import {flipRoutes} from '../../apps/server/src/flip.ts';
import {tracking} from '../../apps/server/src/tracking.ts';

test('resume approval and Today start with the newest posting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'newest-first-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), app = Fastify();
  studio(app, store, {gates: async () => ({}) as any}, dir); cover(app, store, {} as any, dir); flipRoutes(app, store); tracking(app, store);
  const now = Date.now(), H = 3600000;
  const add = (id: string, found: number, posted: number | null, fit: number, ok: boolean) => {
    const path = join(dir, id); mkdirSync(path);
    writeFileSync(join(path, 'main.tex'), '\\item Built a thing. % f: zz\n'); writeFileSync(join(path, 'main.pdf'), 'draft');
    db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES (?,'opening',?,1)").run(id, now - found * H);
    db.prepare('INSERT INTO job_versions(id,job_id,version_number,input_hash,title,normalized_json,created_at) VALUES (?,?,1,?,?,?,1)').run(id, id, id, 'Data Engineer',
      JSON.stringify({title: 'Data Engineer', company: id, description: 'Python, SQL.', location: 'Boston, MA', publishedAt: posted === null ? null : now - posted * H}));
    db.prepare("INSERT INTO job_user_state(job_id,state,updated_at) VALUES (?,'seen',1)").run(id);
    store.event(id, 'triage', {verdict: 'APPLY', priority: `Fit (${fit}/100)`});
    store.event(id, 'resume_drafted', {ok, fails: ok ? [] : ['A check fails'], dir: relative(ROOT, path)});
  };
  try {
    add('old-best', 1, 900, 95, true); // found an hour ago, posted long before
    add('undated', 5, null, 60, true);
    add('newest', 2, 3, 55, false); // the lowest fit, and a check fails
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES ('old-best','APPLY','waiting_resume',1,1)").run();
    const get = async (url: string) => (await app.inject(url)).json(), want = ['newest', 'undated', 'old-best'];
    assert.deepEqual((await get('/api/v1/resumes/queue?brief=1')).items.map((x: any) => x.jobId), want, 'Review resumes');
    assert.deepEqual((await get('/api/v1/flip')).cards.map((x: any) => x.jobId), want, 'the approval cards');
    const few = await get('/api/v1/flip?limit=1');
    assert.deepEqual([few.cards.map((x: any) => x.jobId), few.more], [['newest'], true], 'a short list keeps the newest');
    const today = await get('/api/v1/today');
    assert.deepEqual(today.toReview.map((x: any) => x.job_id), want, 'Today, resumes');
    assert.deepEqual(today.plan.apply.map((x: any) => x.jobId), want, "Today's plan");
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
