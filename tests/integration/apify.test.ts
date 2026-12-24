// Phase 24: hiring posts by Apify, logged out, once a day inside the monthly cap. Off or no token: nothing runs. Each run
// is counted at its largest cost before it starts, then corrected to what came back; a refusal costs nothing; a run
// that would pass the cap is held. Posts are kept like the side panel's capture (post, link, poster name and headline).
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {ACTORS, apifySettings, apifyStopped, apifyTick, collect, spent, toPost, runActor} from '../../apps/server/src/apify.ts';

const now = Date.parse('2026-11-19T15:00:00Z');
const put = (store: Store, k: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(k, JSON.stringify(v));

// Apify's run API as runActor uses it (start, then the run's dataset), around a fake that answers each actor's search.
const asRuns = (actor: (url: string, init: any) => Promise<any>) => { const data = new Map<string, any[]>(); let n = 0;
  return async (url: string, init: any) => {
    const ds = /\/datasets\/([^/]+)\/items/.exec(url); if (ds) return {ok: true, status: 200, json: async () => data.get(ds[1]) || []};
    const r = await actor(url, init); if (!r.ok) return r;
    const id = `d${++n}`; data.set(id, await r.json()); return {ok: true, status: 201, json: async () => ({data: {id: `r${n}`, status: 'SUCCEEDED', defaultDatasetId: id}})};
  }; };

test('items from either actor become hiring posts, keeping only what Hiring posts keeps', () => {
  const li = toPost('linkedin', {urn: 'urn:li:activity:1', post_url: 'https://www.linkedin.com/feed/update/urn:li:activity:1', text: "We're hiring a data engineer! Apply https://jobs.lever.co/acme/1",
    author: {name: 'Pat Lee', headline: 'Eng Manager at Acme', profile_url: 'https://linkedin.com/in/pat', followers: 9000}, posted_at: {date: '2026-11-19 10:00'}});
  assert.deepEqual([li?.postId, li?.author, li?.headline, li?.links], ['urn:li:activity:1', 'Pat Lee', 'Eng Manager at Acme', ['https://jobs.lever.co/acme/1']]);
  assert.ok(!JSON.stringify(li).includes('9000'), 'follower counts are not kept');
  const x = toPost('x', {id: 99, url: 'https://x.com/a/status/99', text: 'Hiring ML engineers', createdAt: 'Wed Nov 19', author: {name: 'Ann', userName: 'ann', url: 'https://x.com/ann'}});
  assert.deepEqual([x?.postId, x?.profileUrl], ['99', 'https://x.com/ann']);
  assert.equal(toPost('x', {id: 1, text: ''}), null);
  assert.equal(toPost('linkedin', {urn: 'u', post_url: 'https://www.linkedin.com/posts/x', text: 'Hiring', author: {name: 'Reach Resume', headline: '833 followers'}})?.headline, undefined, 'a follower count is not a headline');
});

test('collection: off and tokenless runs do nothing; the cap holds runs back; spend is what came back', async () => {
  const db = database(':memory:'), store = new Store(db), calls: {url: string; body: any; auth: string}[] = [];
  const fetch = asRuns(async (url: string, init: any) => { calls.push({url, body: JSON.parse(init.body), auth: init.headers.authorization});
    if (/apidojo/.test(url)) return {ok: false, status: 400, json: async () => ({})}; // X refuses: costs nothing
    return {ok: true, status: 200, json: async () => [{urn: `u${calls.length}`, post_url: `https://www.linkedin.com/feed/update/u${calls.length}`, text: 'Hiring a data engineer', author: {name: 'Pat'}}]}; });
  try {
    put(store, 'post_searches', ['data engineer', 'ml engineer']);
    assert.equal((await collect(store, {token: 'tok', fetch, now})).ran, false, 'off by default');
    put(store, 'apify', {...apifySettings(store), on: true, searches: 2, jobs: false}); // posts only here (job ads: apify-jobs.test.ts)
    assert.match((await collect(store, {token: null, fetch, now}) as any).why, /no Apify token/);
    const r: any = await collect(store, {token: 'tok', fetch, now});
    assert.equal(calls.length, 6, 'two role searches and one roundup search on each site'); assert.equal(calls[0].auth, 'Bearer tok', 'the token goes in a header, not the address');
    assert.ok(!calls[0].url.includes('tok')); assert.deepEqual(calls[0].body.sort_type, 'date_posted');
    assert.equal((db.prepare("SELECT count(*) n FROM hiring_posts WHERE site='linkedin'").get() as any).n, 3);
    assert.equal(r.spent, 3 * ACTORS.linkedin.perItem, 'one post each on LinkedIn; X refused and cost nothing');
    // $0.01 spent; a $0.02 cap leaves less than either site's largest run ($0.10 LinkedIn, $0.02 X): all held.
    put(store, 'apify', {...apifySettings(store), cap: 0.02});
    const held: any = await collect(store, {token: 'tok', fetch, now});
    assert.ok(held.runs.every((x: any) => x.held), 'held by the cap'); assert.equal(calls.length, 6, 'nothing more was called');
    assert.equal(spent(store, now + 31 * 86400000), 0, 'a new month starts at zero');
  } finally { db.close(); }
});

// a slow run (X's searches) was given up after 5 minutes and its posts never arrived. Now it is checked until
// it ends, and its dataset read; one still running at the limit says so.
test('a slow Apify run is waited for, then read', async () => {
  const seen: string[] = []; let polls = 0;
  const go = async (url: string, init: any) => { seen.push(`${init.method} ${url.replace('https://api.apify.com/v2', '').split('?')[0]}`);
    if (url.includes('/runs?')) return {ok: true, status: 201, json: async () => ({data: {id: 'r1', status: 'RUNNING', defaultDatasetId: 'd1'}})};
    if (url.includes('/actor-runs/r1')) return {ok: true, status: 200, json: async () => ({data: {id: 'r1', status: ++polls < 2 ? 'RUNNING' : 'SUCCEEDED', defaultDatasetId: 'd1'}})};
    if (url.includes('/datasets/d1/items')) return {ok: true, status: 200, json: async () => [{text: 'Hiring'}]};
    return {ok: false, status: 404, json: async () => ({})}; };
  const r = await runActor(go as any, 'tok', 'apidojo~tweet-scraper', 'maxItems=50', {q: 'x'});
  assert.deepEqual(r, {ok: true, items: [{text: 'Hiring'}], runStatus: 'SUCCEEDED'});
  assert.deepEqual(seen, ['POST /acts/apidojo~tweet-scraper/runs', 'GET /actor-runs/r1', 'GET /actor-runs/r1', 'GET /datasets/d1/items']);
  const stuck = async (url: string) => ({ok: true, status: 200, json: async () => ({data: {id: 'r2', status: 'RUNNING', defaultDatasetId: 'd2'}})});
  const s = await runActor(stuck as any, 'tok', 'a~b', 'maxItems=1', {}, 0);
  assert.equal(s.ok, false); assert.match((s as any).error, /still running at Apify/);
});

test('unreadable paid datasets keep their reservation; discarded items still count toward spend', async () => {
  for (const dataset of ['refused', 'invalid', 'discarded'] as const) {
    const db = database(':memory:'), store = new Store(db);
    try {
      put(store, 'post_searches', ['data engineer']);
      put(store, 'apify', {...apifySettings(store), on: true, jobs: false, cap: 0.1, searches: 1});
      let starts = 0;
      const fetch = async (url: string) => {
        if (url.includes('/runs?')) {
          starts++;
          return {ok: true, status: 201, json: async () => ({data: {id: 'r', status: 'SUCCEEDED', defaultDatasetId: 'd'}})};
        }
        return {ok: dataset !== 'refused', status: dataset === 'refused' ? 503 : 200,
          json: async () => dataset === 'invalid' ? {error: 'not a dataset'} : Array.from({length: 20}, () => ({text: ''}))};
      };
      await collect(store, {token: 'tok', fetch, now});
      assert.equal(starts, 1, dataset);
      assert.equal(spent(store, now), 0.1, dataset);
    } finally { db.close(); }
  }
});

test("Apify's own monthly limit: nothing starts while it's used up, its reason is kept, and the daily run resumes after the reset", async () => {
  const db = database(':memory:'), store = new Store(db), resets = Date.parse('2026-11-19T23:59:59.999Z');
  try {
    put(store, 'apify', {on: true, cap: 20, searches: 2});
    const started: string[] = [];
    const used = async (url: string) => { if (url.endsWith('/users/me/limits')) return {ok: true, status: 200, json: async () => ({data: {current: {monthlyUsageUsd: 19.02}, limits: {maxMonthlyUsageUsd: 19}, monthlyUsageCycle: {endAt: '2026-11-19T23:59:59.999Z'}}})};
      started.push(url); return {ok: false, status: 403, json: async () => ({error: {type: 'platform-feature-disabled', message: 'Monthly usage hard limit exceeded'}})}; };
    const r = await collect(store, {token: 'tok', fetch: used as any, now});
    assert.equal(r.ran, false); assert.match((r as any).why, /monthly limit \(\$19\) is used up; it resets/);
    assert.deepEqual(started, [], 'no run is started only to be refused');
    assert.match(apifyStopped(store, now)!, /monthly limit is used up, so collection waits until it resets/);
    assert.equal(await apifyTick(store, now + 3600000), null, 'the daily run waits');
    assert.equal(apifyStopped(store, resets + 2000), null, 'and resumes by itself once the limit resets');
    // Without the limits answer, a refusal keeps Apify's reason.
    const refusing = async (url: string) => url.endsWith('/users/me/limits') ? {ok: false, status: 500, json: async () => ({})} : used(url);
    await collect(store, {token: 'tok', fetch: refusing as any, now: now + 86400000});
    const last = (JSON.parse((db.prepare("SELECT value_json v FROM app_settings WHERE key='apify_last'").get() as any).v)).runs;
    assert.equal(last[0].error, 'Apify said 403: Monthly usage hard limit exceeded');
  } finally { db.close(); }
});

test("the cap goes by Apify's own usage: Studio's higher count holds nothing back, and Apify's figure still stops at the cap", async () => {
  const db = database(':memory:'), store = new Store(db); let used = 3, starts = 0;
  const runs = asRuns(async () => { starts++; return {ok: true, status: 200, json: async () => []}; });
  const fetch = async (url: string, init: any) => url.endsWith('/users/me/limits')
    ? {ok: true, status: 200, json: async () => ({data: {current: {monthlyUsageUsd: used}, limits: {maxMonthlyUsageUsd: 29}}})} : runs(url, init);
  try {
    put(store, 'post_searches', ['data engineer']);
    put(store, 'apify', {on: true, cap: 20, searches: 1, jobs: true});
    put(store, 'apify_spend', {month: '2026-11', usd: 19.9948}); // what Studio had counted
    const r = await collect(store, {token: 'tok', fetch: fetch as any, now}) as any;
    assert.ok(starts > 0 && [...r.runs, ...r.ads].every((x: any) => !x.held), JSON.stringify(r));
    assert.equal(spent(store, now), 3, "Apify's figure, plus what these runs returned (nothing)");
    used = 20; starts = 0;
    const full = await collect(store, {token: 'tok', fetch: fetch as any, now}) as any;
    assert.equal(starts, 0); assert.ok([...full.runs, ...full.ads].every((x: any) => x.held === 'the $20 monthly cap'), JSON.stringify(full));
  } finally { db.close(); }
});
