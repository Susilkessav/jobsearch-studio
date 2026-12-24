// The best-fits trial (docs/SEND-FEWER.md): the Deck's own jobs, narrowed to a high fit, recent, one per company
// and none at a company at its limit; a job counts only after Apply; Reports sets them apart from everything else.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {funnel} from '../../apps/server/src/insights.ts';

test('best fits: who is on the list, what counts as a pick, and the comparison', async () => {
  const db = database(':memory:'), store = new Store(db), DAY = 86400000, ids: Record<string, string> = {};
  const add = async (key: string, company: string, title: string, fit: number, verdict = 'APPLY') => {
    const known = new Set(store.jobs().map(j => j.id));
    store.enqueue('import', 'manual', key, {title, company, location: 'Boston, MA, US', text: `${title}\nRequirements\nExperience with Python and SQL for the ${key} team.\n0-2 years of experience.`});
    await new Worker(store).run(store.claim('t')!);
    ids[key] = store.jobs().find(j => !known.has(j.id))!.id;
    store.event(ids[key], 'triage', {verdict, priority: `HIGH (${fit}/100)`});
  };
  await add('good', 'Acme', 'Data Engineer', 80); await add('second', 'Acme', 'Analytics Engineer', 75); await add('top', 'Bolt', 'Data Engineer', 95, 'APPLY-WITH-REFERRAL');
  await add('low', 'Cargo', 'Data Engineer', 69); await add('old', 'Delta', 'Data Engineer', 90); await add('skip', 'Echo', 'Data Engineer', 90, 'SKIP');
  await add('full', 'Foxtrot', 'Data Engineer', 90); await add('sent1', 'Foxtrot', 'Software Engineer', 50); await add('sent2', 'Foxtrot', 'Backend Engineer', 50);
  db.prepare('UPDATE jobs SET first_seen_at=? WHERE id=?').run(Date.now() - 15 * DAY, ids.old);
  for (const k of ['sent1', 'sent2']) store.event(ids[k], 'submitted', {evidence: 'user_report'});
  const app = await createApp(store);
  const dealt = async () => (await app.inject({url: '/api/v1/deck?n=10&where=us&best=1'})).json().cards.map((c: any) => c.id);
  const best = (id: string) => app.inject({method: 'POST', url: `/api/v1/deck/${id}`, payload: {action: 'best'}});
  const said = async () => (await app.inject({url: '/api/v1/deck/progress'})).json().best;
  try {
    assert.deepEqual(await dealt(), [ids.top, ids.good], 'best fit first; the low, old, skipped, second at Acme and over-the-limit ones are out');
    assert.deepEqual(funnel(store).byTrial, {}, 'no trial, no comparison');
    // Studio prepared it by itself, before you saw it, and its resume was approved: still yours to pick, and picking it
    // drafts nothing new and leaves the approval alone. One about to go out isn't dealt.
    store.event(ids.top, 'prepare_queued', {}); store.event(ids.top, 'resume_drafted', {});
    db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('r',?,'p','t','f','manual','{}','x',1,1)").run(ids.top);
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','left_for_you',1,1),(?,'APPLY','scheduled',1,1)").run(ids.top, ids.good);
    assert.deepEqual(await dealt(), [ids.top, ids.second], 'prepared by Studio stays; the scheduled one goes, and the next best at Acme takes its place');
    assert.equal((await best(ids.top)).json().status, 'approved'); await best(ids.top);
    assert.equal(db.prepare("SELECT 1 FROM tasks WHERE kind='tailor' AND entity_id=?").get(ids.top), undefined, 'no second draft');
    assert.ok(db.prepare("SELECT 1 FROM artifacts WHERE id='r' AND approved_at IS NOT NULL").get());
    assert.deepEqual(await dealt(), [ids.second], 'a pick leaves the list');
    const {taken, ...week} = await said();
    assert.deepEqual(week, {picked: 1, goal: 10, noNote: [{id: ids.top, company: 'Bolt'}]}, 'pressed twice, counted once'); assert.ok(taken.includes(ids.top));
    db.prepare("INSERT INTO messages (id,job_id,channel,direction,state,body,created_at,sent_at) VALUES ('m',?,'linkedin','out','sent','x',1,1)").run(ids.top);
    assert.deepEqual((await said()).noNote, []);
    // Submitted a moment later, so "before the trial" and "since" can't share a millisecond.
    db.prepare("UPDATE job_events SET created_at=created_at-1000 WHERE kind='submitted'").run();
    store.event(ids.top, 'submitted', {evidence: 'user_report'}); store.event(ids.good, 'submitted', {evidence: 'user_report'});
    const t = funnel(store, Date.now() + 1000).byTrial as Record<string, {n: number}>;
    assert.deepEqual(Object.fromEntries(Object.entries(t).map(([k, g]) => [k, g.n])), {'sent before the trial': 2, 'best fits': 1, 'everything else since it began': 1});
  } finally { await app.close(); db.close(); }
});
