// To decide: the fit check's skips and second copies of one listing are out of the Inbox's list and its
// count (half of 1,008 were skips; 39 were copies), the skips one chip away; the Deck deals one listing once; and
// Startups names a lead source that has stopped (SEC Form D and Apify had failed for a week, said only in Settings).
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {firstListings, listingOf, toDecide} from '../../apps/server/src/counts.ts';
import {sourceProblems} from '../../apps/server/src/startups.ts';

const TEXT = 'Requirements\nExperience with Python, SQL and Airflow data pipelines.\n0-2 years of experience.';

test('listingOf: one role, one employer, one place', () => {
  const j = (company: string, title: string, location: string) => ({company, title, location});
  assert.equal(listingOf(j('Whatnot', 'Software Engineer, 2027 New Grad', 'New York, NY')), listingOf(j('whatnot', 'Software Engineer 2027 New Grad', 'New York, NY ')));
  assert.notEqual(listingOf(j('Toyota', 'Software Engineer', 'Plano, TX')), listingOf(j('Toyota', 'Software Engineer', 'Ann Arbor, MI')), 'another city is another listing');
  assert.deepEqual(firstListings([j('A', 'X', 'Boston'), j('A', 'X', 'Boston'), j('A', 'X', 'Austin')]).map(x => x.location), ['Boston', 'Austin']);
});

test('the Inbox leaves out fit-check skips and copies, and its count agrees', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9';
  const db = database(':memory:'), store = new Store(db);
  const rows: [string, string, string][] = [['Data Engineer I', 'Acme', 'Boston, MA, US'], ['Data Engineer I', 'Acme', 'Boston, MA, US'],
    ['Data Engineer I', 'Acme', 'Austin, TX, US'], ['Software Engineer I', 'Beta', 'Boston, MA, US']];
  for (const [i, [title, company, location]] of rows.entries()) {
    store.enqueue('import', 'manual', `j${i}`, {url: `https://careers.example/${i}`, title, company, location, text: `${title}\n${TEXT}`});
    await new Worker(store).run(store.claim('t')!);
  }
  const beta = store.jobs().find(j => j.company === 'Beta')!.id, app = await createApp(store);
  db.prepare("INSERT INTO job_events (id,event_key,job_id,kind,details_json,created_at) VALUES ('t1','t1',?,'triage',?,?)").run(beta, JSON.stringify({verdict: 'SKIP'}), Date.now());
  try {
    const get = async (url: string) => { const r = await app.inject(url); assert.equal(r.statusCode, 200, r.body); return r.json(); };
    const list = await get('/api/v1/jobs?view=relevant&limit=100');
    assert.deepEqual(list.jobs.map((j: any) => j.location).sort(), ['Austin, TX, US', 'Boston, MA, US'], 'Acme twice (two cities), its copy and Beta out');
    assert.equal(list.fitSkips, 1, 'how many the fit check skipped, for the "show them" link');
    assert.equal(list.total, toDecide(store).length); assert.equal(list.total, (await get('/api/v1/stats')).inbox, 'one count');
    assert.deepEqual((await get('/api/v1/jobs?view=relevant&fit=skipped')).jobs.map((j: any) => j.company), ['Beta'], 'the chip lists them');
    assert.equal((await get('/api/v1/jobs?limit=100')).total, 4, 'All jobs keeps every record');
    const deck = await get('/api/v1/deck?n=5&where=us&posted=30d');
    assert.deepEqual(deck.cards.map((c: any) => c.location).sort(), ['Austin, TX, US', 'Boston, MA, US'], 'the Deck deals one listing once, never a skip');
  } finally { await app.close(); db.close(); }
});

test('Startups names a lead source that has stopped', () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  try {
    assert.deepEqual(sourceProblems(store, now), [], 'nothing on: nothing to say');
    const put = (key: string, v: object) => db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key, JSON.stringify(v));
    put('formd', {email: 'me@example.com', pausedUntil: now + 3600000, last: {at: now, error: 'Source returned HTTP 403.'}});
    put('apify', {on: true}); put('apify_last', {at: now, runs: [{site: 'linkedin', role: 'x', error: 'Apify said 403'}], refusedDays: 3});
    const p = sourceProblems(store, now);
    assert.deepEqual(p.map(x => x.source), ['SEC Form D', 'Apify (LinkedIn and X posts)']);
    assert.match(p[0].why, /HTTP 403\)?; paused until/); assert.match(p[1].why, /refused every search 3 days/);
  } finally { db.close(); }
});
