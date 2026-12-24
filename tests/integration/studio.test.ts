import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {gates, studio, tailor} from '../../apps/server/src/studio.ts';

import {relative as relp} from 'node:path';
import {readFileSync as rf, writeFileSync as wf, mkdirSync as mk, readdirSync as rd} from 'node:fs';
import {createHash as ch} from 'node:crypto';
import {ROOT as R} from '../../apps/server/src/studio.ts';
import {tracking} from '../../apps/server/src/tracking.ts';

test('resume checks retain the compiler location and reason for an invalid font size', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'resume-compile-error-'));
  try {
    const tex = join(dir, 'main.tex'), jd = join(dir, 'jd.txt');
    wf(tex, '\\documentclass{article}\n\\begin{document}\n\\fontsize{9t}{11}\\selectfont Example\n\\end{document}');
    wf(jd, 'Software engineer using Python.');
    const result = await gates(tex, jd, false);
    assert.equal(result.ok, false);
    const failure = result.fails.find(f => f.includes('[P-01]'));
    assert.match(failure || '', /main\.tex:3: Illegal unit of measure/);
    assert.doesNotMatch(failure || '', /\n/);
    assert.equal(existsSync(join(dir, 'main.pdf')), false);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a résumé generated while the current draft is edited cannot replace it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tailor-revision-')), db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'tailor-revision', {title: 'Data Engineer', company: 'Example', location: 'US', text: 'Python and SQL'});
    await new Worker(store).run(store.claim('tailor-test')!);
    const job = store.jobs()[0], current = join(dir, 'original');
    mk(current);
    wf(join(current, 'main.tex'), 'Original');
    store.event(job.id, 'resume_drafted', {dir: relp(R, current), ok: true});
    const generate = async (_input: string, output: string) => {
      wf(join(output, 'main.tex'), 'Generated');
      wf(join(output, 'checks.json'), JSON.stringify({ok: true, polish: {}, bullets: [{id: 'copperfern.carrier-apis'}]}));
      wf(join(current, 'main.tex'), 'My saved edit');
    };
    await assert.rejects(tailor(store, job.id, dir, generate), /changed during generation/);
    assert.equal(rf(join(current, 'main.tex'), 'utf8'), 'My saved edit');
    assert.deepEqual(rd(join(dir, 'resumes')), [], 'staged output was discarded');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('an interrupted or failed compile keeps the previous résumé and its approval', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tailor-compile-')), db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'tailor-compile', {title: 'Data Engineer', company: 'Example', location: 'US', text: 'Python and SQL'});
    await new Worker(store).run(store.claim('tailor-test')!);
    const job = store.jobs()[0], current = join(dir, 'original');
    mk(current);
    wf(join(current, 'main.tex'), 'My reviewed résumé');
    wf(join(current, 'main.pdf'), '%PDF approved');
    store.event(job.id, 'resume_drafted', {dir: relp(R, current), ok: true});
    const app = Fastify();
    studio(app, store, {gates: async () => ({ok: true})} as any, dir);
    try {
      const link = await app.inject({method: 'POST', url: `/api/v1/jobs/${job.id}/resume/link`,
        payload: {texSha256: ch('sha256').update('My reviewed résumé').digest('hex')}});
      assert.equal(link.statusCode, 200);
      await assert.rejects(tailor(store, job.id, dir, async () => { throw new Error('Compiler exited'); }), /generator did not finish/);
      await assert.rejects(tailor(store, job.id, dir, async (_input, output) => {
        wf(join(output, 'main.tex'), 'A new draft');
        wf(join(output, 'checks.json'), JSON.stringify({ok: false, fails: ['Compilation failed']}));
      }), /previous draft was kept.*Compilation failed/);
      assert.equal(rf(join(current, 'main.tex'), 'utf8'), 'My reviewed résumé');
      assert.equal(rf(join(current, 'main.pdf'), 'utf8'), '%PDF approved');
      assert.equal((await app.inject({method: 'GET', url: `/api/v1/jobs/${job.id}/linked/${link.json().pdfSha256}/resume.pdf`})).statusCode, 200);
      assert.deepEqual(rd(join(dir, 'resumes')), []);
    } finally { await app.close(); }
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Use this resume: only a passing, unchanged draft links; an edit unlinks; the receipt names the uploaded PDF', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'link-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const seed = await createApp(store);
  await seed.inject({method: 'POST', url: '/api/v1/imports', headers: {host: '127.0.0.1:4328', 'content-type': 'application/json', 'idempotency-key': 'link-job-0001'}, payload: {title: 'Data Engineer I', company: 'Example', location: 'Boston, MA', text: 'Python and SQL.'}});
  await new Worker(store).tick(); await seed.close();
  const job = store.jobs()[0], draft = join(dir, 'draft'); mk(draft);
  wf(join(draft, 'main.tex'), 'v1'); wf(join(draft, 'main.pdf'), '%PDF v1');
  store.event(job.id, 'resume_drafted', {dir: relp(R, draft), ok: true, fails: [], texSha256: 'x'});
  let pass = true;
  const deps = {gates: async (tex: string) => { wf(join(draft, 'main.pdf'), '%PDF ' + rf(tex, 'utf8')); return {ok: pass, lint: pass, keywordGap: true, ats: true, fails: pass ? [] : ['✗ [P-08] Dead: https://x (404)'], warnings: [], pages: 1, pageFill: 93}; }};
  const app = Fastify(); studio(app, store, deps as any, dir); tracking(app, store,undefined,dir);
  const sha = (s: string) => ch('sha256').update(s).digest('hex');
  const link = (t: string) => app.inject({method: 'POST', url: `/api/v1/jobs/${job.id}/resume/link`, payload: {texSha256: sha(t)}});
  const linked = () => db.prepare('SELECT pdf_sha256 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL').all(job.id) as any[];
  try {
    // Preview the editor text even when the saved draft fails a check.
    store.event(job.id, 'resume_edited', {ok:false, fails:['✗ [T-04] Unsupported number']});
    const preview = (tex:string) => app.inject({method:'POST', url:`/api/v1/jobs/${job.id}/draft/preview`, payload:{tex}});
    const pdf = await preview(String.raw`\documentclass{article}
\begin{document}
Preview only
\end{document}`);
    assert.equal(pdf.statusCode, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.equal(pdf.rawPayload.subarray(0,4).toString(), '%PDF');
    assert.equal((await preview(String.raw`\undefinedcommand`)).statusCode,422);
    assert.equal(rf(join(draft,'main.tex'),'utf8'),'v1');
    assert.equal(rf(join(draft,'main.pdf'),'utf8'),'%PDF v1');
    assert.equal(linked().length,0);

    assert.equal((await link('stale')).statusCode, 409, 'must link the version you reviewed');
    pass = false;
    let r = await link('v1'); assert.equal(r.statusCode, 422); assert.equal(r.json().message, 'Not approved: Dead: https://x (404). Fix it on the review page, or write a new draft.');
    assert.equal(linked().length, 0);
    // Review queue: the unapproved draft is listed with the exact TeX "Use this resume" links; once linked it's gone.
    const queue = async () => (await app.inject({url: '/api/v1/resumes/queue'})).json().items;
    assert.deepEqual((await queue()).map((x: any) => [x.jobId, x.texSha256]), [[job.id, sha('v1')]]);
    // Triage re-run says skip (say a PhD is required): the draft leaves the queue; an apply verdict brings it back.
    store.event(job.id, 'triage', {verdict: 'SKIP'}); assert.deepEqual(await queue(), []);
    store.event(job.id, 'triage', {verdict: 'APPLY'}); assert.equal((await queue()).length, 1);
    pass = true;
    r = await link('v1'); assert.equal(r.statusCode, 200);
    assert.deepEqual(await queue(), [], 'a linked resume leaves the queue');
    const {pdfSha256, folder, file} = r.json();
    assert.equal(pdfSha256, sha('%PDF v1')); assert.deepEqual(linked().map(a => a.pdf_sha256), [pdfSha256]);
    const abs = join(R, folder);
    assert.deepEqual(rd(abs).sort(), [file, 'jd.txt', 'link.json', 'main.tex'].sort(), 'the folder holds exactly what will be sent');
    assert.match(file, /_Resume\.pdf$/); assert.equal(rf(join(abs, file), 'utf8'), '%PDF v1');
    const e = (await app.inject({method: 'PUT', url: `/api/v1/jobs/${job.id}/draft`, payload: {tex: 'v2', baseSha: sha('v1')}})).json();
    assert.equal((await app.inject({method:'GET', url:`/api/v1/jobs/${job.id}/linked/${pdfSha256}/resume.pdf`})).statusCode,409);
    assert.equal(e.unlinked, true); assert.equal(linked().length, 0);
    r = await link('v2'); assert.equal(r.statusCode, 200);
    assert.deepEqual(rd(abs).filter(f => f.endsWith('_Resume.pdf')), [file], 'one resume PDF in the folder after relinking');
    assert.equal(rf(join(abs, file), 'utf8'), '%PDF v1');
    const secondFolder = join(R, r.json().folder);
    assert.equal(rf(join(secondFolder, file), 'utf8'), '%PDF v2');
    // The extension reports the hash it uploaded; the receipt and receipt.json name that PDF.
    store.event(job.id, 'autofill', {attempt: 'test-fill', url: 'https://x', summary: {}, open: [], uploadedSha: sha('%PDF v2')});
    // A later Fill keeps the attached resume and uploads nothing: the receipt still names the PDF uploaded earlier.
    store.event(job.id, 'autofill', {attempt: 'test-fill-2', url: 'https://x', summary: {}, open: []});
    const s = (await app.inject({method: 'POST', url: `/api/v1/jobs/${job.id}/submitted`, payload: {evidence: 'user_report', attempt: 'test-fill-2'}})).json();
    assert.equal(s.pdfSha256, sha('%PDF v2'));
    assert.equal(JSON.parse(rf(join(secondFolder, 'receipt.json'), 'utf8')).pdfSha256, sha('%PDF v2'));
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='link_refused'").get() as any).n, 2);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

import {aiBan} from '../../apps/server/src/studio.ts';
test('triage flags employers that forbid AI in applications, not AI jobs', () => {
  assert.match(aiBan('Please note: The use of AI tools during applications, assessments, and interviews is strictly prohibited. Thanks.')!, /strictly prohibited/);
  assert.ok(aiBan('Candidates may not use ChatGPT or similar tools when completing the assessment.'));
  assert.equal(aiBan('You will build AI tools and LLM evaluation pipelines. Python required.'), null);
  assert.equal(aiBan('We build generative AI products used by millions of people.'), null);
  // Across Resume 2's 70+ saved JDs, only Quantiq's posting matched (checked 2026).
});

import {triage} from '../../apps/server/src/studio.ts';
test('triage queues one resume draft for an APPLY job, none for an AI-ban job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'triage-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const app = await createApp(store);
  const headers = {host: '127.0.0.1:4328', 'content-type': 'application/json'};
  const text = 'About the Role\nBuild backend services in Python and SQL with REST APIs, Docker and AWS. Visa sponsorship available.\nWhat You Bring\nBS in Computer Science. Python, SQL, Docker, Kafka, distributed systems.';
  await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...headers, 'idempotency-key': 'triage-job-0001'}, payload: {title: 'Software Engineer I', company: 'Examplecorp', location: 'Boston, MA', text}});
  await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...headers, 'idempotency-key': 'triage-job-0002'}, payload: {title: 'Software Engineer II', company: 'Bancorp', location: 'Boston, MA', text: text + '\nThe use of AI tools during applications is strictly prohibited.'}});
  const w = new Worker(store); await w.tick(); await w.tick(); await app.close();
  const [ban, ok] = ['Bancorp', 'Examplecorp'].map(c => store.jobs().find((j: any) => j.company === c)!);
  const tailors = () => db.prepare("SELECT entity_id FROM tasks WHERE kind='tailor'").all() as any[];
  try {
    const t = await triage(store, ok.id, dir);
    assert.match(String(t.verdict), /^APPLY/);
    assert.ok(t.tailorTaskId, 'an APPLY verdict queues a draft');
    assert.equal((await triage(store, ok.id, dir)).tailorTaskId, t.tailorTaskId, 'same JD + facts: no second draft');
    const b = await triage(store, ban.id, dir);
    assert.ok(b.aiBan); assert.equal(b.tailorTaskId, undefined);
    assert.deepEqual(tailors().map(r => r.entity_id), [ok.id]);
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

import {relative as rel} from 'node:path';
import {readFileSync as readF, writeFileSync as writeF, mkdirSync as mkdirF} from 'node:fs';
import {createHash} from 'node:crypto';
import {ROOT} from '../../apps/server/src/studio.ts';
test('review page: save writes the TeX, re-runs the checks, and refuses a stale base', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const seed = await createApp(store);
  await seed.inject({method: 'POST', url: '/api/v1/imports', headers: {host: '127.0.0.1:4328', 'content-type': 'application/json', 'idempotency-key': 'review-job-0001'}, payload: {title: 'Data Engineer I', company: 'Example', location: 'Boston, MA', text: 'Python and SQL.'}});
  await new Worker(store).tick(); await seed.close();
  const job = store.jobs()[0], draft = join(dir, 'draft'); mkdirF(draft);
  writeF(join(draft, 'main.tex'), 'v1');
  store.event(job.id, 'resume_drafted', {dir: rel(ROOT, draft), ok: true, fails: [], texSha256: 'x'});
  const calls: string[] = [];
  const deps = {
    gates: async (tex: string, _jd: string, net?: boolean) => { calls.push(`${readF(tex, 'utf8')}:${net}`); const bad = readF(tex, 'utf8').includes('45%');
      return {ok: !bad, lint: !bad, keywordGap: true, ats: true, fails: bad ? ['✗ [T-04] Number "45%" is not in fact(s) x'] : [], warnings: [], pages: 1, pageFill: 93}; }};
  const app = Fastify(); studio(app, store, deps as any, dir);
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const put = (tex: string, baseSha: string) => app.inject({method: 'PUT', url: `/api/v1/jobs/${job.id}/draft`, payload: {tex, baseSha}});
  try {
    const g = (await app.inject({method: 'GET', url: `/api/v1/jobs/${job.id}/draft`})).json();
    assert.equal(g.tex, 'v1'); assert.equal(g.texSha256, sha('v1'));
    assert.equal((await put('v2', sha('stale'))).statusCode, 409, 'a stale base is refused');
    assert.equal(readF(join(draft, 'main.tex'), 'utf8'), 'v1', 'and nothing was written');
    let r = (await put('cut 45%', sha('v1'))).json();
    assert.equal(r.ok, false); assert.match(r.fails[0], /\[T-04\]/);
    r = (await put('cut 40%', sha('cut 45%'))).json();
    assert.equal(r.ok, true);
    assert.deepEqual(calls, ['cut 45%:false', 'cut 40%:false'], 'saves skip the slow link check');
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='resume_edited'").get() as any).n, 2);
    assert.equal((await app.inject({method: 'GET', url: `/api/v1/jobs/${job.id}/draft`})).json().checks.ok, true);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

import {buildProfile, monthOf} from '../../apps/server/src/profile.ts';
test('profile: facts in date order, year-month dates, summaries from the linked resume by fact tag', async () => {
  assert.equal(monthOf('Sep 2023'), '2023-09'); assert.equal(monthOf('December 2025'), '2025-12'); assert.equal(monthOf('soon'), null);
  const dir = mkdtempSync(join(tmpdir(), 'prof-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const p = buildProfile(store);
    // Mapleroot (volunteer, Sep 2026 - Present) is listed as on the resume, newest first.
    assert.deepEqual(p.work.map(w => [w.company, w.start, w.end]), [['Mapleroot', '2026-09', null], ['Copperfern', '2024-07', '2025-04'], ['Copperfern', '2024-01', '2024-06'], ['Quillon', '2021-06', '2021-11'], ['Brightkelp Tech', '2020-06', '2020-12']]);
    assert.deepEqual(p.education.map(e => [e.institution, e.degreeLevel, e.start, e.end]), [['Example State University', "Master's", '2023-08', '2025-05'], ['Example Institute of Technology', "Bachelor's", '2018-08', '2022-05']]);
    assert.equal(p.source, 'facts'); assert.ok(p.work[0].summary.startsWith('• '));
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

// Facts changed after the draft (JobSearch Studio got a public repo, so a draft written before it lists the
// project without its link and can never pass): Use this resume says so in plain words and a new draft starts, once.
test('Use this resume on a draft older than your facts: said plainly, and a new draft is written', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stale-facts-')), db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'stale-facts', {title: 'Associate Software Engineer', company: 'impact.com', location: 'US', text: 'Python and SQL'});
    await new Worker(store).run(store.claim('t')!);
    const job = store.jobs()[0], draft = join(dir, 'draft'); mk(draft);
    wf(join(draft, 'main.tex'), 'old'); wf(join(draft, 'main.pdf'), '%PDF old');
    store.event(job.id, 'resume_drafted', {dir: relp(R, draft), ok: true});
    db.prepare("UPDATE job_events SET created_at=1 WHERE job_id=? AND kind='resume_drafted'").run(job.id); // written long before facts.json
    const fails = ['✗ [L-12] Project header has no known repo link: \\textbf{JobSearch Studio} -- Local-First AI Job Search Platform \\;|...'];
    const app = Fastify(); studio(app, store, {gates: async () => ({ok: false, fails, warnings: []})} as any, dir);
    const tailoring = () => (db.prepare("SELECT count(*) n FROM tasks WHERE kind='tailor' AND entity_id=? AND state='queued'").get(job.id) as any).n;
    try {
      const before = tailoring();
      const link = () => app.inject({method: 'POST', url: `/api/v1/jobs/${job.id}/resume/link`, payload: {texSha256: ch('sha256').update('old').digest('hex')}});
      const r = await link();
      assert.equal(r.statusCode, 422);
      assert.match(r.json().message, /^Your facts changed after this draft was written \(.+\), so it no longer passes: JobSearch Studio's GitHub link in this draft doesn't match your facts\. A new draft is being written now/);
      assert.equal(tailoring(), before + 1, 'a new draft is queued');
      await link();
      assert.equal(tailoring(), before + 1, 'pressing again does not queue a second one');
    } finally { await app.close(); }
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('a checked preview approves those exact bytes once and refuses a changed posting', async () => {
  const {createHash} = await import('node:crypto');
  const {readFileSync, writeFileSync, mkdirSync} = await import('node:fs');
  const {dirname, relative} = await import('node:path');
  const {ROOT} = await import('../../apps/server/src/studio.ts');
  const dir = mkdtempSync(join(tmpdir(), 'checked-review-')), db = database(':memory:'), store = new Store(db);
  const draft = join(dir, 'draft'); mkdirSync(draft);
  writeFileSync(join(draft, 'main.tex'), 'TeX reviewed in queue');
  writeFileSync(join(draft, 'main.pdf'), '%PDF old preview');
  store.enqueue('import', 'manual', 'checked-review', {
    title: 'Data Engineer', company: 'Example', location: 'Boston, MA', text: 'Python and SQL.',
  });
  await new Worker(store).run(store.claim('fixture')!);
  const {id: jobId} = store.jobs()[0];
  store.event(jobId, 'resume_drafted', {dir: relative(ROOT, draft), ok: true});
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const texSha256 = hash('TeX reviewed in queue'), checkedPdf = '%PDF compiled and checked';
  let checked = 0;
  const app = Fastify();
  studio(app, store, {gates: async (file, _jd, net) => {
    assert.notEqual(dirname(file), draft);
    assert.equal(net, true);
    assert.equal(readFileSync(file, 'utf8'), 'TeX reviewed in queue');
    checked++;
    writeFileSync(join(dirname(file), 'main.pdf'), checkedPdf);
    return {ok: true, lint: true, keywordGap: true, ats: true, fails: [], warnings: [], pages: 1, pageFill: 95};
  }}, dir);
  const prefix = `/api/v1/jobs/${jobId}`, check = () => app.inject({method: 'POST', url: prefix + '/resume/check', payload: {texSha256}});
  const link = (reviewToken: string) => app.inject({method: 'POST', url: prefix + '/resume/link', payload: {texSha256, reviewToken}});
  try {
    const [one, duplicate] = await Promise.all([check(), check()]);
    assert.equal(one.statusCode, 200, one.body);
    const {token} = one.json();
    assert.equal(duplicate.json().token, token);
    assert.equal(checked, 1);
    assert.equal(readFileSync(join(draft, 'main.pdf'), 'utf8'), '%PDF old preview');
    assert.equal((await app.inject({url: `${prefix}/draft.pdf?checked=${token}`})).body, checkedPdf);
    db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.description','Python, SQL and Spark.') WHERE job_id=?").run(jobId);
    assert.equal((await link(token)).statusCode, 409);
    assert.deepEqual(db.prepare('SELECT count(*) n FROM artifacts').get(), {n: 0});
    const refreshed = await check(); assert.equal(refreshed.statusCode, 200, refreshed.body);
    const manual = await app.inject({method: 'POST', url: prefix + '/resume/check', payload: {texSha256, surface: 'job'}});
    assert.equal(manual.json().token, refreshed.json().token, 'job and queue display the same checked document');
    const receiptUrl = prefix + '/resume/receipt/' + manual.json().token;
    assert.equal((await app.inject({url: receiptUrl})).json().receipt, null);
    const [approval, retry] = await Promise.all([link(refreshed.json().token), link(refreshed.json().token)]);
    assert.equal(approval.statusCode, 200, approval.body);
    assert.equal(retry.json().pdfSha256, hash(checkedPdf));
    assert.equal(approval.json().pdfSha256, hash(checkedPdf));
    const receipt = (await app.inject({url: receiptUrl})).json().receipt;
    assert.equal(receipt.reviewToken, manual.json().token);
    assert.equal(receipt.texSha256, texSha256);
    assert.equal(receipt.pdfSha256, approval.json().pdfSha256);
    assert.equal((await app.inject({url: prefix + '/resume/receipt/' + token})).json().receipt, null);
    assert.equal(checked, 2, 'the clicks did not compile or probe links again');
    assert.deepEqual(db.prepare("SELECT count(*) n FROM job_events WHERE kind='resume_linked'").get(), {n: 1});
    assert.equal((await app.inject({url: `${prefix}/linked/${hash(checkedPdf)}/resume.pdf`})).body, checkedPdf);
    const restarted = Fastify();
    studio(restarted, store, {gates: async file => {
      writeFileSync(join(dirname(file), 'main.pdf'), 'fresh compile, different timestamp');
      return {ok: true, lint: true, keywordGap: true, ats: true, fails: [], warnings: [], pages: 1, pageFill: 95};
    }}, dir);
    try {
      assert.deepEqual((await restarted.inject({url: receiptUrl})).json().receipt, receipt);
      const proof = await restarted.inject({method: 'POST', url: prefix + '/resume/check', payload: {texSha256, surface: 'job'}});
      assert.equal(proof.json().token, receipt.reviewToken);
      assert.equal((await restarted.inject({url: prefix + '/draft.pdf?checked=' + receipt.reviewToken})).body, checkedPdf);
      const replay = await restarted.inject({method: 'POST', url: prefix + '/resume/link',
        payload: {texSha256, reviewToken: proof.json().token, surface: 'job'}});
      assert.equal(replay.json().pdfSha256, receipt.pdfSha256);
      assert.deepEqual(db.prepare("SELECT count(*) n FROM job_events WHERE kind='resume_linked'").get(), {n: 1});
      db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.description','Updated requirements.') WHERE job_id=?").run(jobId);
      const stale = await restarted.inject({method: 'POST', url: prefix + '/resume/link',
        payload: {texSha256, reviewToken: proof.json().token, surface: 'job'}});
      assert.equal(stale.statusCode, 409, 'a fresh click verifies the inputs again');
      assert.deepEqual((await restarted.inject({url: receiptUrl})).json().receipt, receipt, 'the earlier decision is still recoverable');
    } finally { await restarted.close(); }
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
