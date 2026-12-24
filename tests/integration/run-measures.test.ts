// The four measures of automatic applying (docs/UNIVERSAL-APPLYING.md §2, 2.5): by job, never by event. Refills, copies
// of one posting, unchecked forms, unknown submissions and your own reports are each counted as §2 says. Made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {autoFixture, gh} from './auto-fixture.ts';
import {runInsightRoutes, runMeasures} from '../../apps/server/src/run-insights.ts';

test('Every total has its jobs, each job once, and nothing unknown counts as good', async () => {
  const f = await autoFixture(), {db, store} = f, now = Date.now(), app = Fastify(); runInsightRoutes(app, store, () => now);
  const post = async (id: string, b: object) => { const r = await app.inject({method: 'POST', url: `/api/v1/jobs/${id}/field-review`, payload: b}); return {status: r.statusCode, ...(r.json() as any)}; };
  let n = 0;
  const run = (job: string, key: string | null, code: string, o: {codes?: string[]; stages?: object | null; submit?: string; dispatch?: string; detail?: string; ago?: number} = {}) => {
    const id = `run-${++n}`, at = now - (o.ago ?? 100 - n) * 60000; let d: string | null = null;
    if (o.dispatch) { d = `d-${n}`; db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES (?,?,'https://x.example',?,?)").run(d, job, o.dispatch, at); }
    db.prepare('INSERT INTO auto_runs (id,job_id,posting_key,browser,started_at,ended_at,code,reason,submit,dispatch_id,detail,codes_json,stages_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, job, key, 'chrome', at, at + 1, code, 'made up', o.submit || 'no', d, o.detail || null, JSON.stringify(o.codes || [code]), o.stages === null ? null : JSON.stringify(o.stages || {opened: 1, form: 2, filled: 3}));
  };
  const fill = (job: string, attempt: string, labels: string[]) => store.event(job, 'autofill', {attempt, url: gh('x'), summary: {requiredOpen: 0, fields: labels.map(label => ({id: label, label, required: true, status: 'filled', state: 'ok'}))}});
  try {
    const ids: string[] = [];
    for (const [company, board] of [['Alpha', 'a'], ['Beta', 'b'], ['Beta', 'b2'], ['Gamma', 'c'], ['Delta', 'd'], ['Epsilon', 'e'], ['Old', 'o']]) ids.push(await f.add(company, gh(board)));
    const [a, b, copy, c, d, e, old] = ids;
    // Alpha: first stopped on a question (and a wall), filled again clean, then sent and confirmed. One job, first result kept.
    run(a, 'greenhouse:alpha:1', 'question_open', {codes: ['question_open', 'wall', 'trial']}); run(a, 'greenhouse:alpha:1', 'site_untrusted'); run(a, 'greenhouse:alpha:1', 'confirmed', {submit: 'yes', dispatch: 'confirmed'});
    // Beta and its copy are one posting: no form the first time, reached on the copy; Submit may have been pressed.
    run(b, 'greenhouse:beta:1', 'form_not_found', {stages: {opened: 1}}); run(copy, 'greenhouse:beta:1', 'submit_unknown', {submit: 'maybe', dispatch: 'unknown', detail: 'tab_lost'});
    run(c, 'ashby:gamma:1', 'submit_unknown', {submit: 'yes', dispatch: 'reported'}); // your own report
    run(d, 'ashby:delta:1', 'identity_conflict'); // a form, but another job's
    run(e, 'ashby:epsilon:1', 'approval_missing'); // only a step the rules leave to you
    run(old, null, 'question_open', {stages: null, ago: 200}); // from before stages were kept
    fill(a, 'f1', ['Email', 'City']); fill(e, 'f2', ['Email', 'City']);

    const m = runMeasures(store, now), all = m.all;
    assert.deepEqual([all.jobs, all.employers], [[old, a, b, c, d, e], 6]);
    assert.deepEqual(all.reached, {first: {yes: [a, c, e], no: [b, d], unknown: [old]}, final: {yes: [a, b, c, e], no: [d], unknown: [old]}});
    assert.deepEqual(all.needed.first, {question_open: [old, a], form_not_found: [b], identity_conflict: [d]});
    assert.deepEqual(all.needed.every, {question_open: [old, a], wall: [a], form_not_found: [b], identity_conflict: [d]});
    assert.deepEqual(all.needed.rule, {trial: [a], site_untrusted: [a], approval_missing: [e]}); assert.deepEqual(all.needed.details, {tab_lost: [b]});
    assert.deepEqual(all.sent, {confirmed: [a], reported: [c], unknown: [b], notSent: [], yours: []}, 'an unknown one stays in the total; your report is apart');
    assert.deepEqual(all.check, {correct: [], wrong: [], unchecked: [a, b, c, d, e]}, 'nothing left open is not "correct"');
    assert.deepEqual(m.sites.map(s => [s.site, s.jobs.length]), [['Greenhouse', 2], ['Ashby', 3], ['unknown', 1]].sort((x, y) => (y[1] as number) - (x[1] as number)));
    for (const s of [all, ...m.sites]) for (const id of [s.jobs, ...[s.reached.first, s.reached.final, s.check, s.needed.first, s.needed.every, s.needed.rule, s.sent].flatMap(x => Object.values(x))].flat()) assert.ok(m.names[id].company, id);
    assert.deepEqual(m.next20.jobs.map(j => j.id), [a, b, c, d, e], 'in order, from when details were kept, stops included');
    assert.equal(m.next20.employers, 5);

    // Your first check stands. It is about the Fill you were shown, and keeps names only.
    assert.equal((await post(a, {attempt: 'other', wrong: []})).status, 409); assert.equal((await post(a, {attempt: 'f1', wrong: [7]})).status, 409);
    assert.deepEqual((await post(a, {attempt: 'f1', wrong: [1]})).review.wrong, ['City']);
    fill(a, 'f3', ['Email', 'City']); assert.equal((await post(a, {attempt: 'f3', wrong: []})).status, 409, 'a later clean Fill does not change it');
    assert.deepEqual((await post(e, {attempt: 'f2', wrong: []})).review.wrong, []);
    const after = runMeasures(store, now).all.check; assert.deepEqual([after.correct, after.wrong, after.unchecked], [[e], [a], [b, c, d]]);
  } finally { await app.close(); await f.close(); }
});
