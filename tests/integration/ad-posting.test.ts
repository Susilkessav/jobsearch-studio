// A posting found for an ad is its own job (UNIVERSAL-APPLYING.md 1.13, cause R22). Before, it became the ad's
// link: the ad's resume, approvals and place in the queue were used for a posting that only matched by name, title and
// place. Now it is imported as its own job (or Studio's own copy is used), both are shown, the ad can't run, and once
// one of the two is applied to, the other can't be. Made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {approveFixtureResume} from './approved-artifact.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoTick, enroll} from '../../apps/server/src/auto.ts';
import {deckOrder} from '../../apps/server/src/deck.ts';
import {laneCandidates} from '../../apps/server/src/lanes.ts';
import {picksToSearch, resolveJob, resolveRoutes, toResolve} from '../../apps/server/src/resolve.ts';
import {alreadyApplied, applyUrl} from '../../apps/server/src/stage.ts';
import {autoTarget} from '../../apps/server/src/target.ts';

const AD = 'https://www.linkedin.com/jobs/view/data-engineer-at-acme-4447000001', OWN = 'https://job-boards.greenhouse.io/acme/jobs/123';
const post = {id: 123, title: 'Data Engineer', location: {name: 'Austin, TX'}, content: 'Data Engineer. Python and SQL.', absolute_url: OWN, company_name: 'Acme'};
const api: Record<string, unknown> = {'https://boards-api.greenhouse.io/v1/boards/acme': {name: 'Acme'},
  'https://boards-api.greenhouse.io/v1/boards/acme/jobs': {jobs: [post]}, 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123': post};
const get = async (url: string) => { if (!(url in api)) throw new Error('Source returned HTTP 404.'); return {body: JSON.stringify(api[url]), url, status: 200}; };
async function setup() {
  const db = database(':memory:'), store = new Store(db), worker = new Worker(store, get as any);
  const run = async () => { for (let t = store.claim('t'); t; t = store.claim('t')) if (t.kind === 'import') await worker.run(t); };
  const add = async (url: string, more: object = {}) => { store.enqueue('import', 'manual', url, {title: 'Data Engineer', company: 'Acme', location: 'Austin, TX', text: 'Data Engineer\nPython and SQL.', url, ...more}); await run();
    return store.jobs().find(j => j.url === url)!.id; };
  const row = (id: string) => db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(id) as {state: string; reason: string} | undefined;
  const dealt = () => deckOrder(store, 'any').map(j => j.id);
  return {db, store, run, add, row, dealt};
}

test('A posting found for an ad is imported as its own job; nothing of the ad’s is used for it', async () => {
  const {db, store, run, add, row, dealt} = await setup(), app = Fastify(); resolveRoutes(app, store, get);
  try {
    const ad = await add(AD); enroll(store, ad, 'APPLY', Date.now()); approveFixtureResume(store, ad); store.event(ad, 'deck_pick', {});
    db.prepare("UPDATE auto_apply SET state='left_for_you', reason='Apply yourself: this is a LinkedIn job page' WHERE job_id=?").run(ad);
    const r = await resolveJob(store, ad, get);
    assert.equal(r.found, OWN);
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE kind='employer_link'").pluck().get(), 0, "it isn't the ad's link");
    assert.equal(applyUrl(store, ad), AD); assert.equal(autoTarget(store, ad).url, null);
    assert.equal(row(ad)!.state, 'left_for_you', 'the ad never goes back into the queue'); assert.match(row(ad)!.reason, /^Apply yourself: .*its own job/);
    autoTick(store); assert.equal(row(ad)!.state, 'left_for_you');
    assert.ok(db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='employer_search'").get(ad), 'the search is kept');
    assert.deepEqual([toResolve(store, Date.now() + 30 * 86400000), picksToSearch(store, Date.now() + 30 * 86400000)], [[], []], 'found: not searched again');

    await run();
    const own = store.jobs().find(j => j.url === OWN)!.id; assert.notEqual(own, ad);
    const t = autoTarget(store, own); assert.equal(t.url && t.key, 'greenhouse:acme:123');
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE job_id=? AND kind IN ('deck_pick','resume_linked')").pluck().get(own), 0, 'nothing is approved or picked for it');
    assert.equal(row(own), undefined, 'and it is not queued');
    const other = async (id: string) => (await app.inject({url: `/api/v1/jobs/${id}/same-opening`})).json().jobs.map((j: any) => [j.id, j.ad]);
    assert.deepEqual([await other(ad), await other(own)], [[[own, false]], [[ad, true]]], 'each shows the other');
    // Lane C never picks it by itself while you have the ad in hand, and it meets every rule of its own otherwise.
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('auto_mode','\"on\"')").run();
    store.event(own, 'triage', {verdict: 'APPLY', priority: 'HIGH (80/100)'});
    assert.deepEqual(laneCandidates(store), []);
    assert.ok(dealt().includes(own), "applying to the ad doesn't take the choice away");
    db.prepare('DELETE FROM auto_apply WHERE job_id=?').run(ad); db.prepare('UPDATE artifacts SET approved_at=NULL').run(); db.prepare("DELETE FROM job_events WHERE job_id=? AND kind IN ('resume_linked','deck_pick')").run(ad);
    assert.deepEqual(laneCandidates(store), [own]);

    // Only one can be applied to.
    store.event(ad, 'submitted', {evidence: 'user_report'});
    assert.deepEqual([alreadyApplied(store, own)?.id, alreadyApplied(store, own)?.how], [ad, 'same posting']);
    store.event(ad, 'submission_undone', {}); store.event(ad, 'status', {status: 'saved'});
  } finally { await app.close(); db.close(); }
});

test('A posting Studio already has is used; the Deck shows both until one is chosen', async () => {
  const {db, store, run, add, dealt} = await setup();
  try {
    const own = await add(OWN), ad = await add(AD), tasks = () => db.prepare('SELECT count(*) FROM tasks').pluck().get();
    const before = tasks(), asked: string[] = [], r = await resolveJob(store, ad, async u => { asked.push(u); return get(u); });
    assert.deepEqual([r.found, r.how, asked, tasks()], [OWN, 'a posting Studio already has', [], before], 'nothing fetched or imported');
    assert.deepEqual(dealt().sort(), [own, ad].sort(), 'both');
    store.event(own, 'prepare_batch', {batch: 'deck-x', verdict: 'APPLY'});
    assert.deepEqual(dealt(), [], 'you chose the posting: its ad is not dealt');
    db.prepare("DELETE FROM job_events WHERE kind='prepare_batch'").run();
    store.event(ad, 'prepare_batch', {batch: 'deck-x', verdict: 'APPLY'});
    assert.deepEqual(dealt(), [own], 'you chose the ad: its posting still needs your own choice');
    store.event(own, 'submitted', {evidence: 'email'});
    assert.deepEqual([alreadyApplied(store, ad)?.id, alreadyApplied(store, ad)?.how], [own, 'same posting']);
    await run();
  } finally { db.close(); }
});

test('An import that the resolver starts never brings back a job you dismissed, and never reads Workday', async () => {
  const {db, store, run, add} = await setup();
  try {
    const own = await add(OWN); store.userState(own, 'dismissed', store.job(own)!.userRevision);
    const ad = await add(AD); await resolveJob(store, ad, get);
    // The import itself, as it runs when the posting wasn't a job yet when it was found.
    store.enqueue('import', 'resolver', OWN, {url: OWN, company: 'Acme'}); await run();
    assert.equal(store.job(own)!.userState, 'dismissed');
    store.enqueue('import', 'manual', 'pasted again', {url: OWN}); await run();
    assert.equal(store.job(own)!.userState, 'saved', 'a link you paste still does');
    const wd = await add('https://wdco.wd5.myworkdayjobs.com/Ext/job/Austin-TX/Data-Engineer_R123456', {company: 'Wdco'});
    const wdAd = await add(AD.replace('acme', 'wdco').replace('001', '002'), {company: 'Wdco'}), asked: string[] = [];
    assert.equal((await resolveJob(store, wdAd, async u => { asked.push(u); return get(u); })).found, store.job(wd)!.url);
    assert.deepEqual([asked, db.prepare("SELECT count(*) FROM tasks WHERE kind='import' AND entity_id='resolver' AND input_key LIKE '%myworkday%'").pluck().get()], [[], 0], 'the job you have is used, and nothing is asked of Workday');
  } finally { db.close(); }
});
