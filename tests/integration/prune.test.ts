// Pruning (docs/JOB-COLLECTION.md phase 8): a board with a month of history that hasn't listed a job the fit check
// liked in 30 days is checked weekly (its first pick-up doesn't count); one that has keeps its learned pace; one
// followed less than 30 days ago is left alone; "Check more often" puts a weekly board back on every 3 hours and keeps
// it off the weekly pace.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {learnIntervals, WEEK} from '../../apps/server/src/poll.ts';
import {yieldRoutes} from '../../apps/server/src/yield.ts';

const DAY = 86400000;
test('Quiet boards go weekly; boards that find fitting jobs keep their pace', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  const post = (board: string, id: number) => ({id, internal_job_id: id, title: 'Data Engineer I', location: {name: 'Chicago, IL'}, absolute_url: `https://job-boards.greenhouse.io/${board}/jobs/${id}`,
    content: '0-2 years.', first_published: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z'});
  const posts: Record<string, any[]> = {quiet: [post('quiet', 1)], busy: [post('busy', 2)], fresh: [post('fresh', 3)]};
  const fetcher = async (url: string) => { const b = Object.keys(posts).find(k => url.includes(`/boards/${k}/`));
    return b ? {body: JSON.stringify({jobs: posts[b], meta: {total: posts[b].length}}), url, status: 200} : {body: '', url, status: 200}; };
  const ids: Record<string, string> = {};
  for (const b of Object.keys(posts)) { ids[b] = store.addBoard(b, b, `https://${b}.example/careers`); store.enqueue('collect', ids[b], b); await new Worker(store, fetcher as any).run(store.claim('w')!); }
  // History: quiet and busy were followed 40 days ago, fresh 10 days ago.
  const age = (b: string, ms: number) => db.prepare('UPDATE listings SET first_seen_at=? WHERE document_id IN (SELECT id FROM source_documents WHERE source_id=?)').run(ms, ids[b]);
  age('quiet', now - 40 * DAY); age('busy', now - 40 * DAY); age('fresh', now - 10 * DAY);
  // Busy listed a new job 5 days ago that the fit check liked.
  posts.busy.push(post('busy', 4)); store.enqueue('collect', ids.busy, 'again'); await new Worker(store, fetcher as any).run(store.claim('w')!);
  const newer = (db.prepare(`SELECT l.id, jl.job_id FROM listings l JOIN job_listings jl ON jl.listing_id=l.id JOIN source_documents d ON d.id=l.document_id
    WHERE d.source_id=? ORDER BY l.first_seen_at DESC LIMIT 1`).get(ids.busy) as {id: string; job_id: string});
  db.prepare('UPDATE listings SET first_seen_at=? WHERE id=?').run(now - 5 * DAY, newer.id);
  store.event(newer.job_id, 'triage', {verdict: 'APPLY', priority: 'P2 (60/100)'});
  // Quiet's only job was liked too, but in its first pick-up: that doesn't count.
  const quietJob = (db.prepare('SELECT jl.job_id j FROM job_listings jl JOIN listings l ON l.id=jl.listing_id JOIN source_documents d ON d.id=l.document_id WHERE d.source_id=?').get(ids.quiet) as {j: string}).j;
  store.event(quietJob, 'triage', {verdict: 'APPLY', priority: 'P2 (60/100)'});
  const interval = (b: string) => (db.prepare('SELECT interval_seconds i FROM sources WHERE id=?').get(ids[b]) as {i: number}).i;
  const fresh = interval('fresh');
  learnIntervals(store, () => false, now);
  assert.equal(interval('quiet'), WEEK, 'nothing fitting in 30 days: weekly');
  assert.notEqual(interval('busy'), WEEK, 'a fitting job 5 days ago keeps its pace');
  assert.equal(interval('fresh'), fresh, 'less than a month of history: left alone');
  assert.equal(store.sources().find(s => s.id === ids.quiet)!.interval, WEEK, 'the page sees it');
  // Check more often: every 3 hours now, and the daily learning keeps it off the weekly pace.
  const app = Fastify(); yieldRoutes(app, store);
  try {
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/sources/${ids.quiet}/keep`})).statusCode, 200);
    assert.equal(interval('quiet'), 10800);
    learnIntervals(store, () => false, now);
    assert.notEqual(interval('quiet'), WEEK);
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/sources/nope/keep'})).statusCode, 404);
  } finally { await app.close(); db.close(); }
});
