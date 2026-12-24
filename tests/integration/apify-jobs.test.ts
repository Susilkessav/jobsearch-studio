// Apify job ads: LinkedIn Jobs and Google Jobs listings for each role search, logged out, inside the monthly cap.
// An ad becomes an import with its text; Google's ad uses the employer's own link over job boards; senior titles,
// ads without text and repeats are skipped; Google's employer-email lookup is never asked for; Google's $0.50 run
// ceiling is reserved and refunded to what the ads cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {JOB_ACTORS, apifySettings, collect, spent, toJobAd} from '../../apps/server/src/apify.ts';

const put = (store: Store, key: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key, JSON.stringify(v));

// Apify's run API as runActor uses it (start, then the run's dataset), around a fake that answers each actor's search.
const asRuns = (actor: (url: string, init: any) => Promise<any>) => { const data = new Map<string, any[]>(); let n = 0;
  return async (url: string, init: any) => {
    const ds = /\/datasets\/([^/]+)\/items/.exec(url); if (ds) return {ok: true, status: 200, json: async () => data.get(ds[1]) || []};
    const r = await actor(url, init); if (!r.ok) return r;
    const id = `d${++n}`; data.set(id, await r.json()); return {ok: true, status: 201, json: async () => ({data: {id: `r${n}`, status: 'SUCCEEDED', defaultDatasetId: id}})};
  }; };

test('an ad becomes an import, at the employer\'s own link when there is one', () => {
  const g = toJobAd('google', {title: 'Data Engineer I', companyName: 'Acme', location: 'Boston, MA', descriptionText: 'Build pipelines in Python.',
    applyUrl: 'https://www.linkedin.com/jobs/view/1?utm_campaign=google', applyLinks: [{board: 'LinkedIn', url: 'https://www.linkedin.com/jobs/view/1'},
      {board: 'Acme', url: 'https://job-boards.greenhouse.io/acme/jobs/42?utm_source=google&gh_src=x'}]});
  assert.deepEqual(g, {url: 'https://job-boards.greenhouse.io/acme/jobs/42?gh_src=x', title: 'Data Engineer I', company: 'Acme', location: 'Boston, MA', text: 'Build pipelines in Python.'});
  const l = toJobAd('linkedin', {url: 'https://www.linkedin.com/jobs/view/data-engineer-at-acme-7', title: 'Data Engineer', companyName: 'Acme', description: 'SQL daily', applyUrl: ''});
  assert.equal(l?.url, 'https://www.linkedin.com/jobs/view/data-engineer-at-acme-7', 'no outside link: the ad itself');
  assert.equal(toJobAd('linkedin', {url: 'https://www.linkedin.com/jobs/view/2', title: 'Senior Data Engineer', companyName: 'Acme', description: 'x'}), null, 'senior titles are skipped');
  assert.equal(toJobAd('google', {title: 'Data Engineer', companyName: 'Acme', applyLinks: [{url: 'https://acme.example/jobs/1'}]}), null, 'no text, no import');
});

test('job ads run with the daily collection, inside the cap, each imported once', async () => {
  const db = database(':memory:'), store = new Store(db), calls: {url: string; body: any}[] = [];
  const fetch = asRuns(async (url: string, init: any) => { calls.push({url, body: JSON.parse(init.body)});
    if (/linkedin-posts|tweet-scraper/.test(url)) return {ok: true, status: 200, json: async () => []};
    if (/valig/.test(url)) return {ok: true, status: 200, json: async () => [{url: 'https://www.linkedin.com/jobs/view/9', title: 'Data Engineer', companyName: 'Acme', description: 'Python and SQL'}]};
    return {ok: true, status: 200, json: async () => [{title: 'Junior Data Engineer', companyName: 'Beta', descriptionText: 'dbt', applyLinks: [{url: 'https://beta.example/careers/1'}]}]}; });
  const now = new Date('2026-11-20T09:00:00').getTime();
  try {
    put(store, 'post_searches', ['data engineer']);
    put(store, 'apify', {...apifySettings(store), on: true, searches: 1});
    const r: any = await collect(store, {token: 'tok', fetch, now});
    const google = calls.find(c => /memo23/.test(c.url))!;
    assert.equal(google.body.enrichEmails, false, 'employer emails are never looked up');
    assert.match(google.url, /maxTotalChargeUsd=0\.5000/, 'Google\'s minimum ceiling, reserved');
    assert.deepEqual(r.ads.map((x: any) => [x.site, x.imported]), [['linkedin', 1], ['google', 1]]);
    const imports = db.prepare("SELECT input_key FROM tasks WHERE kind='import' AND entity_id='apify-jobs' ORDER BY input_key").all().map((x: any) => x.input_key);
    assert.deepEqual(imports, ['https://beta.example/careers/1', 'https://www.linkedin.com/jobs/view/9']);
    assert.equal(spent(store, now).toFixed(4), (JOB_ACTORS.linkedin.perItem + JOB_ACTORS.google.perItem).toFixed(4), 'what the ads cost, not the reserved ceiling');
    // The next day the same ads come back: nothing new is imported.
    const again: any = await collect(store, {token: 'tok', fetch, now: now + 86400000});
    assert.deepEqual(again.ads.map((x: any) => x.imported), [0, 0]);
    // A cap with less room than Google's $0.50 ceiling holds that search back.
    put(store, 'apify', {...apifySettings(store), cap: 0.3});
    const held: any = await collect(store, {token: 'tok', fetch, now: now + 2 * 86400000});
    assert.ok(held.ads.find((x: any) => x.site === 'google').held);
  } finally { db.close(); }
});
