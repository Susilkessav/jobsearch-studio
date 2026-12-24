// One claim per posting (1.7, docs/UNIVERSAL-APPLYING.md): an automatic run and a Fill you press never work on the same
// posting at once, under any of its listings (one employer: its form may have been sent from another tab). The claim is
// checked again before arming and before the press; an armed run keeps it until its submission is resolved. No copy of
// the posting may have a sent or unresolved application.
import test from 'node:test';
import assert from 'node:assert/strict';
import {autoTick} from '../../apps/server/src/auto.ts';
import {closeOpenRuns} from '../../apps/server/src/auto-dispatch.ts';
import {autoFixture, gh, type AutoFixture} from './auto-fixture.ts';

const MIN = 60000, FORM = 'https://job-boards.greenhouse.io/embed/job_app?for=ramp&token=7';
const claim = (f: AutoFixture, jobId: string, url: string, holder: string) => f.post('/extension/claim', {jobId, url, holder});
const release = (f: AutoFixture, holder: string) => f.post('/extension/claim/release', {holder});
const claims = (f: AutoFixture) => f.db.prepare('SELECT job_id, holder, kind FROM posting_claims ORDER BY holder').all() as any[];
// One posting under three listings: the employer's own, an ad that leads to it, and a duplicate merged into the first.
async function ramp(f: AutoFixture) {
  const own = await f.add('Ramp', gh('ramp', 7));
  const ad = await f.add('Ramp ad', 'https://www.linkedin.com/jobs/view/ramp-1'); f.store.event(ad, 'employer_link', {url: FORM});
  const copy = await f.add('Ramp copy', 'https://careers.ramp.example/jobs/7'); f.db.prepare('UPDATE jobs SET merged_into_id=? WHERE id=?').run(own, copy);
  return {own, ad, copy};
}

test('a run holds the posting from the moment it is handed out: no pressed Fill can start on any copy', async () => {
  const f = await autoFixture();
  try {
    const {own, ad} = await ramp(f), other = await f.add('Beta', gh('beta'));
    await f.act(own, 'schedule'); const run = await f.next(); assert.equal(run.jobId, own);
    assert.deepEqual(claims(f), [{job_id: own, holder: run.runId, kind: 'run'}]);
    for (const [job, url] of [[own, gh('ramp', 7)], [own, 'https://sign-in.example/login'], [ad, FORM], [other, FORM]]) {
      const c = await claim(f, job, url, 'tab-00000001');
      assert.deepEqual([c.status, c.ok, c.code], [200, false, 'already_claimed'], url); assert.match(c.why, /Auto-apply/);
    }
    assert.equal((await claim(f, other, gh('beta'), 'tab-00000001')).ok, true, 'another posting is free');
    // The run page's own claim call: it holds it already, and can't make it shorter or longer.
    assert.deepEqual(await claim(f, own, run.url, run.runId), {status: 200, ok: true, until: f.run(run.runId).started_at + 25 * MIN});
    // Nobody else can let it go; the run's end does.
    await release(f, 'tab-00000002'); assert.equal((await claim(f, own, run.url, 'tab-00000002')).ok, false);
    await f.report(run, 'left_for_you', {code: 'question_open', reason: 'x'});
    assert.equal((await claim(f, own, run.url, 'tab-00000002')).ok, true);
  } finally { await f.close(); }
});

test('a pressed Fill holds it for 3 minutes, renewed by that tab only: no run starts, and no other tab', async () => {
  const f = await autoFixture();
  try {
    const {own, ad} = await ramp(f), beta = await f.add('Beta', gh('beta'));
    const c = await claim(f, ad, FORM, 'tab-00000001'); assert.deepEqual([c.ok, c.until], [true, f.clock.t + 3 * MIN]);
    assert.equal((await claim(f, own, gh('ramp', 7), 'tab-00000002')).ok, false, 'two tabs: the first has it');
    await f.act(own, 'schedule'); await f.act(beta, 'schedule');
    assert.equal((await f.next()).jobId, beta, 'the run goes to another job');
    assert.equal((await f.next()).none, true); assert.equal(f.row(own).state, 'scheduled', 'and this one waits its turn');
    f.clock.t += 2 * MIN; assert.deepEqual((await claim(f, ad, `${FORM}&step=2`, 'tab-00000001')).until, f.clock.t + 3 * MIN, 'renewed, on its next page too');
    assert.ok(claims(f).filter(x => x.kind === 'fill').every(x => x.holder === 'tab-00000001'), 'the ad and the page it is on, both its own');
    f.clock.t += 2 * MIN; assert.equal((await f.next()).none, true, 'still held after the first 3 minutes');
    f.clock.t += MIN; const run = await f.next(); assert.equal(run.jobId, own, 'expired: the run takes it');
    assert.equal((await claim(f, ad, FORM, 'tab-00000001')).ok, false, 'and the tab can\'t renew what it lost');
    await release(f, 'tab-00000001'); assert.ok(claims(f).some(x => x.holder === run.runId), 'or release it');
    await f.report(run, 'left_for_you'); await claim(f, ad, FORM, 'tab-00000001'); await release(f, 'tab-00000001');
    assert.equal((await claim(f, own, FORM, 'tab-00000003')).ok, true, 'released by its holder');
  } finally { await f.close(); }
});

test('the claim is checked again before arming and before the press', async () => {
  const f = await autoFixture();
  const take = (run: any) => f.db.prepare("UPDATE posting_claims SET holder='someone else' WHERE holder=?").run(run.runId);
  const giveBack = (run: any) => f.db.prepare("UPDATE posting_claims SET holder=? WHERE holder='someone else'").run(run.runId);
  try {
    const {own} = await ramp(f); await f.act(own, 'schedule'); const run = await f.next();
    take(run); let r = await f.ready(run); assert.deepEqual([r.ok, r.code, r.dispatchId], [false, 'already_claimed', undefined]);
    giveBack(run); r = await f.ready(run); assert.equal(r.ok, true, JSON.stringify(r));
    take(run); const p = await f.press(run, r.dispatchId); assert.deepEqual([p.ok, p.code], [false, 'already_claimed']);
  } finally { await f.close(); }
});

test('an armed run keeps the posting past its time, through a restart, until its submission is resolved', async () => {
  const f = await autoFixture();
  try {
    for (const how of ['confirmed', 'not sent', 'aborted'] as const) {
      const company = how.replace(' ', ''), id = await f.add(company, gh(company)); await f.act(id, 'schedule');
      const run = await f.next(), a = await f.ready(run); assert.equal(a.ok, true, JSON.stringify(a));
      if (how === 'aborted') await f.report(run, 'aborted', {dispatchId: a.dispatchId, submit: 'no', code: 'page_invalid', reason: 'x'});
      else {
        assert.deepEqual(await release(f, run.runId), {status: 200, ok: false}, 'its own release waits too');
        f.clock.t += 60 * MIN; autoTick(f.store, f.clock.t); await f.restartServer(); closeOpenRuns(f.store, f.clock.t);
        await claim(f, await f.add(`Other ${company}`, gh(`other${company}`)), gh(`other${company}`), 'tab-00000009'); // clears what has expired
        const c = await claim(f, id, run.url, 'tab-00000001'); assert.equal(c.ok, false); assert.match(c.why, /check the employer/i);
        if (how === 'confirmed') assert.equal((await f.receipt(id, a)).status, 200);
        else await f.post(`/jobs/${id}/auto/not-submitted`, {dispatchId: a.dispatchId}, {});
      }
      assert.equal((await claim(f, id, run.url, 'tab-00000001')).ok, true, how);
      f.clock.t += 6 * MIN;
    }
  } finally { await f.close(); }
});

test('a copy sent or unresolved stops the run, before it starts, before arming and before the press', async () => {
  for (const which of ['ad', 'copy'] as const) for (const kind of ['submitted', 'unknown'] as const) {
    const f = await autoFixture();
    const say = `${which} ${kind}`;
    const mark = (id: string) => kind === 'submitted' ? f.store.event(id, 'submitted', {evidence: 'user_report'})
      : f.db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('old',?,?,'unknown',1)").run(id, FORM);
    const clear = () => { f.db.prepare("DELETE FROM job_events WHERE kind='submitted'").run(); f.db.prepare("DELETE FROM auto_dispatches WHERE id='old'").run(); };
    try {
      const jobs = await ramp(f), {own} = jobs; await f.act(own, 'schedule');
      mark(jobs[which]); assert.equal((await f.next()).none, true, say);
      if (kind === 'unknown') assert.equal((await claim(f, own, FORM, 'tab-00000001')).ok, false, `${say}: nor a pressed Fill`);
      clear(); if (f.row(own).state !== 'scheduled') await f.act(own, 'schedule');
      const run = await f.next(); assert.equal(run.jobId, own, say);
      mark(jobs[which]); let r = await f.ready(run); assert.deepEqual([r.ok, r.code], [false, 'already_applied'], say);
      clear(); r = await f.ready(run); assert.equal(r.ok, true, JSON.stringify(r));
      mark(jobs[which]); const p = await f.press(run, r.dispatchId); assert.deepEqual([p.ok, p.code], [false, 'already_applied'], say);
    } finally { await f.close(); }
  }
});

test('claims are only for the extension, and only for a job on record', async () => {
  const f = await autoFixture();
  try {
    const id = await f.add('Acme', gh('acme')), b = {jobId: id, url: gh('acme'), holder: 'tab-00000001'};
    assert.equal((await f.post('/extension/claim', b, {})).status, 403);
    assert.equal((await f.post('/extension/claim/release', {holder: 'tab-00000001'}, {})).status, 403);
    assert.equal((await claim(f, 'nope', gh('acme'), 'tab-00000001')).status, 404);
    assert.equal((await claim(f, id, gh('acme'), '')).status, 400);
    // Two claims at the same moment: one wins.
    const both = await Promise.all([claim(f, id, gh('acme'), 'tab-00000001'), claim(f, id, gh('acme'), 'tab-00000002')]);
    assert.deepEqual(both.map(x => x.ok).sort(), [false, true]);
  } finally { await f.close(); }
});
