import {approveFixtureResume} from './approved-artifact.ts';
// Steady applying phase 7 (docs/archive/STEADY-APPLYING.md; the owner's decisions 1–2 in AGENTS.md): lane C picks by
// rule (posted 48 hours or less, APPLY, fit 60+, a site that submits by itself; not saved, not started), drafts it
// Truthful, approves the resume by rule only when every bullet is in your approved wording, and Auto-apply schedules it
// at 6 PM, where it waits on the list you can remove it from.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoTick, laneSend} from '../../apps/server/src/auto.ts';
import {laneCandidates, laneList, laneRoutes, laneTick} from '../../apps/server/src/lanes.ts';
import {ROOT} from '../../apps/server/src/studio.ts';

test('lane C: the rule, Truthful drafts, a reworded bullet held for you, and 6 PM on the list', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(), now = Date.now(), dir = `data/test-lanes-${process.pid}`;
  laneRoutes(app, store);
  const add = async (company: string, url: string, verdict = 'APPLY', fit = 70) => {
    store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python and SQL.'});
    await new Worker(store).run(store.claim('t')!); const id = store.jobs().find(j => j.company === company)!.id;
    db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.url',?) WHERE job_id=?").run(url, id);
    store.event(id, 'triage', {verdict, priority: `HIGH (${fit}/100)`}); return id;
  };
  const gh = (n: string) => `https://job-boards.greenhouse.io/${n}/jobs/1`;
  try {
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('auto_mode','\"on\"')").run();
    const fresh = await add('Fresh', gh('fresh')), old = await add('Old', gh('old')), low = await add('Low', gh('low'), 'APPLY', 50);
    const referral = await add('Referral', gh('referral'), 'APPLY-WITH-REFERRAL'), ashby = await add('Ashby', 'https://jobs.ashbyhq.com/a/0a1b2c3d-0000-4000-8000-000000000001');
    const saved = await add('Saved', gh('saved')); store.userState(saved, 'saved', (store.job(saved) as any).userRevision);
    db.prepare('UPDATE jobs SET first_seen_at=? WHERE id=?').run(now - 72 * 3600000, old);
    assert.deepEqual(laneCandidates(store, now), [fresh], 'fresh, APPLY, fit 60+, a site that submits by itself; not saved (lane A)');
    void low; void referral; void ashby;

    const r = await laneTick(app, store, now);
    assert.deepEqual(r, {picked: 1, approved: 0});
    assert.equal((db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(fresh) as any).state, 'waiting_resume');
    assert.ok(db.prepare("SELECT 1 FROM tasks WHERE kind='tailor' AND entity_id=?").get(fresh), 'a resume is being drafted');
    assert.equal(JSON.parse((db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='resume_mode' ORDER BY rowid DESC").get(fresh) as any).d).mode, 'truthful');
    assert.deepEqual(laneCandidates(store, now), [], 'picked once');
    db.prepare("UPDATE tasks SET state='cancelled' WHERE kind='tailor'").run(); // no model here: the draft is written by hand below

    // A Truthful draft with a bullet not in your approved wording waits for you, never approved by rule.
    mkdirSync(join(ROOT, dir), {recursive: true}); writeFileSync(join(ROOT, dir, 'main.tex'), '\\item Rewrote everything in Rust overnight. % f:ledgerlift.tools\n');
    writeFileSync(join(ROOT, dir, 'main.pdf'), '%PDF fixture');
    store.event(fresh, 'resume_drafted', {dir, mode: 'truthful', ok: true, fails: []});
    assert.deepEqual(await laneTick(app, store, now), {picked: 0, approved: 0});
    assert.match(laneList(store)[0].say, /waits for you: a bullet is not in your approved wording/);

    // Once approved (by rule or by you), Auto-apply schedules it for the send time, on the list.
    approveFixtureResume(store, fresh); autoTick(store, now);
    const q = db.prepare('SELECT state, due_at FROM auto_apply WHERE job_id=?').get(fresh) as any;
    assert.deepEqual([q.state, q.due_at], ['scheduled', laneSend(now)]);
    assert.match(laneList(store)[0].say, /^goes [A-Z][a-z]{2} \d+, \d+:00 PM$/);
    const l = (await app.inject({url: '/api/v1/lanes'})).json(); assert.equal(l.on, true); assert.equal(l.jobs.length, 1);

    // Off: nothing more is picked.
    await app.inject({method: 'PUT', url: '/api/v1/lanes', payload: {on: false}});
    const another = await add('Another', gh('another'));
    assert.deepEqual(await laneTick(app, store, now), {picked: 0, approved: 0}); void another;
  } finally { rmSync(join(ROOT, dir), {recursive: true, force: true}); await app.close(); db.close(); }
});
