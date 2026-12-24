// A LinkedIn send or ✦ draft checks whether the person posted a hiring post you captured. It worked out the job of
// every captured post first (each a scan of all jobs once posts had job links): 15 s per send, during
// which Studio answered nothing, so the button seemed to hang. Now only that person's posts are looked up.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';
import {savePosts} from '../../apps/server/src/posts.ts';

test('a send looks up only the sender\'s own posts', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {title: 'Software Engineer', company: 'Acme', location: 'US', text: 'Software Engineer\nRequirements\nPython.'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  savePosts(store, 'linkedin', Array.from({length: 200}, (_, i) => ({postId: `p${i}`, url: `https://www.linkedin.com/feed/update/${i}/`, author: `Poster ${i}`,
    profileUrl: `https://www.linkedin.com/in/poster-${i}`, text: 'We are hiring a junior engineer', links: []})));
  db.prepare(`UPDATE hiring_posts SET status='hiring', details_json='{"jobLink":"https://jobs.lever.co/elsewhere/1"}'`).run();
  let scans = 0; const jobs = store.jobs.bind(store); (store as any).jobs = (...a: any[]) => { scans++; return (jobs as any)(...a); };
  const app = Fastify(); outreach(app, store, {ask: async () => ({templates: []})});
  try {
    const r = await app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-sent', payload: {jobId, name: 'Amy Lee', profileUrl: 'https://www.linkedin.com/in/amy-lee', box: 'note', text: 'Hi Amy, would you refer me?'}});
    assert.equal(r.statusCode, 200);
    assert.ok(scans <= 2, `jobs scanned ${scans} times for one send (was once per captured post)`);
  } finally { await app.close(); db.close(); }
});
