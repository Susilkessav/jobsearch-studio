// Running day to day (docs/UNIVERSAL-APPLYING.md phase 9): what holds jobs back, why lane C picks what it does, and what a
// day's runs left to look at. And a filled answer you mark wrong pauses automatic Submit there; a missing one doesn't.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import Fastify from 'fastify';
import {autoFixture, gh} from './auto-fixture.ts';
import {daily, flow} from '../../apps/server/src/flow.ts';
import {laneCandidates} from '../../apps/server/src/lanes.ts';
import {pausedSites} from '../../apps/server/src/auto.ts';
import {ROOT} from '../../apps/server/src/studio.ts';
import {runInsightRoutes} from '../../apps/server/src/run-insights.ts';

const DAY = 86400000;
test('each open job is held by what is really in its way, and lane C says why', async () => {
  const f = await autoFixture(), {db, store} = f, now = Date.now();
  try {
    const add = async (company: string, url: string, verdict = 'APPLY', fit = 80) => { const id = await f.add(company, url); store.event(id, 'triage', {verdict, priority: `HIGH (${fit}/100)`}); return id; };
    const ok = await add('Alpha', gh('a')), ad = await add('Beta', 'https://www.linkedin.com/jobs/view/4447000111'), slow = await add('Gamma', 'https://careers.gamma.example/jobs/77'),
      friend = await add('Delta', gh('d'), 'APPLY-WITH-REFERRAL'), low = await add('Epsilon', gh('e'), 'APPLY', 40), out = await add('Zeta', gh('z'));
    db.prepare('DELETE FROM auto_apply').run(); db.prepare('DELETE FROM artifacts').run();
    const approve = (id: string) => db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES (?,?,'p','t','f','manual','{}','x',?,?)").run(`art-${id}`, id, now, now);
    const queue = (id: string, state: string, reason: string | null = null) => db.prepare("INSERT INTO auto_apply (job_id,verdict,state,reason,created_at,updated_at) VALUES (?,'APPLY',?,?,?,?)").run(id, state, reason, now, now);
    for (const id of [ok, ad, slow]) approve(id);
    queue(friend, 'left_for_you', '2 required questions are still empty; auto-apply is in trial mode'); queue(out, 'removed', 'you took it out');
    let r = flow(store, now); const held = (key: string) => r.holds.find(h => h.key === key);
    assert.equal(r.open, 5, 'the one you took out is not held back');
    assert.deepEqual(r.clear.ids, [ok]);
    assert.deepEqual([held('form')?.ids, held('form')?.only], [[ad], 1]);
    assert.deepEqual([held('site')?.ids.includes(slow), held('questions')?.ids], [true, [friend]]);
    assert.deepEqual(new Set(held('resume')?.ids), new Set([friend, low]));
    // A draft to approve is not the same as none written (472 said "approve its draft", 122 had one).
    const draft = mkdtempSync(join(tmpdir(), 'studio-flow-'));
    try {
      for (const name of ['main.tex', 'main.pdf']) writeFileSync(join(draft, name), 'draft');
      store.event(low, 'resume_drafted', {ok: true, dir: relative(ROOT, draft)});
      const both = flow(store, now).holds;
      assert.deepEqual(['resume', 'approve'].map(k => both.find(h => h.key === k)?.ids), [[friend], [low]]);
    } finally { rmSync(draft, {recursive: true}); }
    assert.equal(held('stopped'), undefined, 'trial mode is how the run was set up, not a stop');
    assert.deepEqual([r.lane.picked, r.lane.why.referral, r.lane.why.fit, r.lane.byStudio.jobs], [laneCandidates(store, now).length, 1, 1, 0]);
    // Queued by Studio alone: decision 9's count. Once you schedule it, it's yours.
    queue(ok, 'waiting_resume'); r = flow(store, now);
    assert.deepEqual([r.lane.picked, r.lane.byStudio.ids], [0, [ok]]);
    store.event(ok, 'auto_scheduled', {at: now}); assert.equal(flow(store, now).lane.byStudio.jobs, 0);
  } finally { await f.close(); }
});

test('the daily check shows what is new, and only that', async () => {
  const f = await autoFixture(), {db, store} = f, now = Date.now();
  try {
    const [a, b] = [await f.add('Alpha', gh('a')), await f.add('Beta', gh('b'))]; let n = 0;
    const run = (job: string, code: string | null, ago: number, detail: string | null = null) => db.prepare(`INSERT INTO auto_runs (id,job_id,posting_key,browser,started_at,ended_at,code,reason,submit,detail) VALUES (?,?,'greenhouse:x:1','chrome',?,?,?,?,?,?)`)
      .run(`r${++n}`, job, now - ago, code && now - ago + 1, code, code && 'made up', code && 'no', detail);
    run(a, 'question_open', 5 * DAY); run(a, 'question_open', 1000); run(a, 'trial', 1000); // seen before, and a rule of yours
    assert.deepEqual(daily(store, now).items, []);
    run(b, 'wall', 1000, 'captcha'); run(b, null, 2 * 3600000);
    db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('d1',?,?,'reported',?)").run(a, gh('a'), now - 3 * DAY);
    const d = daily(store, now);
    assert.deepEqual(d.items.map(i => [i.key, i.ids]), [['stuck', [b]], ['cause:Greenhouse: captcha', [b]], ['unconfirmed', [a]]]);
    assert.ok(d.items.every(i => i.ids.every(id => d.names[id].company)));
  } finally { await f.close(); }
});

test('a filled answer you mark wrong pauses that site; an empty one does not', async () => {
  const f = await autoFixture(), {store} = f, app = Fastify(); runInsightRoutes(app, store);
  try {
    const fill = (job: string) => store.event(job, 'autofill', {attempt: 'x', url: gh('x'), summary: {requiredOpen: 1, fields: [{id: '1', label: 'City', required: true, status: 'filled', state: 'ok'}, {id: '2', label: 'Phone', required: true, status: 'failed', state: 'empty'}]}});
    const check = async (company: string, wrong: number[]) => { const id = await f.add(company, gh(company)); fill(id); return (await app.inject({method: 'POST', url: `/api/v1/jobs/${id}/field-review`, payload: {attempt: 'x', wrong}})).json() as any; };
    assert.equal((await check('alpha', [1])).paused, null); assert.deepEqual(pausedSites(store), []);
    assert.equal((await check('beta', [0])).paused, 'Greenhouse');
    assert.match(pausedSites(store)[0].why, /marked an answer wrong \(City\)/);
  } finally { await app.close(); await f.close(); }
});
