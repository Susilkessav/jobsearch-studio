// Strictly the US or India: a job counts only when its place shows it. Before, any place not
// on a list of foreign countries passed, so one employer's Riyadh role reached Needs you. The rule decides what is
// relevant, what the open pool and lane C see, and what Auto-apply keeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store, inUs, inYourPlaces} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoTick, enroll} from '../../apps/server/src/auto.ts';
import {createApp} from '../../apps/server/src/api.ts';

test('the place rule: US or India shown, never assumed', () => {
  const t = (location: string, description = '') => inYourPlaces({location, description});
  for (const yes of ['Austin, TX', 'San Francisco', 'United States', 'US-CA-Menlo Park; Sydney, Au', 'Remote - US', 'Bengaluru', 'Hyderabad, India', 'New York, NY or London'])
    assert.equal(t(yes), true, yes);
  for (const no of ['Riyadh', 'Stockholm', 'Toronto, ON, CA', 'London, UK', 'Munich, DE', 'NZ-New Zealand-Remote', 'Remote', ''])
    assert.equal(t(no), false, JSON.stringify(no));
  assert.equal(t('Long Beach', 'Join us at our Long Beach, CA campus'), true, 'a bare city the posting places in a US state');
  assert.equal(t('', 'This role is based in the United States.'), true, 'no place, but the posting says the US');
  assert.equal(t('Remote', 'Remote (US)'), true);
  assert.equal(inUs({location: 'Pune'}), false, 'India is not the US (the deck\'s US switch)');
  // real US places that were dropped. "OR" is Oregon, not the word "or"; Workday's "ST - City"; a city with
  // a work-mode or site suffix.
  for (const yes of ['Portland, OR', 'VA - Reston, 11951 Freedom Dr Ste 900', 'UT - Sandy; UT - Cottonwood heights; FL - Jacksonville',
    'Greater Indianapolis', 'San Bernardino Warehouse', 'Dallas Warehouse', 'Ann Arbor'])
    assert.equal(t(yes), true, yes);
  assert.equal(t('San Carlos  - Hybrid', 'Our office in San Carlos, CA'), true, 'a bare city with a suffix, placed by the posting');
  for (const no of ['DE-Berlin-Trion Building', 'PL-Warsaw-Lixa C', 'Nieuwegein, UT, NL', 'London, GB / Remote', 'San Carlos  - Hybrid', 'CH-Zurich-Observe (Remote)'])
    assert.equal(t(no), false, no);
  // B3: a US city named like one abroad, and the country Georgia.
  for (const yes of ['Paris, TX', 'Dublin, OH', 'London, KY', 'Atlanta, Georgia']) assert.equal(t(yes), true, yes);
  for (const no of ['Tbilisi, Georgia', 'Toronto, CA', 'Toronto, ON, CA', 'Vancouver, CA']) assert.equal(t(no), false, no);
});

test('Auto-apply keeps only US and India jobs', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (company: string, location: string) => { store.enqueue('import', 'simplify', company, {title: 'Software Engineer', company, location, text: 'Python.'});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  try {
    const riyadh = await add('Gulf Co', 'Riyadh'), austin = await add('Texas Co', 'Austin, TX');
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','left_for_you',1,1)").run(riyadh);
    enroll(store, austin, 'APPLY');
    autoTick(store);
    assert.deepEqual(db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(riyadh), {state: 'removed', reason: 'outside your countries'});
    assert.equal((db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(austin) as any).state, 'waiting_resume');
    const stockholm = await add('Nordic Co', 'Stockholm'); enroll(store, stockholm, 'APPLY');
    assert.equal(db.prepare('SELECT 1 FROM auto_apply WHERE job_id=?').get(stockholm), undefined, 'never queued');
  } finally { db.close(); }
});

test('the deck\'s lanes and Pipeline hide a job outside the US and India that was not sent', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store);
  const add = async (company: string, location: string) => { store.enqueue('import', 'simplify', company, {title: 'Software Engineer', company, location, text: 'Python.'});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  try {
    const riyadh = await add('Gulf Co', 'Riyadh'), austin = await add('Texas Co', 'Austin, TX');
    for (const id of [riyadh, austin]) { store.event(id, 'prepare_batch', {batch: 'deck-2026-11-24', verdict: 'APPLY'}); store.event(id, 'answers_saved', {}); }
    const lanes = (await app.inject({url: '/api/v1/deck/progress'})).json().jobs.map((j: any) => j.jobId);
    assert.ok(lanes.includes(austin)); assert.ok(!lanes.includes(riyadh), 'not on the deck');
    const pipe = (await app.inject({url: '/api/v1/applications'})).json().applications.map((a: any) => a.id);
    assert.ok(pipe.includes(austin)); assert.ok(!pipe.includes(riyadh), 'not in Pipeline');
    store.event(riyadh, 'submitted', {evidence: 'user_report'});
    assert.ok((await app.inject({url: '/api/v1/applications'})).json().applications.some((a: any) => a.id === riyadh), 'one already sent stays in your history');
  } finally { await app.close(); db.close(); }
});
