// Posting age and reposts (backlog item 9): age from the board's published date, else when Studio first saw it; over
// 30 days is old; the same role at the same company first seen 14+ days earlier is a repost; Insights groups your
// applications by posting age and by whether you ticked keywords.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {ageBucket, postingAge} from '../../apps/server/src/freshness.ts';
import {funnel} from '../../apps/server/src/insights.ts';
import {Worker} from '../../apps/server/src/worker.ts';

const DAY = 86400000, now = Date.parse('2026-11-19T12:00:00Z');

test('posting age, old postings and reposts', () => {
  assert.deepEqual([ageBucket(null), ageBucket(3), ageBucket(20), ageBucket(45)], ['unknown', 'a week or less', '8–30 days', 'over 30 days']);
  const job = (id: string, title: string, company: string, firstSeenAt: number, publishedAt: number | null = null) => ({id, title, company, firstSeenAt, publishedAt});
  const old = job('a', 'Data Engineer II', 'Acme Inc.', now - 60 * DAY), fresh = job('b', 'Data Engineer', 'Acme', now - 2 * DAY, now - 40 * DAY);
  const other = job('c', 'Data Engineer', 'Zeta', now - 70 * DAY), all = [old, fresh, other] as any[];
  const f = postingAge({} as any, fresh, now, all);
  assert.deepEqual([f.days, f.old, f.fromBoard], [40, true, true], 'the board says it was published 40 days ago');
  assert.equal(f.repostOf?.jobId, 'a', 'same role (II and Inc. aside) at the same company, seen 58 days earlier');
  assert.equal(postingAge({} as any, other, now, all).repostOf, null, 'another company is not a repost');
  assert.equal(postingAge({} as any, job('d', 'Data Engineer', 'Acme', now - 60 * DAY + DAY), now, all).repostOf, null, 'a day apart is the same posting seen twice, not a repost');
});

test('Insights groups applications by posting age and by ticked keywords', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'x', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python and SQL. '.repeat(20)});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
    store.event(jobId, 'keywords_picked', {terms: ['python']}); store.event(jobId, 'submitted', {});
    const f: any = funnel(store);
    assert.deepEqual(Object.keys(f.byAge), ['a week or less']);
    assert.deepEqual(Object.keys(f.byKeywords), ['keywords ticked']);
  } finally { db.close(); }
});
