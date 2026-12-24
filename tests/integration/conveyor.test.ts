import {managedExtensionVersion} from '../../apps/server/src/auto.ts';
import {approveFixtureResume} from './approved-artifact.ts';
// Steady applying phase 3 (docs/archive/STEADY-APPLYING.md): the tab conveyor. With Runs in set to Studio's own browser,
// it gets the sites that may submit by themselves and your Chrome gets the rest, so their filled forms wait in your
// Chrome's "Ready to submit" group with a note on the page (owner's decision 4). Set to your Chrome, nothing changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Fastify from 'fastify';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes} from '../../apps/server/src/auto.ts';

test('Studio\'s browser gets Tested sites, your Chrome the rest; a job Chrome left 12 hours goes to Studio\'s browser', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (company: string, url: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'US', text: 'Python', url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  const gh = await add('Acme', 'https://job-boards.greenhouse.io/acme/jobs/1');
  const ash = await add('Beta', 'https://jobs.ashbyhq.com/beta/0a1b2c3d-0000-4000-8000-000000000001/application');
  const late = await add('Gamma', 'https://jobs.lever.co/gamma/0a1b2c3d-0000-4000-8000-000000000002');
  const t = Date.now(), app = Fastify(); autoRoutes(app, store, () => t, () => 'key');
  const ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  const due = (id: string, at: number) => { approveFixtureResume(store, id); return db.prepare("INSERT INTO auto_apply (job_id,verdict,state,due_at,created_at,updated_at) VALUES (?,'APPLY','scheduled',?,?,?)").run(id, at, at, at); };
  const next = async (runner: boolean) => (await app.inject({method: 'POST', url: '/api/v1/auto/next', headers: ext, payload: runner ? {runner: true, version: managedExtensionVersion, contract: 2} : {}})).json();
  try {
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'trial', runner: 'chrome'}});
    due(gh, t - 1000); due(ash, t - 2000);
    assert.equal((await next(true)).none, true, 'set to your Chrome: Studio\'s browser gets nothing, as before');
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {runner: 'studio'}});
    assert.equal((await next(true)).jobId, gh, 'a Tested site goes to Studio\'s browser');
    assert.equal((await next(false)).jobId, ash, 'an untrusted site goes to your Chrome, where its filled tab can wait');
    due(late, t - 13 * 3600000);
    assert.equal((await next(true)).jobId, late, 'after 12 hours with no Chrome to take it, Studio\'s browser does');
  } finally { await app.close(); db.close(); }
});

test('the note on a filled form: what Studio did, and a button for the next ready tab', async () => {
  const src = readFileSync('extension/sidepanel.js', 'utf8'), fn = /function readyNote\(note\) \{[\s\S]*?\n\}/.exec(src)![0];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<form><input name="first_name"></form>');
    const sent = await page.evaluate(`(() => { const sent = []; window.chrome = {runtime: {sendMessage: m => sent.push(m)}}; ${fn};
      readyNote('Studio filled this (14 fields, nothing required open) and checked it. Look it over and press Submit.');
      readyNote('drawn twice, shown once');
      [...document.querySelectorAll('#studio-ready button')].find(b => /Next ready tab/.test(b.textContent)).click();
      return {notes: document.querySelectorAll('#studio-ready').length, text: document.getElementById('studio-ready').textContent, sent}; })()`) as any;
    assert.equal(sent.notes, 1);
    assert.match(sent.text, /drawn twice/);
    assert.deepEqual(sent.sent, [{studioNextReady: true}]);
    assert.equal(await page.inputValue('input[name=first_name]'), '', 'the note touches nothing on the form');
  } finally { await browser.close(); }
});
