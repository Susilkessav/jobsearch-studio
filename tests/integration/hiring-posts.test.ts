// Phase 21, capture hiring posts: the side panel's reader (extension/posts.js) takes the posts already shown on a
// LinkedIn or X page (a reshare stays inside its post; an X repost is skipped), and Studio keeps each post once.
// Pages are stand-ins built from LinkedIn's and X's own markup names; a live check is in STATUS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {postRoutes} from '../../apps/server/src/posts.ts';

const LI = `<main>
<div data-urn="urn:li:activity:7300000000000000001"><div class="update-components-actor">
  <a href="https://www.linkedin.com/in/jane-doe-123?miniProfile=x"><span class="update-components-actor__title"><span aria-hidden="true">Jane Doe</span></span></a>
  <span class="update-components-actor__description"><span aria-hidden="true">Engineering Manager at Acme</span></span>
  <span class="update-components-actor__sub-description"><span aria-hidden="true">2h • Edited</span></span></div>
  <div class="update-components-text">My team at Acme is hiring a Data Engineer (new grad welcome). Apply: <a href="https://job-boards.greenhouse.io/acme/jobs/42">link</a> <a href="https://www.linkedin.com/feed/hashtag/hiring">#hiring</a></div>
  <div data-urn="urn:li:activity:7300000000000000099"><div class="update-components-text">A reshared post inside it</div></div>
</div>
<div data-urn="urn:li:activity:7300000000000000002"><div class="update-components-actor"><span class="update-components-actor__name">Sam Lee</span></div>
  <div class="update-components-text">We're hiring ML engineers in Boston. DM me.</div></div>
</main>`;
const X = `<main>
<article data-testid="tweet"><div data-testid="User-Name"><span>Priya K</span><span>@priyak</span><span>·</span><span>3h</span></div><a href="/priyak/status/1890000000000000001"><time datetime="2026-11-18T01:00:00.000Z">3h</time></a>
  <div data-testid="tweetText">We're hiring a data engineer at Bolt! https://jobs.ashbyhq.com/bolt/1 <a href="https://jobs.ashbyhq.com/bolt/1">jobs.ashbyhq.com/bolt/1</a></div></article>
<article data-testid="tweet"><div data-testid="socialContext">Alex reposted</div><div data-testid="User-Name">Other\n@other</div><a href="/other/status/1890000000000000002"><time datetime="2026-11-18T02:00:00.000Z">2h</time></a>
  <div data-testid="tweetText">hiring!</div></article>
</main>`;

test('Hiring posts: read from the page you have open, kept once', async () => {
  const browser = await chromium.launch();
  const read = async (url: string, html: string) => { const p = await browser.newPage(); await p.route(url, r => r.fulfill({contentType: 'text/html; charset=utf-8', body: html})); await p.goto(url);
    await p.addScriptTag({content: readFileSync('extension/posts.js', 'utf8')}); const r = await p.evaluate(() => (window as any).studioCapturePosts()); await p.close(); return r; };
  const db = database(':memory:'), store = new Store(db), app = Fastify(); postRoutes(app, store);
  try {
    const li = await read('https://www.linkedin.com/search/results/content/?keywords=hiring', LI);
    assert.equal(li.site, 'linkedin');
    assert.deepEqual(li.posts.map((p: any) => p.postId), ['urn:li:activity:7300000000000000001', 'urn:li:activity:7300000000000000002'], 'a reshare stays inside its post');
    assert.deepEqual([li.posts[0].author, li.posts[0].headline, li.posts[0].profileUrl, li.posts[0].posted], ['Jane Doe', 'Engineering Manager at Acme', 'https://www.linkedin.com/in/jane-doe-123', '2h']);
    assert.deepEqual(li.posts[0].links, ['https://job-boards.greenhouse.io/acme/jobs/42'], 'the job link, not the hashtag');
    assert.equal(li.posts[0].url, 'https://www.linkedin.com/feed/update/urn:li:activity:7300000000000000001/');
    const x = await read('https://x.com/search?q=hiring&f=live', X);
    assert.deepEqual(x.posts.map((p: any) => [p.postId, p.author, p.headline, p.url]), [['1890000000000000001', 'Priya K', '@priyak', 'https://x.com/priyak/status/1890000000000000001']], 'the repost is skipped');
    assert.equal((await read('https://example.com/', '<p>hi</p>')).site, null);
    // Kept once: capturing the same page again only marks the posts seen.
    const cap = (b: object) => app.inject({method: 'POST', url: '/api/v1/posts/capture', payload: b}).then(r => r.json());
    assert.deepEqual(await cap({site: 'linkedin', url: 'u', posts: li.posts}), {added: 2, seen: 0});
    assert.deepEqual(await cap({site: 'linkedin', url: 'u', posts: [...li.posts, li.posts[0]]}), {added: 0, seen: 3});
    await cap({site: 'x', url: 'u', posts: x.posts});
    const all = (await app.inject({url: '/api/v1/posts'})).json();
    assert.equal(all.posts.length, 3);
    assert.match(all.searches[0].linkedin, /search\/results\/content\/\?keywords=hiring/);
    assert.match(all.searches[0].x, /f=live/);
  } finally { await browser.close(); await app.close(); db.close(); }
});
