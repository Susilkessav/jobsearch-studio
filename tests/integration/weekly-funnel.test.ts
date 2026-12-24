// Weekly funnel: each stage counts in the week it happened, and per source counts the jobs that source brought in.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {weekly} from '../../apps/server/src/insights.ts';

test('weekly funnel counts each stage in its week and by source', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    for (const [i, title] of ['Data Engineer', 'Sales Manager'].entries()) {
      store.enqueue('import', 'manual', `wf-${i}`, {title, company: `Co${i}`, location: 'Boston, MA', text: 'Python and SQL. 0-2 years of experience.'});
      await new Worker(store).run(store.claim('wf')!);
    }
    const [a] = store.jobs().filter(j => j.title === 'Data Engineer');
    store.event(a.id, 'triage', {verdict: 'APPLY'}); store.event(a.id, 'resume_linked', {}); store.event(a.id, 'submitted', {});
    store.event(a.id, 'reply_received', {});
    const w = weekly(store), now = w.weeks.at(-1)!;
    assert.deepEqual([now.collected, now.relevant, now.triaged, now.approved, now.submitted, now.replied], [2, 1, 1, 1, 1, 1]);
    assert.equal(w.weeks.length, 8);
    assert.deepEqual(w.bySource.map(s => [s.source, s.collected, s.submitted]), [['manual', 2, 1]]);
    // A week later, this week's work is in the previous row.
    const later = weekly(store, Date.now() + 7 * 86400000);
    assert.equal(later.weeks.at(-1)!.submitted, 0); assert.equal(later.weeks.at(-2)!.submitted, 1);
  } finally { db.close(); }
});
