// Whole-Studio plan, phase 1: logic errors found in the audit. A marketing or text-message opt-in is never
// remembered; an amount never answers a yes/no pay question, nor pay in another currency; a schedule says its date, or
// that Auto-apply is Off; hiring posts follow the jobs' US-or-India and sponsorship rules; Apify stops after 3 days of
// refusing every search.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {learn} from '../../apps/server/src/learn.ts';
import {approvalProblem, optIn} from '../../apps/server/src/answers.ts';
import {dueSay} from '../../apps/server/src/auto.ts';
import {leadOut} from '../../apps/server/src/posts.ts';
import {apifySettings, apifyStopped, apifyTick, collect} from '../../apps/server/src/apify.ts';

const put = (store: Store, k: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(k, JSON.stringify(v));

test('opt-ins to marketing or texts are never learned; a marketing skill question still is', async () => {
  const store = new Store(database(':memory:')), app = Fastify(), now = Date.now();
  learn(app, store, () => now);
  put(store, 'learn_edits_until', now + 86400000);
  const r = (await app.inject({method: 'POST', url: '/api/v1/learn-edits', payload: {edits: [
    {kind: 'answer', label: 'You can choose to receive recruitment marketing communications from us. Select yes if you wish to receive email communications.', value: 'Yes'},
    {kind: 'answer', label: 'By selecting YES, I consent to receive recruiting SMS messages from Acme', value: 'Yes'},
    {kind: 'answer', label: 'Do you have marketing experience?', value: 'No'}]}})).json();
  assert.deepEqual(r.saved, ['Do you have marketing experience?']);
  assert.deepEqual(r.skipped.map((s: any) => s.why), ['a marketing or text-message opt-in', 'a marketing or text-message opt-in']);
  assert.equal(optIn('I would like to receive updates from a recruiter about this job via SMS.'), true);
});

test('an approved salary is refused for a yes/no about pay, another currency or hourly; a plain wording keeps it', () => {
  assert.equal(approvalProblem("Can you confirm you've reviewed the compensation band and are comfortable proceeding?", '90000'), 'This asks for a yes or no.');
  assert.equal(approvalProblem('Is your compensation expecation aligned with the base salary listed in the JD?', '90000'), 'This asks for a yes or no.');
  assert.match(approvalProblem('What is your expected annual salary in ZAR?', '90000')!, /another period or currency/);
  assert.match(approvalProblem('What is your requested salary or hourly compensation?', '90000')!, /another period or currency/);
  assert.equal(approvalProblem('What is your desired base salary?', '90000'), null);
});

test('a scheduled job says its date when overdue, and waits when Auto-apply is Off', () => {
  const store = new Store(database(':memory:')), now = Date.parse('2026-12-09T15:00:00Z');
  assert.match(dueSay(store, now - 2 * 86400000, now), /^overdue since Dec 7, .*: goes at the next run$/);
  assert.match(dueSay(store, now + 3600000, now), /^goes Dec 9, /);
  put(store, 'auto_mode', 'off');
  assert.equal(dueSay(store, now - 86400000, now), 'waiting: Auto-apply is Off');
});

test('hiring post openings: outside the US and India, or saying no sponsorship, are not offered', () => {
  assert.equal(leadOut({location: 'Vienna'}), 'abroad');
  assert.equal(leadOut({location: 'Remote', posters: [{text: 'Hiring ML engineers, remote in Europe'}]}), 'abroad');
  assert.equal(leadOut({location: 'Remote', posters: [{text: 'Hiring ML engineers, remote (US only)'}]}), null);
  assert.equal(leadOut({location: 'Bengaluru, India'}), null);
  assert.equal(leadOut({location: null, noSponsorship: true}), 'no sponsorship');
  assert.equal(leadOut({location: 'New York, NY'}), null);
});

test('Apify: after 3 days of refusing every search, the daily run stops and says so; Collect now still runs', async () => {
  const store = new Store(database(':memory:')), day = 86400000, start = Date.parse('2026-12-01T15:00:00Z');
  put(store, 'post_searches', ['data engineer']);
  put(store, 'apify', {...apifySettings(store), on: true, searches: 1, jobs: false});
  let calls = 0; const refuse = async () => { calls++; return {ok: false, status: 403, json: async () => ({})}; };
  for (let i = 0; i < 3; i++) { assert.equal(apifyStopped(store), null); await collect(store, {token: 't', fetch: refuse, now: start + i * day}); }
  assert.match(apifyStopped(store)!, /refused every search 3 days in a row/);
  const before = calls;
  assert.equal(await apifyTick(store, start + 3 * day), null, 'the daily run stops');
  assert.equal(calls, before);
  const ok = async () => ({ok: true, status: 201, json: async () => ({data: {id: 'r', status: 'SUCCEEDED', defaultDatasetId: 'd'}})});
  const fetch = async (url: string) => /datasets/.test(url) ? {ok: true, status: 200, json: async () => []} : ok();
  await collect(store, {token: 't', fetch, now: start + 3 * day});
  assert.equal(apifyStopped(store), null, 'a search Apify ran resets the count');
});
