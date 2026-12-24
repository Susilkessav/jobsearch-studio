// Lane C's two guards (B6 and B7): a job already applied to under another listing is not picked (readiness
// would stop it later, after a resume was drafted for nothing), and a board job with no posting date that the board
// already had when it was first followed is not "fresh": it was posted long before Studio saw it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {laneCandidates} from '../../apps/server/src/lanes.ts';

test('lane C skips a twin of a sent application and a dateless first pick-up', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  // No first_published or updated_at: the job has no posting date.
  const post = (id: number, title = 'Data Engineer I') => ({id, internal_job_id: id, title, location: {name: 'Chicago, IL'}, content: '0-2 years. Python and SQL.',
    absolute_url: `https://job-boards.greenhouse.io/newb/jobs/${id}`});
  const posts = [post(1), post(2)];
  const fetcher = async (url: string) => ({body: url.includes('/boards/newb/') ? JSON.stringify({jobs: posts, meta: {total: posts.length}}) : '', url, status: 200});
  const board = store.addBoard('newb', 'newb', 'https://newb.example/careers');
  const collect = async () => { store.enqueue('collect', board, `c${posts.length}`); await new Worker(store, fetcher as any).run(store.claim('w')!); };
  try {
    await collect(); // followed today: jobs 1 and 2 are its first pick-up
    // Job 3 is another role, so it isn't job 4's twin.
    posts.push(post(3, 'Software Engineer I'), post(4)); await collect();
    // The board was first read 5 hours ago; jobs 3 and 4 were listed 2 hours ago: the board really posted them since.
    db.prepare('UPDATE listings SET first_seen_at=?').run(now - 5 * 3600000);
    db.prepare(`UPDATE listings SET first_seen_at=? WHERE id IN (SELECT l.id FROM listings l JOIN job_listings jl ON jl.listing_id=l.id JOIN jobs j ON j.id=jl.job_id
      JOIN job_versions v ON v.job_id=j.id WHERE json_extract(v.normalized_json,'$.url') LIKE '%/jobs/3' OR json_extract(v.normalized_json,'$.url') LIKE '%/jobs/4')`).run(now - 2 * 3600000);
    const byId = (n: number) => store.jobs().find(j => j.url?.endsWith(`/jobs/${n}`))!.id;
    const [first, , later, sent] = [1, 2, 3, 4].map(byId);
    for (const id of [first, byId(2), later, sent]) store.event(id, 'triage', {verdict: 'APPLY', priority: 'HIGH (70/100)'});
    assert.equal((store.job(first) as any).publishedAt ?? null, null, 'no posting date');

    // An ad for job 4 (another listing, the employer's form found), and job 4 itself already sent.
    store.enqueue('import', 'manual', 'ad', {title: 'Data Engineer I', company: 'Newb', location: 'Chicago, IL', text: '0-2 years. Python and SQL.',
      url: 'https://www.linkedin.com/jobs/view/data-engineer-at-newb-4447000999'});
    await new Worker(store).run(store.claim('t')!);
    const ad = store.jobs().find(j => j.url?.includes('linkedin.com'))!.id;
    store.event(ad, 'employer_link', {url: store.job(sent)!.url});
    store.event(ad, 'triage', {verdict: 'APPLY', priority: 'HIGH (70/100)'});
    store.event(sent, 'submitted', {evidence: 'confirmation_page'});

    const picked = laneCandidates(store, now);
    assert.ok(picked.includes(later), 'a job the board listed after it was followed is fresh');
    assert.ok(!picked.includes(first) && !picked.includes(byId(2)), 'the first pick-up with no date is not fresh');
    assert.ok(!picked.includes(ad), 'the ad of a posting already sent is not picked');
  } finally { db.close(); }
});
