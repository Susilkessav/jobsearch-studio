// Automatic runs and the job's proof, end to end on the server (UNIVERSAL-APPLYING.md §4.5): what may start, be armed
// and be pressed. A page found by name, title and place never may. Made-up data; nothing is opened.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {norm} from '../../apps/server/src/answers.ts';
import {autoTick, enroll, retryAuto} from '../../apps/server/src/auto.ts';
import {postingChanged} from '../../apps/server/src/target.ts';
import {saveAnswers} from '../../apps/server/src/forms.ts';
import {autoFixture, gh, SHA, type AutoFixture} from './auto-fixture.ts';

const AD = 'https://www.linkedin.com/jobs/view/data-engineer-at-acme-4447000333', MIN = 60000;
const count = (f: AutoFixture, table: string) => (f.db.prepare(`SELECT count(*) n FROM ${table}`).get() as any).n;
const claim = (f: AutoFixture, jobId: string, url: string, holder = 'tab-00000001') => f.post('/extension/claim', {jobId, url, holder});

test('an ad with a saved, matched employer link never starts, arms or presses; the proven posting does', async () => {
  const f = await autoFixture();
  try {
    const ad = await f.add('Acme ad', AD); f.store.event(ad, 'employer_link', {url: gh('acme'), how: 'found by the resolver: Greenhouse board acme'});
    for (const action of ['schedule', 'retry']) { const r = await f.act(ad, action); assert.equal(r.status, 409, action); assert.match(r.message, /^Apply yourself/); }
    // However it got into the queue (the old version's schedule, the old "employer form found" branch), it leaves it.
    enroll(f.store, ad, 'APPLY', f.clock.t);
    for (const [state, reason] of [['scheduled', null], ['waiting_resume', null], ['left_for_you', 'Apply yourself: this is a LinkedIn job page']]) {
      f.db.prepare('UPDATE auto_apply SET state=?,reason=?,due_at=1 WHERE job_id=?').run(state, reason, ad);
      assert.equal((await f.next()).none, true, state!); autoTick(f.store, f.clock.t);
      assert.equal(f.row(ad).state, 'left_for_you', state!); assert.match(f.row(ad).reason, /^Apply yourself/);
    }
    assert.equal(retryAuto(f.store, ad, f.clock.t), false, 'nor by answering its last question');
    assert.equal(f.row(ad).state, 'left_for_you');
    const shown = await f.get(`/jobs/${ad}/auto/run`);
    assert.deepEqual([shown.site.kind, shown.employer], ['blocked', gh('acme')], 'the saved page is only shown');
    const listed = (await f.get('/auto')).queue.find((q: any) => q.job_id === ad);
    assert.equal(listed.tested, false); assert.match(listed.blocked, /^Apply yourself/);
    assert.equal(count(f, 'auto_runs'), 0);

    // One the old version had already started: its page can't be armed, and what was armed then can't be pressed.
    const runId = randomUUID(), until = f.clock.t + 25 * MIN, run = {jobId: ad, url: gh('acme'), grant: 'g', runId};
    f.db.prepare("UPDATE auto_apply SET state='running',lease_until=? WHERE job_id=?").run(until, ad);
    f.db.prepare("INSERT INTO auto_runs (id,job_id,browser,started_at) VALUES (?,?,'chrome',?)").run(runId, ad, f.clock.t);
    f.db.prepare("INSERT INTO auto_grants (token,job_id,expires_at) VALUES ('g',?,?)").run(ad, until);
    f.db.prepare("INSERT INTO posting_claims VALUES ('k',?,?,'run',?)").run(ad, runId, until);
    const r = await f.ready(run);
    assert.deepEqual([r.ok, r.dispatchId, r.code, r.reviewAvailable], [false, undefined, 'identity_unknown', undefined]);
    assert.equal(count(f, 'auto_dispatches') + count(f, 'auto_packet_reviews'), 0);
    f.db.prepare("INSERT INTO auto_dispatches (id,job_id,url,packet_json,state,armed_at) VALUES ('d',?,?,'{}','pending',?)").run(ad, gh('acme'), f.clock.t);
    f.db.prepare("UPDATE auto_runs SET dispatch_id='d' WHERE id=?").run(runId);
    assert.equal((await f.press(run, 'd')).ok, false);
    f.db.prepare("UPDATE auto_dispatches SET state='aborted'").run(); f.db.prepare('DELETE FROM posting_claims').run();

    const own = await f.add('Beta', gh('beta')); await f.act(own, 'schedule');
    const good = await f.next(); assert.deepEqual([good.jobId, good.url], [own, gh('beta')]);
    assert.equal(f.run(good.runId).posting_key, 'greenhouse:beta:1');
    const a = await f.ready(good); assert.equal(a.ok, true, JSON.stringify(a));
    assert.equal((await f.press(good, a.dispatchId)).ok, true);
  } finally { await f.close(); }
});

test('a job on its own link ignores an unproven link saved later, everywhere', async () => {
  const f = await autoFixture();
  try {
    const id = await f.add('Acme', 'https://careers.acme.example/jobs/4455667'); f.store.event(id, 'employer_link', {url: gh('acme')});
    const run = await f.act(id, 'schedule').then(() => f.next());
    assert.deepEqual([run.url, run.grant], ['https://careers.acme.example/jobs/4455667', null], 'not the Greenhouse page, and no clearance for it');
    assert.equal((await f.ready(run, {url: gh('acme')})).code, 'identity_unknown');
    // A list of jobs, or a sign-in page, is never opened either.
    const list = await f.add('Listy', 'https://careers.listy.example/jobs');
    const r = await f.act(list, 'schedule'); assert.equal(r.status, 409); assert.match(r.message, /^Apply yourself:/);
  } finally { await f.close(); }
});

// An employer's own page is never cleared, with or without an id, on a trusted site, whatever an older extension adds.
test("an employer's own form is never reviewed or cleared; missing or stale proof isn't either", async () => {
  const f = await autoFixture();
  f.db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('trusted_sites',?)").run(JSON.stringify({'careers.acme.example': {at: 1, clean: 3}, 'jobs.beta.example': {at: 1, clean: 3}}));
  try {
    await f.restartServer();
    for (const url of ['https://careers.acme.example/jobs/data-engineer', 'https://jobs.beta.example/jobs/12345']) {
      const id = await f.add(new URL(url).hostname, url); f.clock.t += 6 * MIN; await f.act(id, 'schedule'); const run = await f.next(); assert.equal(run.jobId, id, JSON.stringify([run, f.row(id)]));
      const r = await f.ready(run, {path: 'x', tabId: 7, formSystem: 'greenhouse'}); assert.deepEqual([r.ok, r.dispatchId, r.code, r.reviewAvailable], [false, undefined, 'identity_unknown', undefined]);
      await f.report(run, 'left_for_you', {code: 'identity_unknown', submit: 'no'});
    }
    const id = await f.add('Beta', gh('beta')); await f.act(id, 'schedule'); f.clock.t += 6 * MIN; const run = await f.next();
    for (const b of [{fresh: false}, {fresh: undefined}, {formUrl: undefined}, {formUrl: 'https://careers.acme.example/jobs/1'}]) assert.equal((await f.ready(run, b)).code, 'identity_unknown', JSON.stringify(b));
    assert.equal(count(f, 'auto_packet_reviews') + count(f, 'auto_dispatches'), 0);
    assert.equal((await f.ready(run)).ok, true);
  } finally { await f.close(); }
});

test('the posting changing during a run refuses it, before arming and before the press', async () => {
  const to = gh('acme', 2);
  const move = (f: AutoFixture, id: string) => f.db.prepare("UPDATE job_versions SET normalized_json=json_set(json_remove(normalized_json,'$.provider'),'$.url',?) WHERE job_id=?").run(to, id);
  for (const when of ['before arming', 'before the press'] as const) {
    const f = await autoFixture();
    try {
      const id = await f.add('Acme', gh('acme')); await f.act(id, 'schedule'); const run = await f.next();
      const a = when === 'before the press' ? await f.ready(run) : null;
      move(f, id); assert.equal(postingChanged(f.store, id, gh('acme'), to).ok, !a, 'an application that may be sent keeps its approvals as they were');
      if (a) { const p = await f.press(run, a.dispatchId); assert.deepEqual([p.ok, p.code], [false, 'identity_conflict']); continue; }
      assert.deepEqual([(await f.ready(run)).code], ['identity_conflict'], 'the old page is now another posting');
      // Even with the new posting's page, its resume approved and an unexpired clearance, this run started on the old one.
      f.db.prepare('UPDATE artifacts SET approved_at=2').run(); f.db.prepare('UPDATE auto_grants SET expires_at=?').run(f.row(id).lease_until);
      const r = await f.ready(run, {url: to}); assert.deepEqual([r.ok, r.dispatchId, r.code], [false, undefined, 'identity_conflict']); assert.match(r.why[0], /changed during the run/);
    } finally { await f.close(); }
  }
});

test('an ad and its employer posting are never both in progress, unresolved or sent', async () => {
  const elsewhere = 'https://apply.acme.example/form'; // not a link of either job: only sameOpenings joins them
  const setup = async () => { const f = await autoFixture(), ad = await f.add('Acme', AD), own = await f.add('Acme', gh('acme'));
    f.store.event(ad, 'employer_candidate', {url: gh('acme'), title: 'Data Engineer'});
    const schedule = () => f.db.prepare("INSERT INTO auto_apply (job_id,verdict,state,due_at,created_at,updated_at) VALUES (?,'APPLY','scheduled',1,1,1) ON CONFLICT(job_id) DO UPDATE SET state='scheduled',due_at=1,reason=NULL").run(own);
    f.store.event(own, 'twin_ok', {}); return {f, ad, own, schedule}; };
  for (const url of [elsewhere, gh('acme')]) {
    const {f, ad, own, schedule} = await setup();
    try {
      assert.equal((await claim(f, ad, url)).ok, true); schedule();
      assert.equal((await f.next()).none, true, 'your Fill has the ad'); assert.equal(f.row(own).state, 'scheduled');
      assert.equal((await claim(f, own, gh('acme'), 'tab-00000002')).ok, false, 'nor a second Fill on the posting');
      f.clock.t += 3 * MIN; const run = await f.next(); assert.equal(run.jobId, own);
      assert.deepEqual([(await claim(f, ad, url)).ok, (await claim(f, ad, AD)).ok], [false, false], 'the run has the posting');
    } finally { await f.close(); }
  }
  for (const kind of ['unresolved', 'sent'] as const) {
    const {f, ad, own, schedule} = await setup();
    const mark = () => kind === 'sent' ? f.store.event(ad, 'submitted', {evidence: 'user_report'}) : f.db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('old',?,?,'unknown',1)").run(ad, elsewhere);
    const clear = () => { f.db.prepare("DELETE FROM job_events WHERE kind='submitted'").run(); f.db.prepare("DELETE FROM auto_dispatches WHERE id='old'").run(); };
    try {
      schedule(); mark(); assert.equal((await f.next()).none, true, kind);
      if (kind === 'unresolved') assert.equal((await claim(f, own, gh('acme'))).ok, false);
      clear(); schedule(); const run = await f.next(); assert.equal(run.jobId, own, kind);
      mark(); assert.equal((await f.ready(run)).code, 'already_applied', kind);
      clear(); const a = await f.ready(run); assert.equal(a.ok, true, JSON.stringify(a));
      mark(); const p = await f.press(run, a.dispatchId); assert.deepEqual([p.ok, p.code], [false, 'already_applied'], kind);
    } finally { await f.close(); }
  }
  // Apply again on the ad: its posting needs your own choice too.
  const {f, ad, own, schedule} = await setup();
  try { f.store.event(ad, 'reapply', {}); schedule(); assert.equal((await f.next()).none, true); assert.equal(f.row(own).state, 'left_for_you'); } finally { await f.close(); }
});

test('a company page for a Greenhouse job and its form are claimed as one; a frame on another board is refused', async () => {
  const f = await autoFixture();
  const page = 'https://careers.acme.example/job?gh_jid=8402093', frame = (board: string) => `https://job-boards.greenhouse.io/embed/job_app?for=${board}&token=8402093`;
  try {
    const id = await f.add('Acme', page), other = await f.add('Other', gh('other'));
    f.db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.provider',json(?)) WHERE job_id=?").run(JSON.stringify({board: 'acme', id: '8402093'}), id);
    await f.act(id, 'schedule'); const run = await f.next(); assert.equal(run.url, page);
    const bad = await f.ready(run, {url: page, formSystem: 'greenhouse', frameUrl: frame('evil')});
    assert.deepEqual([bad.ok, bad.code], [false, 'identity_conflict']);
    const a = await f.ready(run, {url: page, formSystem: 'greenhouse', frameUrl: frame('acme')}); assert.equal(a.ok, true, JSON.stringify(a));
    assert.equal((await claim(f, other, frame('acme'))).ok, false, 'another job on the form');
    assert.ok(f.db.prepare("SELECT 1 FROM posting_claims WHERE key LIKE 'greenhouse:@%'").get(), 'and the page it is in');
  } finally { await f.close(); }
});

test("a bare gh_jid page and the board's posting of that id are never both in progress, though neither proves the other", async () => {
  const f = await autoFixture();
  try {
    const page = await f.add('Acme', 'https://careers.acme.example/job?gh_jid=8402093'), board = await f.add('Acme board', gh('acme', 8402093));
    assert.equal((await claim(f, page, 'https://careers.acme.example/job?gh_jid=8402093')).ok, true);
    await f.act(board, 'schedule'); assert.equal((await f.next()).none, true);
    f.clock.t += 3 * MIN; const run = await f.next(); assert.equal(run.jobId, board);
    assert.equal((await f.ready(run, {url: 'https://careers.acme.example/job?gh_jid=8402093'})).ok, false);
  } finally { await f.close(); }
});

// SmartRecruiters' one-click form names its posting only once it's looked up, and that has to happen first.
const sr = (n: number) => `https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/0000000${n}-0000-4000-8000-000000000000`;
const SR = 'https://jobs.smartrecruiters.com/Acme/744000012345678-data-engineer';
test("a SmartRecruiters form is looked up before it's proven or claimed; a refused lookup isn't repeated", async () => {
  const asked: string[] = [], f = await autoFixture({mode: 'trial'}, async url => { asked.push(url); if (url.includes('00000002')) throw new Error('HTTP 429'); return {body: JSON.stringify({postingUrl: SR})}; });
  try {
    const id = await f.add('Acme', SR), other = await f.add('Other', gh('other')); await f.act(id, 'schedule'); const run = await f.next();
    assert.deepEqual([asked.length, (await claim(f, other, sr(1))).ok], [0, false], 'nothing looked up until needed, and then claimed as its posting');
    assert.equal((await f.ready(run, {url: sr(1)})).code, 'trial', 'proven'); assert.equal(asked.length, 1);
    for (let i = 0; i < 2; i++) assert.equal((await f.ready(run, {url: sr(2)})).code, 'identity_unknown');
    assert.equal(asked.length, 2, 'the refusal is respected');
  } finally { await f.close(); }
});
test('Off while a lookup waits still stops the run from starting', async () => {
  let off = async () => {};
  const f = await autoFixture({mode: 'trial'}, async () => { await off(); throw new Error('slow'); });
  try {
    const id = await f.add('Acme', sr(3)); await f.act(id, 'schedule'); assert.equal(f.row(id).state, 'scheduled');
    let looked = false; off = async () => { looked = true; await f.put({mode: 'off'}); };
    assert.deepEqual([(await f.next()).none, looked, count(f, 'auto_runs')], [true, true, 0]);
  } finally { await f.close(); }
});

test('a saved and standing "Yes" to the Ramp wording is refused as answer_conflict when you need sponsorship', async () => {
  useAuthorization('Yes', 'Yes');
  const label = 'Are you authorized to work in the U.S. without company sponsorship?', field = {id: 'q', label, value: 'Yes', options: ['Yes', 'No']};
  for (const saved of ['both', 'standing only', 'job only'] as const) {
    const f = await autoFixture();
    try {
      const id = await f.add('Ramp', gh('ramp')); await f.act(id, 'schedule'); const run = await f.next();
      if (saved !== 'standing only') saveAnswers(f.store, id, [{id: 'q', label, value: 'Yes'}]);
      if (saved !== 'job only') f.db.prepare("INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,'Yes',1)").run(norm(label), label);
      const r = await f.ready(run, {fields: [field]});
      assert.deepEqual([r.ok, r.dispatchId, r.code, r.codes], [false, undefined, 'answer_conflict', ['answer_conflict']], saved);
      assert.equal(f.run(run.runId).code, 'answer_conflict'); assert.equal(count(f, 'auto_dispatches'), 0);
      f.db.prepare('DELETE FROM auto_answers').run(); f.db.prepare('DELETE FROM job_answers').run();
      assert.equal((await f.ready(run, {fields: [{id: 'g', label: 'Gender', value: 'Male'}]})).code, 'approval_missing', 'one that is only not approved');
    } finally { await f.close(); }
  }
});
