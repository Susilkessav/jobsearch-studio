// Re-triage after the skill dictionary or facts change (ops/retriage.ts): every open job gets a fresh verdict
// and priority, and nothing else is queued (no resume draft, form read or answer drafts), unlike a normal triage with
// Prepare on. A job that is APPLY joins the Auto-apply queue as usual; dismissed and submitted jobs are left alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {triage} from '../../apps/server/src/studio.ts';
import {openJobs, retriage} from '../../ops/retriage.ts';

const JD = 'Requirements\nPython and SQL for data pipelines.\nAirflow orchestration and data quality checks.\nPython, SQL and Airflow daily.';

test('retriage scores open jobs again without queueing drafts', async () => {
  const db = database(':memory:'), store = new Store(db), dir = mkdtempSync(join(tmpdir(), 'retriage-'));
  try {
    const add = async (i: number) => {
      store.enqueue('import', 'manual', `r${i}`, {title: 'Data Engineer', company: `Co${i}`, location: 'US', text: JD, url: `https://job-boards.greenhouse.io/co${i}/jobs/${i}`});
      await new Worker(store).run(store.claim('t')!);
      const id = store.jobs().find(j => j.company === `Co${i}`)!.id; store.event(id, 'triage', {verdict: 'SKIP', priority: 'LOW (10/100)'}); return id;
    };
    const [open, gone, sent] = [await add(1), await add(2), await add(3)];
    db.prepare("UPDATE job_user_state SET state='dismissed' WHERE job_id=?").run(gone);
    store.event(sent, 'submitted', {evidence: 'user_report'});
    assert.deepEqual(openJobs(store).map(j => j.id), [open]);
    const tailors = () => (db.prepare("SELECT count(*) n FROM tasks WHERE kind='tailor'").get() as any).n;
    const r = await retriage(store, {data: dir, log: () => {}});
    assert.equal(r.changed.length, 1); assert.match(r.changed[0].now, /^APPLY/);
    assert.equal(tailors(), 0, 'no resume draft queued');
    assert.ok(db.prepare('SELECT 1 FROM auto_apply WHERE job_id=?').get(open), 'an APPLY job joins the queue, where it waits for a resume you approve');
    // The queue follows the new verdict, preserving unrelated holds and owner removals.
    const q = db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,?,?,1,1) ON CONFLICT(job_id) DO UPDATE SET verdict=excluded.verdict, state=excluded.state");
    const [ref, skip, up] = [await add(4), await add(5), await add(6)];
    q.run(ref, 'APPLY', 'scheduled'); q.run(skip, 'APPLY', 'waiting_resume'); q.run(up, 'APPLY-WITH-REFERRAL', 'waiting_outreach');
    const verdicts: Record<string, string> = {[ref]: 'APPLY-WITH-REFERRAL', [skip]: 'SKIP', [up]: 'APPLY'};
    const stub = async () => { for (const [id, v] of Object.entries(verdicts)) store.event(id, 'triage', {verdict: v, priority: 'MEDIUM (50/100)'}); };
    const r2 = await retriage(store, {data: dir, log: () => {}, triageFn: stub});
    const row = (id: string) => db.prepare('SELECT verdict, state FROM auto_apply WHERE job_id=?').get(id) as any;
    assert.deepEqual(row(ref), {verdict: 'APPLY-WITH-REFERRAL', state: 'scheduled'}, 'Dec 7: no outreach wait');
    assert.equal(row(skip).state, 'left_for_you');
    assert.deepEqual(row(up), {verdict: 'APPLY', state: 'waiting_resume'}, 'an obsolete referral wait clears');
    assert.deepEqual([r2.referral, r2.removed], [[ref], [skip]]);
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('prepare','\"ask\"')").run();
    db.prepare("UPDATE auto_apply SET verdict='APPLY-WITH-REFERRAL',state='waiting_outreach' WHERE job_id=?").run(open);
    const fresh = await triage(store, open, dir);
    assert.equal(row(open).verdict, fresh.verdict, 'ask mode still updates applications already in the queue');
    assert.equal(tailors(), 0);
    db.prepare("UPDATE app_settings SET value_json='\"auto\"' WHERE key='prepare'").run();
    await triage(store, open, dir);
    assert.equal(tailors(), 1, 'a normal triage with Prepare on does queue one');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});
