// One "resume to approve" rule: Review resumes, Today and Pipeline count the same drafts. A failing draft
// still waits for you; a dismissed, rejected, skipped or approved job doesn't; a draft whose file is gone doesn't.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {ROOT, resumesToApprove, studio} from '../../apps/server/src/studio.ts';
import {tracking} from '../../apps/server/src/tracking.ts';

test('Review resumes, Today and Pipeline agree on which resumes wait for your approval', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'resume-counts-')), db = database(':memory:'), store = new Store(db);
  const add = async (company: string) => { store.enqueue('import', 'manual', company, {title: 'Engineer', company, location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  const draft = (jobId: string, ok: boolean, file = true) => { const d = join(dir, jobId); mkdirSync(d);
    if (file) { writeFileSync(join(d, 'main.tex'), 'tex'); writeFileSync(join(d, 'main.pdf'), '%PDF fixture'); }
    store.event(jobId, 'triage', {verdict: 'APPLY'}); store.event(jobId, 'resume_drafted', {dir: relative(ROOT, d), ok}); };
  const app = Fastify(); studio(app, store, {gates: async () => ({}) as any}, dir); tracking(app, store);
  try {
    const [passing, failing, dismissed, rejected, skipped, approved, gone] = [await add('Pass'), await add('Fail'), await add('Dis'), await add('Rej'), await add('Skip'), await add('App'), await add('Gone')];
    draft(passing, true); draft(failing, false); draft(dismissed, true); draft(rejected, true); draft(skipped, true); draft(approved, true); draft(gone, true, false);
    db.prepare("UPDATE job_user_state SET state='dismissed' WHERE job_id=?").run(dismissed);
    store.event(rejected, 'status', {status: 'rejected'});
    store.event(skipped, 'triage', {verdict: 'SKIP'});
    db.prepare("INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('a1',?,'t','p','f','manual','{}','artifacts/p/',1,1)").run(approved);

    db.prepare("INSERT INTO auto_apply(job_id,state,verdict,reason,created_at,updated_at) VALUES (?,'left_for_you','APPLY','2 required questions open',1,1)").run(passing);
    const want = [passing, failing].sort();
    assert.deepEqual([...resumesToApprove(store)].sort(), want);
    const queue = (await app.inject({url: '/api/v1/resumes/queue'})).json().items.map((x: any) => x.jobId).sort();
    const today = (await app.inject({url: '/api/v1/today'})).json();
    const pipeline = (await app.inject({url: '/api/v1/applications'})).json().applications.filter((r: any) => r.toApprove).map((r: any) => r.id).sort();
    assert.deepEqual(queue, want, 'Review resumes');
    assert.ok(!today.auto.some((r: any) => r.job_id === passing), 'an old Fill stop does not hide the current resume');
    const review = today.toReview.find((r: any) => r.job_id === passing);
    const work = (await app.inject(`/api/v1/jobs/${passing}/tracking`)).json().workflow;
    assert.deepEqual(review.next, work.next);
    assert.equal(work.next.section, 'resume');
    assert.deepEqual(today.toReview.map((r: any) => r.job_id).sort(), want, 'Today');
    assert.deepEqual(pipeline, want, 'Pipeline');
    assert.ok(!today.needsResume.some((r: any) => want.includes(r.job_id)), 'a draft to approve is not also "Prepare the resume"');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('missing draft files are reported honestly and never offered for approval or returned as a PDF', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'missing-resume-')), db = database(':memory:'), store = new Store(db);
  const add = async (company: string, pdf: boolean) => {
    store.enqueue('import', 'manual', company, {title: 'Engineer', company, location: 'US', text: 'Python'});
    await new Worker(store).run(store.claim('test')!);
    const id = store.jobs().find(j => j.company === company)!.id, path = join(dir, id);
    mkdirSync(path); writeFileSync(join(path, 'main.tex'), 'tex');
    if (pdf) writeFileSync(join(path, 'main.pdf'), '%PDF fixture');
    store.event(id, 'resume_drafted', {dir: relative(ROOT, path), ok: true, texSha256: 'old'});
    return id;
  };
  let gates = 0;
  const app = Fastify(); studio(app, store, {gates: async () => { gates++; return {ok: true}; }} as any, dir);
  try {
    const removed = await add('Removed', true), noPdf = await add('No PDF', false), available = await add('Available', true);
    rmSync(join(dir, removed), {recursive: true});
    store.userState(removed, 'dismissed', store.job(removed)!.userRevision);
    const state = (await app.inject(`/api/v1/jobs/${removed}/resume`)).json();
    assert.equal(state.drafted.ok, true, 'the historical result is kept');
    assert.equal(state.draftMissing, true, 'history does not imply the files still exist');
    assert.equal(state.dismissed, true);
    assert.equal((await app.inject(`/api/v1/jobs/${removed}/draft-status`)).json().ok, false);
    for (const id of [removed, noPdf]) {
      const pdf = await app.inject(`/api/v1/jobs/${id}/draft.pdf`);
      assert.equal(pdf.statusCode, 404);
      assert.match(pdf.headers['content-type']!, /application\/json/);
      assert.match(pdf.body, /Draft PDF is no longer available/);
      assert.ok(!pdf.body.includes(ROOT), 'no filesystem path leaks into the preview error');
    }
    assert.deepEqual([...resumesToApprove(store)], [available], 'TeX alone cannot be reviewed beside its PDF');
    const link = await app.inject({method: 'POST', url: `/api/v1/jobs/${removed}/resume/link`, payload: {texSha256: 'a'.repeat(64)}});
    assert.equal(link.statusCode, 404); assert.equal(gates, 0);
    const regenerate = () => app.inject({method: 'POST', url: `/api/v1/jobs/${removed}/draft/regenerate`, payload: {}});
    assert.equal((await regenerate()).statusCode, 409, 'a skipped job stays skipped');
    assert.equal(db.prepare("SELECT count(*) n FROM tasks WHERE kind='tailor'").pluck().get(), 0);
    store.userState(removed, 'seen', store.job(removed)!.userRevision);
    assert.equal((await regenerate()).statusCode, 200, 'the owner can restore and explicitly request a new draft');
    assert.equal(db.prepare("SELECT count(*) n FROM tasks WHERE kind='tailor'").pluck().get(), 1);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('held jobs leave the daily lists while their drafts, approvals and history stay accessible', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'held-fit-')), db = database(':memory:'), store = new Store(db);
  const app = Fastify(); studio(app, store, {gates: async () => ({}) as any}, dir); tracking(app, store);
  const add = async (title: string, text: string) => {
    store.enqueue('import', 'manual', title, {title, company: 'Example', location: 'Boston, MA', text});
    await new Worker(store).run(store.claim('t')!);
    const jobId = store.jobs().find(j => j.title === title)!.id;
    const folder = join(dir, jobId);
    mkdirSync(folder); writeFileSync(join(folder, 'main.tex'), 'tex'); writeFileSync(join(folder, 'main.pdf'), '%PDF fixture');
    store.event(jobId, 'triage', {verdict: 'APPLY'});
    store.event(jobId, 'resume_drafted', {dir: relative(ROOT, folder), ok: true});
    return jobId;
  };
  try {
    const intern = await add('Data Platform Intern', 'Work on pipelines.');
    const stretch = await add('Data Engineer', '3 years of data engineering experience.');
    const sent = await add('Senior Software Engineer', 'Build Python services.');
    store.event(sent, 'submitted', {evidence: 'user_report'});
    db.prepare("INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('a2',?,'t','p','f','manual','{}','artifacts/p/',1,1)").run(intern);
    const pipeline = async () => (await app.inject({url: '/api/v1/applications'})).json().applications;
    const rows = await pipeline();
    assert.equal(rows.find((r: any) => r.id === sent)?.tab, 'submitted');
    assert.deepEqual(rows.filter((r: any) => r.tab === 'held').map((r: any) => r.id).sort(), [intern, stretch].sort());
    const today = (await app.inject({url: '/api/v1/today'})).json();
    assert.ok(![...today.readyToSubmit, ...today.toReview, ...today.needsResume].some(r => [intern, stretch].includes(r.job_id)));
    assert.deepEqual(db.prepare('SELECT approved_at FROM artifacts WHERE job_id=?').get(intern), {approved_at: 1});
    assert.equal((await app.inject({url: `/api/v1/jobs/${intern}/draft.pdf`})).statusCode, 200);
    store.event(stretch, 'deck_pick', {});
    assert.equal((await pipeline()).find((r: any) => r.id === stretch)?.tab, 'resume');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
