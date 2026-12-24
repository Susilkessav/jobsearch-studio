// Hiring posts carry short links (lnkd.in, t.co): 0 of 518 LinkedIn and X hiring posts had a link Studio could import
//, so none became a job. Short links are now followed (a redirect, or lnkd.in's "leaving LinkedIn" page) and
// the job link is imported; job boards and social pages never are. Posts sorted before the fix are linked too.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {expandLink, jobLinkOf, linkPosts, savePosts} from '../../apps/server/src/posts.ts';

const pages: Record<string, {body: string; url: string}> = {
  'https://t.co/abc': {body: '', url: 'https://job-boards.greenhouse.io/acme/jobs/42'},
  'https://lnkd.in/xyz': {body: '<a data-tracking="x" href="https://www.linkedin.com/legal">Terms</a> <a href="https://careers.beta.example/jobs/7?src=li">https://careers.beta.example/jobs/7</a>', url: 'https://lnkd.in/xyz'},
  'https://t.co/pic': {body: '', url: 'https://twitter.com/someone/status/1/photo/1'},
};
const get = async (u: string) => { asked.push(u); const p = pages[u]; if (!p) throw new Error('offline'); return p; };
const asked: string[] = [];

test('hiring posts: short links followed, job links imported', async () => {
  assert.equal(await expandLink('https://t.co/abc', get), 'https://job-boards.greenhouse.io/acme/jobs/42');
  assert.equal(await expandLink('https://lnkd.in/xyz', get), 'https://careers.beta.example/jobs/7?src=li', 'the destination, not LinkedIn');
  assert.equal(await expandLink('https://t.co/gone', get), null, 'unreachable: nothing');
  assert.equal(await expandLink('https://jobs.lever.co/acme/1', get), 'https://jobs.lever.co/acme/1', 'a full link as it is');
  assert.equal(jobLinkOf(['https://twitter.com/someone/status/1/photo/1', 'https://www.indeed.com/viewjob?jk=1']), null, 'social and job boards: none');
  assert.equal(jobLinkOf(['https://acme.example/blog/launch', 'https://acme.example/careers/42']), 'https://acme.example/careers/42');

  const db = database(':memory:'), store = new Store(db);
  try {
    savePosts(store, 'x', [{postId: 'p1', url: 'https://x.com/a/status/1', text: 'Hiring a new grad data engineer', links: ['https://t.co/pic', 'https://t.co/abc']},
      {postId: 'p2', url: 'https://www.linkedin.com/feed/update/2/', text: 'We are hiring a junior ML engineer', links: ['https://lnkd.in/xyz']}]);
    // As the sort left them before the fix: hiring, no job link.
    db.prepare("UPDATE hiring_posts SET status='hiring', details_json='{\"company\":\"Acme\",\"jobLink\":null}'").run();
    assert.deepEqual(await linkPosts(store, get), {checked: 2, imported: 2});
    const tasks = db.prepare("SELECT input_key k, payload_json p FROM tasks WHERE kind='import' ORDER BY input_key").all() as {k: string; p: string}[];
    assert.deepEqual(tasks.map(t => [t.k, JSON.parse(t.p).url]), [['post:x:p1', 'https://job-boards.greenhouse.io/acme/jobs/42'], ['post:x:p2', 'https://careers.beta.example/jobs/7?src=li']]);
    const d = JSON.parse((db.prepare("SELECT details_json d FROM hiring_posts WHERE post_id='p1'").get() as {d: string}).d);
    assert.equal(d.jobLink, 'https://job-boards.greenhouse.io/acme/jobs/42');
    asked.length = 0;
    assert.deepEqual(await linkPosts(store, get), {checked: 0, imported: 0}, 'each post is followed once');
    assert.equal(asked.length, 0);
  } finally { db.close(); }
});
