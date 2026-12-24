// Phase 23, reaching out from a hiring post: on the poster's LinkedIn profile, ✦ Studio draft picks the post's job and
// opens the job's checked template with "I saw your post about the … role at …" (a note keeps LinkedIn's 300-character
// limit); sending it marks the post reached (kept past 30 days); an X poster gets a reply to copy. Nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';
import {postRoutes, savePosts} from '../../apps/server/src/posts.ts';

test('Reach out from a hiring post: the poster is recognised, the opener names their post, nothing sent', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  outreach(app, store, {ask: async () => { throw new Error('no model in this test'); }}); postRoutes(app, store);
  store.enqueue('import', 'manual', 'acme', {title: 'Data Engineer', company: 'Acme', location: 'Boston', text: 'Python and SQL pipelines.'});
  await new Worker(store).run(store.claim('t')!); const job = store.jobs()[0];
  const long = 'Hi {{FirstName}}, ' + 'I build reliable Python data pipelines and would value your view. '.repeat(4) + 'Would you be open to referring me?';
  store.event(job.id, 'outreach_templates', {style: 3, templates: [
    {kind: 'engineer', label: 'Engineer or hiring manager', note: 'Hi {{FirstName}}, I am applying for the Data Engineer role. Would you refer me?', message: long},
    {kind: 'general', label: 'Someone else at the company', note: 'Hi {{FirstName}}, applying for Data Engineer. Would you refer me?', message: 'Hi {{FirstName}}, applying for the Data Engineer role. Would you refer me?'}]});
  savePosts(store, 'linkedin', [{postId: 'p1', url: 'https://www.linkedin.com/feed/update/p1/', author: 'Jane Doe', headline: 'Engineering Manager', profileUrl: 'https://www.linkedin.com/in/jane-doe-123', text: 'My team is hiring a Data Engineer.'}]);
  savePosts(store, 'x', [{postId: 'x1', url: 'https://x.com/priyak/status/1', author: 'Priya K', profileUrl: 'https://x.com/priyak', text: 'Hiring a data engineer at Acme'}]);
  db.prepare("UPDATE hiring_posts SET status='hiring', details_json=?").run(JSON.stringify({jobId: job.id, company: 'Acme', roles: ['Data Engineer']}));
  const draft = (b: object) => app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: b}).then(r => r.json());
  try {
    let d = await draft({name: 'Jane Doe', profileUrl: 'https://www.linkedin.com/in/jane-doe-123/?x=1', headline: 'Engineering Manager', box: 'message'});
    assert.equal(d.jobWhy, 'their hiring post is about this job');
    assert.match(d.label, /^Reply to their hiring post/);
    assert.match(d.text, /^Hi Jane, I saw your post about the Data Engineer role at Acme\. I build reliable/);
    d = await draft({name: 'Jane Doe', profileUrl: 'https://www.linkedin.com/in/jane-doe-123', headline: 'Engineering Manager', box: 'note'});
    assert.ok(d.text.length <= 300 && d.text.startsWith('Hi Jane, I saw your post'), 'a note with the opener, within 300 characters');
    d = await draft({name: 'Sam Roe', profileUrl: 'https://www.linkedin.com/in/sam', headline: 'Engineer at Acme', box: 'message'});
    assert.ok(!/saw your post/.test(d.text || ''), 'someone who did not post gets the plain template');
    await app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-sent', payload: {jobId: job.id, name: 'Jane Doe', profileUrl: 'https://www.linkedin.com/in/jane-doe-123', text: 'hello', box: 'message'}});
    assert.equal((db.prepare("SELECT status FROM hiring_posts WHERE post_id='p1'").get() as any).status, 'reached');
    const x = (db.prepare("SELECT id FROM hiring_posts WHERE post_id='x1'").get() as any).id;
    const r = (await app.inject({method: 'POST', url: `/api/v1/posts/${x}/reply`, payload: {}})).json();
    assert.match(r.text, /^Hi Priya, I saw your post about the Data Engineer role at Acme\./);
  } finally { await app.close(); db.close(); }
});
