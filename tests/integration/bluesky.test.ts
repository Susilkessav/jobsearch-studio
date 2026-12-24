// Bluesky hiring posts: Bluesky's public search, no account, once a day. A post keeps its full links (from the
// link facets, since the text shortens them), lands in Hiring posts as a Bluesky post, is kept once, and an earlier
// LinkedIn or X post survives the table change that allowed the new site.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {blueskyTick, collectBluesky, toBlueskyPost} from '../../apps/server/src/bluesky.ts';

const post = (rkey: string, text: string) => ({uri: `at://did:plc:abc/app.bsky.feed.post/${rkey}`, author: {handle: 'pat.bsky.social', displayName: 'Pat Lee'},
  record: {text, createdAt: '2026-11-20T10:00:00Z', facets: [{features: [{$type: 'app.bsky.richtext.facet#link', uri: 'https://jobs.acme.example/42'}]}]}});

test('Bluesky search results become hiring posts, once each', async () => {
  const db = database(':memory:'), store = new Store(db);
  db.prepare("INSERT INTO hiring_posts (id,site,post_id,url,text,captured_at,seen_at) VALUES ('old','x','1','https://x.com/a/status/1','We are hiring',?,?)").run(Date.now(), Date.now()); // recent: older posts go after 30 days
  const asked: string[] = [];
  const fetch = async (url: string) => { asked.push(url); return {ok: true, status: 200, json: async () => ({posts: [post('3k1', 'Acme is hiring a data engineer, new grads welcome. Apply: jobs.acme.example/…')]})}; };
  const now = new Date('2026-11-20T09:00:00').getTime();
  const r = await collectBluesky(store, {fetch, now});
  assert.equal(r.runs.length, 5, 'one search per role');
  const u = new URL(asked[0]);
  assert.equal(u.origin + u.pathname, 'https://api.bsky.app/xrpc/app.bsky.feed.searchPosts');
  assert.equal(u.searchParams.get('q'), 'hiring "software engineer"'); assert.equal(u.searchParams.get('sort'), 'latest');
  const rows = db.prepare("SELECT * FROM hiring_posts WHERE site='bluesky'").all() as any[];
  assert.equal(rows.length, 1, 'the same post from five searches is kept once');
  assert.equal(rows[0].url, 'https://bsky.app/profile/pat.bsky.social/post/3k1');
  assert.equal(rows[0].author, 'Pat Lee');
  assert.deepEqual(JSON.parse(rows[0].links_json), ['https://jobs.acme.example/42'], 'the full link, not the shortened text');
  assert.equal((db.prepare("SELECT count(*) n FROM hiring_posts WHERE site='x'").get() as any).n, 1);
  // Once a day: a second tick the same day does nothing; the next morning searches since the last run.
  assert.equal(await blueskyTick(store, now + 3600000), null);
  assert.equal(toBlueskyPost({uri: 'at://x/app.bsky.feed.post/1', author: {handle: 'a'}, record: {text: ' '}}), null, 'an empty post is not kept');
  db.close();
});
