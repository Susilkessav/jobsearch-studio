// Hiring posts filtered to what you target: entry-level SDE, ML, AI, FDE and data roles. A post whose
// roles are all senior is set aside unless it also names an entry-level opening; the model's senior or mid reading is
// applied the same way. Searches on both sites add the entry-level words.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {looksHiring, linkedinQuery, savePosts, seniorOnly, sortPosts, xQuery} from '../../apps/server/src/posts.ts';

test('roles you target, and senior-only posts', () => {
  for (const t of ["We're hiring SDEs in Seattle!", 'Hiring a Forward Deployed Engineer (new grads welcome)', "We're hiring an LLM engineer", 'Now hiring: data scientists', 'My team is hiring MLEs'])
    assert.ok(looksHiring(t), t);
  assert.ok(!looksHiring("We're hiring account executives"), 'sales is not a role you target');
  assert.ok(seniorOnly("We're hiring a Senior Data Engineer, 5+ years"));
  assert.ok(seniorOnly('Hiring Staff ML Engineers'));
  assert.ok(!seniorOnly('Hiring Senior and New Grad Software Engineers'), 'an entry-level opening alongside keeps it');
  assert.ok(!seniorOnly("I'm the hiring manager for our data engineers: new grads welcome"));
  assert.ok(!seniorOnly("I'm the hiring manager for data engineers"), '"hiring manager" is the poster, not the level');
  assert.ok(!seniorOnly('Hiring software engineers, 0-2 years of experience'));
  assert.match(linkedinQuery('software engineer'), /"software engineer" \("new grad" OR "entry level" OR "junior" OR "early career"\)/);
  assert.match(xQuery('data engineer'), /"data engineer" \("new grad"/);
});

test('sorting sets aside senior-only posts by rule and by the model reading', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    savePosts(store, 'linkedin', [
      {postId: 'a', url: 'https://www.linkedin.com/posts/a', text: "We're hiring a Senior Staff ML Engineer at Acme. 8+ years.", author: 'A'},
      {postId: 'b', url: 'https://www.linkedin.com/posts/b', text: "We're hiring new grad software engineers at Acme!", author: 'B', headline: 'Recruiter at Acme'},
      {postId: 'c', url: 'https://www.linkedin.com/posts/c', text: "We're hiring data engineers at Zeta.", author: 'C'}]);
    const ids = Object.fromEntries((db.prepare('SELECT post_id, id FROM hiring_posts').all() as any[]).map(r => [r.post_id, r.id]));
    await sortPosts(store, async () => ({posts: [{id: ids.b, hiring: true, company: 'Acme', roles: ['software engineers'], level: 'new grad'}, {id: ids.c, hiring: true, company: 'Zeta', roles: ['data engineers'], level: 'senior'}]}));
    const status = (pid: string) => db.prepare("SELECT status, json_extract(details_json,'$.why') why FROM hiring_posts WHERE post_id=?").get(pid) as any;
    assert.deepEqual([status('a').status, status('a').why], ['not_hiring', 'senior roles only (you target entry level)']);
    assert.equal(status('b').status, 'hiring');
    assert.deepEqual([status('c').status, status('c').why], ['not_hiring', 'senior level (you target entry level)'], 'the model read it as senior');
  } finally { db.close(); }
});
