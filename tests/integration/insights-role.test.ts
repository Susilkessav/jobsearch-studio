// F: replies and interviews by role, and the per-role rule from RULES.md "Measure": 30 cold applications in one role
// with no interview turn that role's clean fits into reach-out-first.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {COLD_LIMIT, coldInRole, funnel} from '../../apps/server/src/insights.ts';
import {triage} from '../../apps/server/src/studio.ts';

const JD = 'Requirements\nPython and SQL for data pipelines.\nAirflow orchestration and data quality checks.\nPython, SQL and Airflow daily.';

test('Insights groups applications by role; 30 cold in a role with no interview means reach out first', async () => {
  const db = database(':memory:'), store = new Store(db), dir = mkdtempSync(join(tmpdir(), 'role-'));
  try {
    const add = async (title: string, i: number) => {
      store.enqueue('import', 'manual', `r${i}`, {title, company: `Co${i}`, location: 'US', text: JD, url: `https://job-boards.greenhouse.io/co${i}/jobs/${i}`});
      await new Worker(store).run(store.claim('t')!);
      return store.jobs().find(j => j.company === `Co${i}`)!.id;
    };
    const de: string[] = [], fde: string[] = [];
    for (let i = 0; i < COLD_LIMIT; i++) de.push(await add('Data Engineer', i));
    for (let i = 0; i < 2; i++) fde.push(await add('Forward Deployed Engineer', 100 + i));
    for (const id of [...de, ...fde]) store.event(id, 'submitted', {evidence: 'user_report'});
    store.event(fde[0], 'status', {status: 'interviewing'});

    const f = funnel(store);
    assert.deepEqual([f.byRole.data_engineer.n, f.byRole.data_engineer.interview], [COLD_LIMIT, 0]);
    assert.deepEqual([f.byRole.fde.n, f.byRole.fde.interview], [2, 1]);
    assert.equal(coldInRole(store, 'data_engineer').stalled, true);
    assert.equal(coldInRole(store, 'fde').stalled, false, 'fewer than 30, and one interview');

    // A new clean data engineering fit goes referral-first; jd_fit alone says APPLY.
    const next = await add('Data Engineer', 999);
    const t: any = await triage(store, next, dir);
    assert.equal(t.verdict, 'APPLY-WITH-REFERRAL');
    assert.match(t.warnings.join(' '), /30 cold data engineer applications and no interview yet/);
    // One interview in the role lifts it.
    store.event(de[0], 'status', {status: 'interviewing'});
    assert.equal(((await triage(store, next, dir)) as any).verdict, 'APPLY');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});
