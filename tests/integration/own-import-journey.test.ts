// A job you import is never lost (5 of 9 imports were in neither To decide nor Pipeline): from the
// Import request to Today's list, To decide and Pipeline, whatever its place says. The Deck says when it failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {createApp} from '../../apps/server/src/api.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store, inUs, relevantJob, inYourPlaces} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

const JD = 'About Acme. We build data pipelines in Python and SQL. You will own ETL jobs and dashboards for our teams.';

test('Places: a city and state with no comma is the US; a country code after a city is not', () => {
  for (const location of ['Smithfield VA Finance Building', 'Scottsdale AZ - Technology Center']) assert.ok(inUs({location}), location);
  for (const location of ['Munich DE Office', 'Riyadh', 'Milford Proving Ground']) assert.ok(!inUs({location}), location);
});

test('An imported job stays visible from Import to Pipeline; a failed Deck says so and deals again', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store);
  const post = (key: string, title: string, location: string, company = 'Acme') => app.inject({method: 'POST', url: '/api/v1/imports', headers: {'idempotency-key': key}, payload: {title, company, location, text: JD}});
  const run = async () => { const t = store.claim('t'); if (t) await new Worker(store).run(t); };
  const yours = async () => (await app.inject('/api/v1/imports/yours')).json().imports as any[];
  const browser = await chromium.launch();
  try {
    const first = await post('ext-journey-0001', 'Data Engineer', 'Proving Ground - Bldg 104'); assert.equal(first.statusCode, 202);
    const {taskId} = first.json();
    assert.equal((await yours())[0].state, 'waiting', 'listed before it is read');
    await run();
    const one = (await app.inject(`/api/v1/imports/yours/${taskId}`)).json();
    assert.equal(one.stage, 'To decide'); assert.match(one.note, /Location unclear/);
    const job = store.job(one.jobId);
    assert.ok(!inYourPlaces(job), 'Studio acting on its own still keeps to the US and India'); assert.ok(relevantJob(job));
    assert.equal((await app.inject('/api/v1/jobs?view=relevant&where=us&limit=10')).json().jobs.length, 1, 'in To decide');
    // The same place from a list, not from you, stays hidden.
    store.enqueue('import', 'simplify', 'x', {title: 'Data Engineer', company: 'Beta', location: 'Proving Ground', text: JD}); await run();
    assert.equal((await app.inject('/api/v1/jobs?view=relevant&where=us&limit=10')).json().jobs.length, 1);
    // A skip by the fit check is said, not silent; a second import of the same job is one line.
    await post('ext-journey-0002', 'Data Analyst', 'Austin, TX', 'Gamma'); await run();
    const skipped = (await yours()).find(i => i.company === 'Gamma'); store.event(skipped.jobId, 'triage', {verdict: 'SKIP'});
    assert.equal((await yours()).find(i => i.company === 'Gamma').stage, 'Fit check says skip');
    // Started: it moves to Pipeline and the list follows it.
    store.event(one.jobId, 'prepare_queued', {});
    assert.ok((await app.inject('/api/v1/applications')).json().applications.some((a: any) => a.id === one.jobId), 'in Pipeline');
    const now = (await yours()).find(i => i.jobId === one.jobId); assert.notEqual(now.stage, 'To decide'); assert.match(now.href, /^#application\//);

    const base = await app.listen({host: '127.0.0.1', port: 0}), page = await browser.newPage();
    await page.goto(`${base}/#today`);
    const list = page.getByRole('region', {name: 'Your imports'});
    await list.locator('summary').click(); // one row until you open it
    await list.getByRole('link', {name: 'Acme · Data Engineer'}).waitFor();
    assert.match(await list.innerText(), /Fit check says skip/);
    let down = true; await page.route('**/api/v1/deck?*', r => down ? r.abort() : r.continue());
    await page.goto(`${base}/#deck`);
    await page.getByText("Studio didn't answer").waitFor();
    assert.equal(await page.getByText('No jobs left to deal').count(), 0);
    down = false; await page.getByText("Studio didn't answer").waitFor({state: 'detached', timeout: 15000}); // by itself
  } finally { await browser.close(); await app.close(); db.close(); }
});

test('The extension follows an import and links to the job', () => {
  const panel = readFileSync('extension/sidepanel.js', 'utf8');
  assert.equal(panel.match(/void followImport\(await api\('\/imports'/g)?.length, 2);
  assert.match(panel, /\/imports\/yours\/\$\{encodeURIComponent\(taskId\)\}/);
});
