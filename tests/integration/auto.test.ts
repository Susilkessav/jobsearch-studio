import {approveFixtureResume} from './approved-artifact.ts';
// F13 auto-apply on the server: the queue waits for the approved resume and for you to reach out, schedules 10–12
// hours later, and only a passing readiness check with a one-time grant in "on" mode allows Submit.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {tmpdir} from 'node:os';
import {tracking} from '../../apps/server/src/tracking.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes, enroll, autoTick, dueAfterOutreach} from '../../apps/server/src/auto.ts';
import {norm, approvalKey} from '../../apps/server/src/answers.ts';

const H = 3600000;
test('auto-apply queue, trial and on, readiness and grants', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-dispatch-'));
  const filename = join(dir, 'test.sqlite'), db = database(filename), store = new Store(db);
  const add = async (company: string, url: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python', url}); await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  const gh = await add('Acme', 'https://job-boards.greenhouse.io/acme/jobs/1'), wd = await add('Zed', 'https://zed.wd1.myworkdayjobs.com/External/job/X/Data_R1');
  let t = Date.now() - 11 * H;
  const app = Fastify(); autoRoutes(app, store, () => t, () => 'fixture review key'); tracking(app, store, () => t, dir);
  const ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  const row = (id: string) => db.prepare('SELECT * FROM auto_apply WHERE job_id=?').get(id) as any;
  const next = async () => (await app.inject({method: 'POST', url: '/api/v1/auto/next', headers: ext, payload: {}})).json();
  const url = 'https://job-boards.greenhouse.io/acme/jobs/1', sha = 'a'.repeat(64);
  const version = (db.prepare('SELECT id FROM job_versions WHERE job_id=?').get(gh) as {id: string}).id;
  db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES ('a',?,?,'tex','facts','manual','{}','artifacts/a',1,1)").run(gh, sha);
  let count = 0;
  const ready = (jobId: string, b: Record<string, any> = {}, fill: object = {}) => {
    const {sensitive = [], ...options} = b, attempt = `fill-${++count}`;
    const fields = [{id: 'first_name', label: 'First name', value: 'Ada'}, ...sensitive.map((f: object, i: number) => ({id: `q${i}`, ...f}))];
    store.event(jobId, 'autofill', {attempt, url, jobVersionId: version, uploadedSha: sha, summary: {scan: fields}, ...fill});
    const runId = db.prepare('SELECT id FROM auto_runs WHERE job_id=? ORDER BY rowid DESC').pluck().get(jobId);
    return app.inject({method: 'POST', url: `/api/v1/auto/${jobId}/ready`, headers: ext,
      payload: {runId, contract: 2, formUrl: url, fresh: true, url, attempt, formKey: '1'.repeat(64), requiredOpen: 0, needsYou: 0, failed: 0, captcha: false, uploadsVerified: true, fields, ...options}}).then(r => ({...r.json(), attempt}));
  };
  const report = (id: string, outcome: string, dispatchId?: string) => app.inject({method: 'POST', url: `/api/v1/auto/${id}/report`, headers: ext, payload: {outcome, dispatchId}});
  const reviewPath = `/api/v1/jobs/${gh}/auto/packet`;
  const packet = async () => (await app.inject({url: reviewPath})).json().review;
  const reviewAction = (id: string, action: string, headers?: Record<string, string>) =>
    app.inject({method: 'POST', url: reviewPath, headers, payload: {id, action}});
  const mode = (mode: string) => app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode}});
  try {
    enroll(store, gh, 'APPLY-WITH-REFERRAL', t); enroll(store, wd, 'APPLY', t);
    assert.equal(row(gh).state, 'waiting_resume');
    store.event(gh, 'resume_linked', {}); approveFixtureResume(store, wd); autoTick(store, t, () => 0.5);
    // APPLY-WITH-REFERRAL no longer waits for outreach; both go once the resume is approved.
    assert.deepEqual([row(gh).state, row(gh).due_at], ['scheduled', t], 'APPLY-WITH-REFERRAL does not wait for outreach');
    assert.equal(row(wd).state, 'scheduled', 'APPLY goes ahead once the resume is approved');
    // A job held for outreach before that goes back to the queue's normal path.
    db.prepare("UPDATE auto_apply SET state='waiting_outreach' WHERE job_id=?").run(gh); autoTick(store, t, () => 0.5); autoTick(store, t, () => 0.5);
    assert.equal(row(gh).state, 'scheduled', 'an old outreach hold is released');
    db.prepare('UPDATE auto_apply SET due_at=? WHERE job_id=?').run(t + 11 * H, gh); // the rest of this test runs Acme later
    assert.ok(dueAfterOutreach(0, () => 0) === 10 * H && dueAfterOutreach(0, () => 0.999) < 12 * H);

    // Not from the extension: refused. Trial mode (default): a job, never a grant.
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/auto/next', payload: {}})).statusCode, 403);
    let n = await next(); assert.deepEqual([n.jobId, n.mode, n.grant], [wd, 'trial', null]);
    assert.equal(row(wd).state, 'running');
    assert.equal((await next()).none, true, 'Acme is not due yet');
    await app.inject({method: 'POST', url: `/api/v1/auto/${wd}/report`, headers: ext, payload: {outcome: 'left_for_you', reason: 'Workday: the rest is yours'}});
    assert.equal(row(wd).state, 'left_for_you');

    // On mode fills a new application for review before any grant can be issued.
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'on', cap: 1}});
    t += 11 * H; n = await next(); assert.equal(n.jobId, gh); assert.equal(n.grant, null);
    // Readiness refuses with every reason; a refusal doesn't use the grant.
    db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES ('p1','will you require sponsorship','Will you require sponsorship?','Yes','user',1,0)").run();
    let r = await ready(gh, {grant: n.grant, requiredOpen: 1, captcha: true, sensitive: [{label: 'Will you require sponsorship?', value: 'Yes'}]});
    assert.equal(r.ok, false);
    assert.ok(r.why.some((w: string) => /required/.test(w)) && r.why.some((w: string) => /CAPTCHA/.test(w)) && r.why.some((w: string) => /approved for auto-apply/.test(w)));
    assert.equal((await ready(gh, {grant: 'forged'})).why.some((w: string) => /cleared to press Submit/.test(w)), true, 'a forged grant is refused');
    assert.equal((await ready(gh, {grant: n.grant, url: 'https://evil.example/apply'})).ok, false, 'another site');
    // Pre-approve the sponsorship answer (exact wording), then everything passes once.
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/auto/answers', payload: {question: 'Will you require sponsorship?', allow: true, everyForm: true}})).statusCode, 200);
    assert.equal((await ready(gh, {grant: n.grant, url: url.replace('/1','/2')})).ok, false, 'same board, different job');
    assert.match((await ready(gh, {grant: n.grant}, {jobVersionId: 'previous-jd'})).why.join(' '), /changed since Fill/);
    assert.match((await ready(gh, {grant: n.grant}, {uploadedSha: 'b'.repeat(64)})).why.join(' '), /your approved resume attached/);
    assert.match((await ready(gh, {grant: n.grant, uploadsVerified: false})).why.join(' '), /your approved resume attached/);
    // An approved resume that lists volunteer work without saying so never goes out by itself.
    const old = join(dir, 'old'), oldPath = `${relative(process.cwd(), old)}/`, useResume = (path: string) => db.prepare("UPDATE artifacts SET path=? WHERE id='a'").run(path);
    mkdirSync(old);
    const volunteer = (label: string) => writeFileSync(join(old, 'main.tex'), `\\textbf{Mapleroot} \\hfill Remote \\\\\n\\textit{Web Developer}${label} \\hfill\n\\begin{itemize}`);
    useResume(oldPath); volunteer('');
    assert.match((await ready(gh, {grant: n.grant})).why.join(' '), /doesn't say Mapleroot is volunteer work/);
    volunteer(' -- Volunteer');
    assert.doesNotMatch((await ready(gh, {grant: n.grant})).why.join(' '), /volunteer work/);
    useResume('artifacts/a');
    r = await ready(gh, {grant: n.grant, sensitive: [{label: 'Will you require sponsorship?', value: 'Yes'}]});
    assert.equal(r.reviewAvailable, true, JSON.stringify(r));
    assert.equal(r.ok, false);
    assert.equal(db.prepare('SELECT count(*) AS n FROM auto_dispatches').pluck().get(), 0);
    // An answer you saved for this job's own form counts as approved for it (Keyfactor).
    db.prepare("INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,'q9','Gender','Male',1)").run(gh);
    r = await ready(gh, {sensitive: [{label: 'Gender', value: 'Male'}]});
    assert.equal(r.reviewAvailable, true);
    assert.equal((await ready(gh, {sensitive: [{label: 'Gender', value: 'Female'}]})).reviewAvailable, undefined, 'a different answer than you saved is not approved');
    // An approval covers every wording that means the same, as the form's option; never a different answer.
    const save = (q: string, a: string) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,?)").run(q, norm(q), q, a, t);
    save('Please select your gender.', 'Male'); save('Gender', 'Male'); save('Will you now or in the future require sponsorship for employment visa status?', 'Yes');
    save('Are you open to relocation?', 'San Francisco, CA');
    const allow = (q: string) => app.inject({method: 'PUT', url: '/api/v1/auto/answers', payload: {question: q, allow: true, everyForm: true}});
    await allow('Please select your gender.'); await allow('Will you now or in the future require sponsorship for employment visa status?'); await allow('Are you open to relocation?');
    const again = async (sensitive: object[]) => (await ready(gh, {sensitive})).reviewAvailable === true;
    assert.equal(await again([{label: 'What is your gender?', value: 'Man'}]), false, '"Man" is not the "Male" you allowed');
    assert.equal(await again([{label: 'What is your gender?', value: 'Female'}]), false, 'never Female for Male');
    assert.equal(await again([{label: 'What is your gender?', value: 'Male'}, {label: 'Your response is mandatory. Do you now, or will you in the future, require immigration sponsorship from Amazon?', value: 'Yes, I will require sponsorship'}]), true,
      'another wording of the same questions, as that form\'s option');
    assert.notEqual(approvalKey('Do you currently require sponsorship?'), approvalKey('Will you now or in the future require sponsorship?'), 'sponsorship now is a different question than now-or-future');
    // Since the owner's decision 5, relocation is one answer for every wording: the approval covers them all.
    assert.equal(await again([{label: 'Are you willing to relocate for this role?', value: 'San Francisco, CA'}]), true, 'relocation: one approval, every wording');
    assert.equal(await again([{label: 'Are you not willing to relocate?', value: 'San Francisco, CA'}]), false, 'a flipped wording is never covered');
    assert.equal(await again([{label: 'Are you open to relocation?', value: 'San Francisco, CA'}]), true);
    const c = (await app.inject({url: '/api/v1/auto/answers/candidates'})).json().answers;
    assert.deepEqual(c.filter((x: any) => x.name === 'Gender').map((x: any) => [x.wordings, x.allowed]), [[2, true]], 'one row for both gender wordings');
    assert.ok(c.some((x: any) => x.name === 'Need sponsorship now or in the future' && x.allowed));
    assert.equal(approvalKey('Are you not a protected veteran?'), norm('Are you not a protected veteran?'), 'a flipped wording covers only itself');
    await ready(gh, {sensitive: [{label: 'Gender', value: 'Male'}]});
    assert.equal((await report(gh, 'would_submit')).statusCode, 200);
    const first = await packet();
    assert.deepEqual(first.packet.answers.map((f: any) => f.value), ['Ada', null]);
    // Shown on request in the dashboard (the answer you saved, which the page was checked to hold); never to the
    // extension, and never stored in the packet.
    assert.deepEqual((await app.inject({url: `${reviewPath}?reveal=1`})).json().review.packet.answers.map((f: any) => f.value), ['Ada', 'Male']);
    assert.deepEqual((await app.inject({url: `${reviewPath}?reveal=1`, headers: ext})).json().review.packet.answers.map((f: any) => f.value), ['Ada', null]);
    assert.ok(!(db.prepare('SELECT packet_json p FROM auto_packet_reviews WHERE job_id=?').get(gh) as any).p.includes('Male'));
    assert.equal(first.packet.resumeSha256, sha);
    assert.equal(first.approvedAt, null);
    assert.equal('fingerprint' in first, false);
    assert.equal((await reviewAction(first.id, 'approve', ext)).statusCode, 403);
    assert.equal((await reviewAction(first.id, 'queue')).statusCode, 409);
    db.prepare("UPDATE artifacts SET approved_at=NULL WHERE id='a'").run();
    assert.equal((await packet()).stale, true);
    assert.equal((await reviewAction(first.id, 'approve')).statusCode, 409, 'a revoked document blocks approval');
    db.prepare("UPDATE artifacts SET approved_at=1 WHERE id='a'").run();
    await mode('trial');
    assert.equal((await reviewAction(first.id, 'approve')).statusCode, 200);
    assert.equal((await reviewAction(first.id, 'queue')).statusCode, 409, 'Trial never queues a submission');
    await mode('on');
    // Approve and schedule: queued for a time you pick; nothing runs before it, and not more than 30 days out.
    const queueAt = (at: number) => app.inject({method: 'POST', url: reviewPath, payload: {id: first.id, action: 'queue', at}});
    assert.equal((await queueAt(t + 40 * 86400000)).statusCode, 400);
    assert.equal((await queueAt(t + 2 * H)).statusCode, 200);
    assert.equal(row(gh).due_at, t + 2 * H);
    assert.equal((await next()).none, true, 'not before its time');
    // Run now from the job page moves it to now and keeps the approved, queued packet (so the run gets its grant).
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/jobs/${gh}/auto`, payload: {action: 'schedule'}})).statusCode, 200);
    n = await next();
    assert.ok(n.grant);

    // The value is still allowed, but it changed after review. Even masked values are bound to approval.
    db.prepare("UPDATE job_answers SET value='Female' WHERE job_id=?").run(gh);
    r = await ready(gh, {grant: n.grant, sensitive: [{label: 'Gender', value: 'Female'}]});
    assert.equal(r.ok, false);
    assert.equal(r.approved, false);
    assert.equal((await report(gh, 'would_submit')).statusCode, 200);
    assert.equal((await reviewAction(first.id, 'approve')).statusCode, 409);
    const revised = await packet();
    assert.notEqual(revised.id, first.id);
    assert.equal(revised.approvedAt, null);
    assert.equal(revised.queuedAt, null);
    assert.equal((await reviewAction(revised.id, 'approve')).statusCode, 200);
    assert.equal((await reviewAction(revised.id, 'queue')).statusCode, 200);
    assert.equal((await reviewAction(revised.id, 'revoke')).statusCode, 200);
    n = await next();
    assert.equal(n.none, true, 'revoking approval cancels the scheduled run');
    assert.equal(row(gh).state, 'would_submit');

    assert.equal((await reviewAction(revised.id, 'approve')).statusCode, 200);
    assert.equal((await reviewAction(revised.id, 'queue')).statusCode, 200);
    n = await next();
    r = await ready(gh, {grant: n.grant, formKey: '2'.repeat(64), sensitive: [{label: 'Gender', value: 'Female'}]});
    assert.equal(r.ok, false, 'changed field structure also requires another review');
    await report(gh, 'would_submit');
    const current = await packet();
    assert.notEqual(current.id, revised.id);
    await reviewAction(current.id, 'approve');
    await reviewAction(current.id, 'queue');
    n = await next();
    const checked = {grant: n.grant, formKey: '2'.repeat(64), sensitive: [{label: 'Gender', value: 'Female'}]};
    r = await ready(gh, checked);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal((await ready(gh, checked)).ok, false, 'a grant works once');
    assert.equal((await report(gh, 'submitted', r.dispatchId)).statusCode, 409, 'a report alone cannot confirm');
    const queueState = async () => (await app.inject({url:'/api/v1/auto'})).json().queue.find((q: any) => q.job_id === gh).state;
    assert.equal(await queueState(), 'confirmation_pending');
    t += H;
    const reopened = database(filename);
    try { autoTick(new Store(reopened), t); } finally { reopened.close(); }
    assert.equal(await queueState(), 'outcome_unknown', 'restart and lease expiry keep the dispatch out of the queue');
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/jobs/${gh}/auto`, payload: {action: 'retry'}})).statusCode, 409);
    assert.equal((await next()).none, true);
    db.prepare("INSERT INTO job_versions SELECT 'new-jd',job_id,version_number+1,'new-content',title,canonical_url,normalized_json,? FROM job_versions WHERE id=?").run(t, version);
    db.prepare("UPDATE job_answers SET value='changed after Submit' WHERE job_id=?").run(gh);
    const receipt = (receiptUrl: string, attempt = r.attempt) => app.inject({method: 'POST', url: `/api/v1/jobs/${gh}/submitted`, headers: ext,
      payload: {evidence: 'confirmation_page', attempt, url: receiptUrl, text: 'Your application has been submitted.'}});
    assert.equal((await receipt(url.replace('/1', '/2') + '/confirmation')).statusCode, 422);
    assert.equal((await receipt(url + '/confirmation', 'fill-1')).statusCode, 422);
    assert.equal((await receipt(url + '/confirmation')).statusCode, 200);
    assert.equal((await receipt(url + '/confirmation')).json().replayed, true);
    assert.equal(await queueState(), 'submitted');
    const saved = JSON.parse((db.prepare("SELECT details_json FROM job_events WHERE job_id=? AND kind='submitted'").get(gh) as any).details_json);
    assert.equal(saved.pdfSha256, sha);
    assert.equal(saved.packet.jobVersion.id, version);
    assert.equal(saved.packet.reviewId, current.id);
    const archived = (await app.inject({url: reviewPath})).json();
    assert.equal(archived.review, null);
    assert.deepEqual(archived.sent.packet, saved.packet);
    assert.equal(archived.sent.evidence, 'confirmation_page');
    assert.deepEqual(saved.packet.answers.map((f: any) => f.value), ['Ada', null], 'the observed packet is frozen and sensitive answers are masked');
    assert.equal((db.prepare("SELECT count(*) n FROM followups WHERE job_id=? AND kind='application'").get(gh) as any).n, 1);
    await app.inject({method: 'POST', url: `/api/v1/jobs/${wd}/auto`, payload: {action: 'retry'}});
    n = await next(); assert.deepEqual([n.jobId, n.grant], [wd, null], 'cap reached (and Workday is not Tested): no grant');
    // Stop switch.
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'off'}});
    await app.inject({method: 'POST', url: `/api/v1/jobs/${wd}/auto`, payload: {action: 'retry'}});
    assert.equal((await next()).none, true, 'off: nothing runs');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Tested sites: Greenhouse only; Workday (Partial steps), Ashby and Lever (Unsupported only) and unknown sites are not', async () => {
  const {testedSite} = await import('../../apps/server/src/auto.ts');
  assert.equal(testedSite('https://job-boards.greenhouse.io/acme/jobs/1'), true);
  for (const u of ['http://job-boards.greenhouse.io/acme/jobs/1', 'https://zed.wd1.myworkdayjobs.com/x', 'https://jobs.ashbyhq.com/whoop/d31312c2', 'https://jobs.lever.co/acme/1', 'https://careers.example.com/apply', 'not a url'])
    assert.equal(testedSite(u), false, u);
});

test('upgrading a legacy run with a used grant holds it until the user checks the employer', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  autoRoutes(app, store);
  try {
    store.enqueue('import', 'manual', 'legacy', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python', url: 'https://job-boards.greenhouse.io/acme/jobs/1'});
    await new Worker(store).run(store.claim('t')!);
    const {id} = store.jobs()[0];
    const t = Date.now();
    enroll(store, id, 'APPLY', t);
    db.prepare("UPDATE auto_apply SET state='left_for_you' WHERE job_id=?").run(id);
    db.prepare("INSERT INTO auto_grants (token,job_id,expires_at,used_at) VALUES ('used',?,?,?)").run(id, t + H, t);
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('auto_mode','\"on\"')").run();
    db.exec('DROP TABLE auto_dispatches');
    db.exec(readFileSync('db/migrations/021-auto-dispatches.sql', 'utf8'));
    const queue = async () => (await app.inject({url:'/api/v1/auto'})).json();
    const current = await queue();
    assert.equal(current.mode, 'trial');
    assert.equal(current.queue[0].state, 'outcome_unknown');
    const run = (await app.inject(`/api/v1/jobs/${id}/auto/run`)).json();
    assert.equal(run.state, 'outcome_unknown');
    assert.deepEqual(run.actions, {schedule: false, retry: false, remove: false});
    assert.deepEqual(current.queue[0].actions, run.actions);
    const resolve = (dispatchId: string) => app.inject({method:'POST', url:`/api/v1/jobs/${id}/auto/not-submitted`, payload:{dispatchId}});
    assert.equal((await resolve('wrong-id')).statusCode, 409);
    assert.equal((await resolve(current.queue[0].dispatchId)).statusCode, 200);
    assert.equal((await queue()).queue[0].state, 'left_for_you');
  } finally { await app.close(); db.close(); }
});

test('Company limit: a third application to one company in 30 days is held; Apply anyway lets it through; a better fit can swap out a weaker one', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (title: string, n: number) => { store.enqueue('import', 'manual', `tw${n}`, {title, company: 'Twitch', location: 'US', text: 'Python', url: `https://job-boards.greenhouse.io/twitch/jobs/${n}`}); await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.title === title)!.id; };
  const a = await add('Data Engineer', 1), b = await add('Software Engineer', 2), c = await add('Security Engineer', 3);
  const t = Date.parse('2026-11-10T09:00:00Z');
  const fit = (id: string, f: number) => store.event(id, 'triage', {verdict: 'APPLY', priority: `MEDIUM (${f}/100)`});
  fit(a, 70); fit(b, 50); fit(c, 80);
  const app = Fastify(); autoRoutes(app, store, () => t);
  const state = (id: string) => (db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(id) as any);
  try {
    for (const id of [a, b, c]) { enroll(store, id, 'APPLY', t); approveFixtureResume(store, id); autoTick(store, t, () => 0.5); }
    assert.deepEqual([state(a).state, state(b).state, state(c).state], ['scheduled', 'scheduled', 'left_for_you']);
    assert.match(state(c).reason, /^Company limit: you have 2 Twitch applications already \((Software Engineer; Data Engineer|Data Engineer; Software Engineer)\)\. Press Apply anyway/);
    const load = (await app.inject({url: `/api/v1/jobs/${c}/company-limit`})).json();
    assert.deepEqual([load.over, load.limit, [...load.betterThan].sort()], [true, 2, [a, b].sort()], 'it fits better than both (80 vs 70 and 50)');
    const swap = (await app.inject({method: 'POST', url: `/api/v1/jobs/${c}/company-limit`, payload: {action: 'swap', otherId: b}})).json();
    assert.deepEqual([swap.over, state(b).state, state(c).state], [false, 'removed', 'scheduled'], 'the weaker one leaves the queue, this one is in');
    // A fourth role: over again until you say Apply anyway.
    const d = await add('ML Engineer', 4); fit(d, 60); enroll(store, d, 'APPLY', t); approveFixtureResume(store, d); autoTick(store, t, () => 0.5);
    assert.equal(state(d).state, 'left_for_you');
    const ok = (await app.inject({method: 'POST', url: `/api/v1/jobs/${d}/company-limit`, payload: {action: 'override'}})).json();
    assert.deepEqual([ok.over, ok.override, state(d).state], [false, true, 'scheduled']);
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {companyCap: 0}});
    assert.equal((await app.inject({url: `/api/v1/jobs/${a}/company-limit`})).json().over, false, '0 turns the limit off');
  } finally { await app.close(); db.close(); }
});

test('Company limit: when a company has room again its held jobs go back in line, the best fit first and never past the limit', async () => {
  const db = database(':memory:'), store = new Store(db), t = Date.parse('2026-12-23T09:00:00Z'), DAY = 86400000;
  const add = async (title: string, n: number, fit: number) => { store.enqueue('import', 'manual', `ro${n}`, {title, company: 'Rover', location: 'US', text: 'Python', url: `https://job-boards.greenhouse.io/rover/jobs/${n}`}); await new Worker(store).run(store.claim('t')!);
    const id = store.jobs().find(j => j.title === title)!.id; store.event(id, 'triage', {verdict: 'APPLY', priority: `MEDIUM (${fit}/100)`}); return id; };
  const state = (id: string) => (db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(id) as any).state;
  try {
    const sent = [await add('Data Engineer', 1, 70), await add('Software Engineer', 2, 70)];
    for (const id of sent) { store.event(id, 'submitted', {evidence: 'user_report'}); db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='submitted'").run(t - 5 * DAY, id); }
    const weak = await add('ML Engineer', 3, 50), strong = await add('Platform Engineer', 4, 80);
    for (const id of [weak, strong]) { enroll(store, id, 'APPLY', t); approveFixtureResume(store, id); }
    autoTick(store, t); assert.deepEqual([state(weak), state(strong)], ['left_for_you', 'left_for_you'], 'two sent: no room');
    autoTick(store, t); assert.deepEqual([state(weak), state(strong)], ['left_for_you', 'left_for_you'], 'still none');
    db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='submitted'").run(t - 31 * DAY, sent[0]);
    autoTick(store, t); assert.deepEqual([state(weak), state(strong)], ['left_for_you', 'scheduled'], 'room for one: the better fit');
    autoTick(store, t); assert.deepEqual([state(weak), state(strong)], ['left_for_you', 'scheduled'], 'and it stays that way');
  } finally { db.close(); }
});

test('auto-apply run: an approved answer fills another wording with the same meaning, as that form\'s option', async () => {
  const {createApp} = await import('../../apps/server/src/api.ts'), {extensionToken} = await import('../../apps/server/src/extension.ts');
  const db = database(':memory:'), store = new Store(db), app = await createApp(store);
  const q = 'Will you now or in the future require sponsorship for employment visa status?';
  db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES ('p',?,?,'Yes','user',1,1)").run(norm(q), q);
  await app.inject({method: 'PUT', url: '/api/v1/auto/answers', headers: {host: '127.0.0.1:4328'}, payload: {question: q, allow: true, everyForm: true}});
  const resolve = (auto: boolean) => app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()},
    payload: {auto, fields: [{id: 'q1', label: 'Do you now, or will you in the future, require immigration sponsorship from Amazon?', type: 'select', required: true, options: ['Yes, I will require sponsorship', 'No']},
      {id: 'q2', label: 'Do you currently require sponsorship?', type: 'select', required: true, options: ['Yes', 'No']}]}}).then(r => r.json().fields);
  try {
    const [a, b] = await resolve(true);
    assert.deepEqual([a.status, a.value], ['fill', 'Yes, I will require sponsorship']);
    assert.notEqual(b.status, 'fill', '"currently" is another question: not approved');
    const [pressed, other] = await resolve(false);
    assert.deepEqual([pressed.status, pressed.value, other.status === 'fill'], ['fill', 'Yes, I will require sponsorship', false], 'a Fill you press uses the same standing approval; an unticked question still waits');
  } finally { await app.close(); db.close(); }
});
