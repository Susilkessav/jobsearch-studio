import {managedExtensionVersion} from '../../apps/server/src/auto.ts';
// A Greenhouse job on a company's own page (1.9, docs/UNIVERSAL-APPLYING.md). Before, any HTTPS link with a numeric
// gh_jid counted as Tested, even with no Greenhouse form on the page. Now the page's report must show Greenhouse's own
// form for that posting. Which browser fills it hasn't changed, and pausing Greenhouse covers these forms too.
import test from 'node:test';
import assert from 'node:assert/strict';
import {siteOf, testedSite} from '../../apps/server/src/auto.ts';
import {autoFixture, gh} from './auto-fixture.ts';

const PAGE = 'https://careers.acme.example/job/8402093/apply/?gh_jid=8402093';
const FRAME = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=8402093';

test('a numeric gh_jid alone is not Tested; a real Greenhouse address still is', () => {
  for (const u of [PAGE, 'https://evil.example/?gh_jid=1', `${FRAME.replace('job-boards.greenhouse.io', 'job-boards.greenhouse.io.evil.example')}&gh_jid=1`]) assert.equal(testedSite(u), false, u);
  for (const u of [FRAME, gh('acme')]) assert.equal(testedSite(u), true, u);
  assert.notEqual(siteOf(PAGE).kind, 'tested'); assert.match(siteOf(PAGE).say, /Greenhouse/); assert.equal(siteOf(PAGE).block, null);
});

test('it is armed only when the page shows Greenhouse\'s form for that posting; its own browser still fills it', async () => {
  const f = await autoFixture({mode: 'on', standing: true, runner: 'studio'});
  try {
    const id = await f.add('Acme', PAGE);
    const start = async () => { f.clock.t += 6 * 60000; await f.act(id, 'schedule'); assert.equal((await f.next()).none, true, 'not your Chrome: as before'); const run = await f.next({runner: true, version: managedExtensionVersion, contract: 2}); assert.equal(run.jobId, id); return run; };
    const run = await start();
    assert.ok(run.grant, 'it may get a clearance, which the form still has to earn');
    for (const [say, b] of [
      ['the link alone', {}],
      ['a word without a frame', {formSystem: 'greenhouse'}],
      ['another posting', {formSystem: 'greenhouse', frameUrl: FRAME.replace('8402093', '8402094')}],
      ['not Greenhouse', {formSystem: 'greenhouse', frameUrl: FRAME.replace('greenhouse.io', 'greenhouse.io.evil.example')}],
      ['a name that only ends like it', {formSystem: 'greenhouse', frameUrl: FRAME.replace('job-boards.greenhouse.io', 'evilgreenhouse.io')}],
      ['not HTTPS', {formSystem: 'greenhouse', frameUrl: FRAME.replace('https', 'http')}],
      ['a Greenhouse page with no posting', {formSystem: 'greenhouse', frameUrl: 'https://www.greenhouse.io/careers'}],
    ] as const) {
      const r = await f.ready(run, {url: PAGE, ...b});
      assert.equal(r.ok, false, say); assert.ok(!r.dispatchId, say);
      assert.equal(r.code, ['another posting', 'a name that only ends like it'].includes(say) && r.code === 'identity_conflict' ? r.code : 'identity_unknown', say);
    }
    const r = await f.ready(run, {url: PAGE, formSystem: 'greenhouse', frameUrl: FRAME});
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(f.dispatch(r.dispatchId).url, FRAME, 'the form itself is what is recorded, so a wrong sample pauses Greenhouse');
    assert.equal((await f.press(run, r.dispatchId)).ok, true);
    assert.equal((await f.post(`/jobs/${id}/submitted`, {evidence: 'confirmation_page', attempt: r.attempt, url: PAGE, text: 'Your application has been submitted.'})).status, 200, 'its confirmation page is still recognised');
  } finally { await f.close(); }
});

test('pausing Greenhouse covers a form on a company page: no clearance, no arming, no press', async () => {
  const f = await autoFixture();
  const pause = (action: string) => f.post('/auto/trust/Greenhouse', {action}, {});
  try {
    const id = await f.add('Acme', PAGE); await f.act(id, 'schedule');
    const run = await f.next(); assert.ok(run.grant);
    const proof = {url: PAGE, formSystem: 'greenhouse', frameUrl: FRAME};
    await pause('pause');
    let r = await f.ready(run, proof); assert.deepEqual([r.ok, r.code], [false, 'site_paused']);
    r = await f.ready(run, {url: PAGE}); assert.deepEqual([r.ok, r.code], [false, 'identity_unknown'], 'and without the proof, not at all');
    await pause('resume'); r = await f.ready(run, proof); assert.equal(r.ok, true, JSON.stringify(r));
    await pause('pause'); const p = await f.press(run, r.dispatchId);
    assert.deepEqual([p.ok, p.code], [false, 'site_paused']);
    await f.report(run, 'aborted', {dispatchId: r.dispatchId, submit: 'no', code: p.code, reason: p.why});
    f.clock.t += 6 * 60000; await f.act(id, 'retry'); assert.equal((await f.next()).grant, null, 'paused: no clearance');
  } finally { await pause('resume'); await f.close(); }
});

test('you can approve and queue a packet for one, only with the same proof', async () => {
  const f = await autoFixture({mode: 'on', standing: false});
  try {
    const id = await f.add('Acme', PAGE), path = `/jobs/${id}/auto/packet`;
    const packet = async (action: string) => f.post(path, {id: (await f.get(path)).review.id, action}, {});
    const proof = {url: PAGE, formSystem: 'greenhouse', frameUrl: FRAME};
    await f.act(id, 'schedule'); let run = await f.next();
    assert.equal((await f.ready(run, {url: PAGE})).reviewAvailable, undefined, 'not proven: not even offered for review');
    await f.report(run, 'left_for_you');
    await f.act(id, 'schedule'); run = await f.next(); await f.ready(run, proof); await f.report(run, 'would_submit');
    await packet('approve'); assert.equal((await packet('queue')).status, 200);
    run = await f.next(); assert.ok(run.grant);
    assert.equal((await f.ready(run, proof)).ok, true);
  } finally { await f.close(); }
});
