// Steady applying phase 6 (docs/archive/STEADY-APPLYING.md): proof and sampling. Fill types a dropped value once more
// and names one that still won't hold; each sent application says how sure Studio is it arrived; 1 in 10 of Studio's
// own submissions is shown for a "Right?", and a No pauses automatic submission on that site until you resume it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Fastify from 'fastify';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes, testedSite} from '../../apps/server/src/auto.ts';
import {proofOf} from '../../apps/server/src/pipeline.ts';
import {sampleRoutes, samples} from '../../apps/server/src/samples.ts';

test('a value the page drops is typed once more; one that never holds is named', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // City clears itself once (a redraw); Title clears itself every time.
    await page.setContent(`<form id="application-form">
      <label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
      <label for="email">Email</label><input id="email"><label for="resume">Resume</label><input id="resume" type="file">
      <label for="city">City</label><input id="city"><label for="title">Current Title</label><input id="title"></form>
      <script>let once = 0; document.getElementById('city').addEventListener('input', e => { if (!once++) setTimeout(() => { e.target.value = ''; }, 50); });
      document.getElementById('title').addEventListener('input', e => setTimeout(() => { e.target.value = ''; }, 50));</script>`);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(() => (window as any).studioFill({answers: {'city': 'Boston', 'current title': 'Data Engineer'}, settleMs: 300}));
    const row = (l: string) => r.fields.find((f: any) => f.label === l);
    assert.equal(row('City').status, 'filled', JSON.stringify(row('City')));
    assert.match(row('City').note, /typed it again and it held/);
    assert.equal(await page.inputValue('#city'), 'Boston');
    assert.equal(row('Current Title').status, 'changed');
    assert.match(row('Current Title').note, /Didn't hold: the page shows "" , Studio filled "Data Engineer"|Didn't hold: the page shows "", Studio filled "Data Engineer"/);
  } finally { await browser.close(); }
});

test('proof ladder and the morning sample: 1 in 10, and a No pauses that site', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  const add = async (n: number) => { store.enqueue('import', 'manual', `j${n}`, {title: 'Data Engineer', company: `Co ${n}`, location: 'US', text: 'Python.'});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === `Co ${n}`)!.id; };
  autoRoutes(app, store); sampleRoutes(app, store);
  try {
    const ids: string[] = []; for (let n = 0; n < 10; n++) ids.push(await add(n));
    const gh = (n: number) => `https://job-boards.greenhouse.io/co${n}/jobs/${n + 1}`;
    // The ladder, strongest first.
    assert.equal(proofOf(store, ids[0]), null, 'nothing sent');
    store.event(ids[0], 'submitted', {evidence: 'user_report'}); assert.equal(proofOf(store, ids[0])!.level, 'yours');
    db.prepare("INSERT INTO auto_dispatches (id,job_id,url,packet_json,state,armed_at) VALUES ('d-x',?,?,NULL,'pending',?)").run(ids[1], gh(1), Date.now());
    assert.equal(proofOf(store, ids[1])!.level, 'pressed');
    store.event(ids[2], 'submitted', {evidence: 'confirmation_page'}); assert.equal(proofOf(store, ids[2])!.level, 'page');
    store.event(ids[2], 'submitted', {evidence: 'email'}); assert.equal(proofOf(store, ids[2])!.level, 'email', 'the email beats the page');
    db.prepare("DELETE FROM auto_dispatches").run();

    // Ten of Studio's own submissions yesterday: one to check, the same one on every reload.
    for (let n = 0; n < 10; n++) db.prepare("INSERT INTO auto_dispatches (id,job_id,url,packet_json,state,armed_at) VALUES (?,?,?,?,'confirmed',?)")
      .run(`d${n}`, ids[n], gh(n), JSON.stringify({answers: [{id: 'q', label: 'How did you hear?', value: 'LinkedIn'}], resumeSha256: 'a'.repeat(64), coverPdfSha256: null}), Date.now() - 3600000);
    const s = samples(store); assert.equal(s.length, 1); assert.deepEqual(samples(store).map(x => x.jobId), s.map(x => x.jobId));
    assert.deepEqual(s[0].answers, [{label: 'How did you hear?', value: 'LinkedIn'}]);
    const url = s[0].url;
    assert.equal(testedSite(url), true, 'Greenhouse submits by itself');
    const no = (await app.inject({method: 'POST', url: `/api/v1/samples/${s[0].jobId}`, payload: {ok: false, note: 'wrong school'}})).json();
    assert.equal(no.paused, 'Greenhouse');
    assert.equal(testedSite(url), false, 'paused: nothing submits by itself there');
    assert.equal(samples(store).length, 0, 'checked once');
    const t = (await app.inject({url: '/api/v1/auto/trust'})).json();
    assert.match(t.paused[0].why, /wrong school/);
    await app.inject({method: 'POST', url: '/api/v1/auto/trust/Greenhouse', payload: {action: 'resume'}});
    assert.equal(testedSite(url), true, 'resumed');
  } finally { await app.close(); db.close(); }
});
