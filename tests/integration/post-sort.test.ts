// Phase 22, sorting hiring posts: rules first ("open to work" is out without a model call), the model's reading
// checked against the post's words (a company it names that isn't in the post is dropped), an email only when
// written in the post, copies of one text merged, several posters about one opening grouped into one lead, a job
// link imported, and posts you didn't act on deleted after 30 days.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {postLeads, savePosts, sortPosts} from '../../apps/server/src/posts.ts';

test('Hiring posts sorted: rules, checked model reading, copies, groups, job links, 30 days', async () => {
  const db = database(':memory:'), store = new Store(db), prompts: string[] = [];
  const DAY = 86400000, now = Date.now();
  savePosts(store, 'linkedin', [
    {postId: 'a1', url: 'https://www.linkedin.com/feed/update/a1/', author: 'Jane Doe', headline: 'Engineering Manager at Acme', text: 'My team is hiring a Data Engineer, new grads welcome! Apply: https://job-boards.greenhouse.io/acme/jobs/42', links: ['https://job-boards.greenhouse.io/acme/jobs/42']},
    {postId: 'a2', url: 'https://www.linkedin.com/feed/update/a2/', author: 'Bob Ray', headline: 'Recruiter', text: 'Acme is hiring a Data Engineer in Boston. DM me.'},
    {postId: 'a3', url: 'https://www.linkedin.com/feed/update/a3/', author: 'Sam', headline: 'Student', text: '#OpenToWork I am looking for my next data engineer role.'},
    {postId: 'a4', url: 'https://www.linkedin.com/feed/update/a4/', author: 'Agency', headline: 'Talent partner', text: 'Acme is hiring a Data Engineer in Boston. DM me.'},
    {postId: 'a5', url: 'https://www.linkedin.com/feed/update/a5/', author: 'Lee', headline: 'CTO at Bolt', text: "We're hiring ML engineers. Send your resume to jobs@bolt.io. We can't sponsor visas."},
  ], now);
  savePosts(store, 'x', [{postId: 'old', url: 'https://x.com/o/status/1', author: 'Old', text: "We're hiring a data engineer"}], now - 40 * DAY);
  const ask = async (p: string) => { prompts.push(p); return {posts: [
    {id: idOf('a1'), hiring: true, company: 'Acme', roles: ['Data Engineer'], level: 'new grad', apply: 'link'},
    {id: idOf('a2'), hiring: true, company: 'Acme', roles: ['Data Engineer'], location: 'Boston', apply: 'dm'},
    {id: idOf('a5'), hiring: true, company: 'Google', roles: ['ML engineers'], apply: 'email'}]}; };
  const idOf = (pid: string) => (db.prepare('SELECT id FROM hiring_posts WHERE post_id=?').get(pid) as any).id;
  const st = (pid: string) => (db.prepare('SELECT status, details_json d FROM hiring_posts WHERE post_id=?').get(pid) as any);
  try {
    const r = await sortPosts(store, ask, now);
    assert.equal(st('old'), undefined, 'older than 30 days and never acted on: deleted');
    assert.equal(st('a3').status, 'not_hiring'); assert.ok(!prompts.join().includes('OpenToWork'), 'ruled out without the model');
    assert.equal(st('a4').status, 'copy', 'the same text from another account');
    assert.deepEqual(r, {checked: 5, hiring: 3});
    const a5 = JSON.parse(st('a5').d);
    assert.deepEqual([a5.company, a5.email, a5.noSponsorship, a5.apply], ['Bolt', 'jobs@bolt.io', true, 'email'], '"Google" isn\'t in the post: the headline\'s company');
    assert.equal(JSON.parse(st('a1').d).jobLink, 'https://job-boards.greenhouse.io/acme/jobs/42');
    assert.ok(db.prepare("SELECT 1 FROM tasks WHERE kind='import' AND input_key='post:linkedin:a1'").get(), 'the job link is imported');
    const leads = postLeads(store), acme = leads.find(l => l.company === 'Acme')!;
    assert.deepEqual(acme.posters.map((p: any) => p.author).sort(), ['Bob Ray', 'Jane Doe'], 'two posters, one opening');
    assert.equal(leads.length, 2);
    assert.ok(db.prepare("SELECT 1 FROM targets WHERE company_key='acme' AND signal_kind='hiring'").get(), 'a startup lead until the job is in Studio');
  } finally { db.close(); }
});
