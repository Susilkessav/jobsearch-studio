// A hiring post that names the company and role but links no posting gets the employer's own posting from its public
// board (202 of 546 hiring posts never became a job). Tried on real posts: one employer, Mark43 and one employer found.
// Only one fitting posting is chosen; senior roles, places outside the US and India and "no sponsorship" aren't searched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {findPostJobs, roleFits, NO_SPONSOR} from '../../apps/server/src/posts.ts';

test('a hiring post becomes the employer\'s posting', async () => {
  assert.equal(roleFits('ML Engineer Intern', '2027 Summer Intern, MS/PhD, Machine Learning Engineer'), true);
  assert.equal(roleFits('Data Engineers', 'Data Engineer I'), true);
  assert.equal(roleFits('Data Engineer', 'Data Analyst'), false);
  // Only a post that says so is "no sponsorship"; saying nothing is never a no.
  assert.equal(NO_SPONSOR.test('We are hiring data engineers in NYC!'), false);
  assert.equal(NO_SPONSOR.test('We sponsor H-1B'), false);
  assert.equal(NO_SPONSOR.test('Must be authorized to work without sponsorship'), true);
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  const add = (n: number, d: object) => db.prepare("INSERT INTO hiring_posts (id,site,post_id,url,author,text,links_json,captured_at,seen_at,status,details_json) VALUES (?,?,?,?,?,?,?,?,?,'hiring',?)")
    .run(`p${n}`, 'linkedin', `u${n}`, `https://www.linkedin.com/feed/update/u${n}`, 'Someone', 'We are hiring', '[]', now - n, now - n, JSON.stringify(d));
  add(1, {company: 'Waymo', roles: ['ML Engineer Intern'], location: 'San Francisco, CA'});
  add(2, {company: 'Waymo', roles: ['Software Engineer'], location: null});              // two postings fit: none chosen
  add(3, {company: 'Waymo', roles: ['Senior Data Engineer'], location: null});           // senior: not searched
  add(4, {company: 'Waymo', roles: ['Data Engineer'], location: 'Berlin, Germany'});      // abroad: not searched
  add(5, {company: 'Waymo', roles: ['Data Engineer'], location: null, noSponsorship: true});
  // A startup whose name finds no board; the post links its site, whose careers page uses Ashby.
  add(6, {company: 'Quill Robotics', roles: ['Robotics Software Engineer'], location: null, links: ['https://quillrobotics.example/']});
  const asked: string[] = [];
  const board = {jobs: [
    {id: 1, title: '2027 Summer Intern, MS/PhD, Machine Learning Engineer', location: {name: 'Mountain View, CA'}},
    {id: 2, title: 'Software Engineer, Perception', location: {name: 'Mountain View, CA'}},
    {id: 3, title: 'Software Engineer, Planner', location: {name: 'Mountain View, CA'}},
    {id: 4, title: 'Senior Data Engineer', location: {name: 'Mountain View, CA'}}]};
  const get = async (url: string) => { asked.push(url);
    if (url === 'https://boards-api.greenhouse.io/v1/boards/waymo') return {body: JSON.stringify({name: 'Waymo'})};
    if (url === 'https://boards-api.greenhouse.io/v1/boards/waymo/jobs') return {body: JSON.stringify(board)};
    if (url === 'https://quillrobotics.example/') return {body: '<a href="/careers">Careers</a>', url};
    if (url === 'https://quillrobotics.example/careers') return {body: '<a href="https://jobs.ashbyhq.com/quill">Open roles</a>', url};
    if (url === 'https://api.ashbyhq.com/posting-api/job-board/quill') return {body: JSON.stringify({jobs: [{title: 'Robotics Software Engineer, New Grad', location: 'Austin, TX', jobUrl: 'https://jobs.ashbyhq.com/quill/1111'}]})};
    return {body: 'null'}; };
  try {
    const r = await findPostJobs(store, get, now);
    assert.deepEqual(r, {checked: 6, found: 2});
    const d = (n: number) => JSON.parse((db.prepare('SELECT details_json d FROM hiring_posts WHERE id=?').get(`p${n}`) as any).d);
    assert.equal(d(1).jobLink, 'https://job-boards.greenhouse.io/waymo/jobs/1');
    assert.match(d(1).foundBy, /Greenhouse board waymo/);
    assert.ok(db.prepare("SELECT 1 FROM tasks WHERE kind='import' AND input_key='post:linkedin:u1'").get(), 'imported like a pasted link');
    assert.equal(d(2).jobLink, undefined, 'two Software Engineer postings: none chosen');
    assert.equal(d(6).jobLink, 'https://jobs.ashbyhq.com/quill/1111'); assert.match(d(6).foundBy, /their site's Ashby board/);
    for (const n of [3, 4, 5]) { assert.equal(d(n).jobLink, undefined); assert.ok(d(n).boardSearchAt, 'marked searched'); }
    const before = asked.length;
    assert.deepEqual(await findPostJobs(store, get, now + 86400000), {checked: 0, found: 0}, 'not again within 14 days');
    assert.equal(asked.length, before);
  } finally { db.close(); }
});
