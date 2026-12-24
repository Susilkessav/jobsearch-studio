import {approveFixtureResume} from './approved-artifact.ts';
// Auto-apply in Studio's own browser: jobs go only to the browser you chose; the runner's copy of the extension is
// marked and allowed on job sites without touching the original; and a real hidden Chromium, started for a due job,
// loads that copy, takes the job and reports back (here against this test's own server, so nothing leaves the machine).
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {enroll, managedExtensionVersion, shotFile} from '../../apps/server/src/auto.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {runnerExtension, runnerTick, stopRunner, watchRuns} from '../../apps/server/src/runner.ts';

test("Runner: the extension copy is marked and allowed on job sites; the original is untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), 'runner-ext-'));
  try {
    runnerExtension(join(dir, 'ext'), 4999);
    const copy = JSON.parse(readFileSync(join(dir, 'ext/manifest.json'), 'utf8')), original = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
    assert.deepEqual([copy.version_name, copy.host_permissions.includes('https://*/*'), copy.host_permissions.includes('http://127.0.0.1:4999/*'), copy.version], ['runner', true, true, original.version]);
    assert.deepEqual([original.version_name, original.host_permissions.includes('https://*/*')], ['early preview', false]);
    assert.match(readFileSync(join(dir, 'ext/background.js'), 'utf8'), /127\.0\.0\.1:4999\/api\/v1/);
    assert.equal(existsSync(join(dir, 'ext/filler.js')), true, 'the same filling code');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

// A time limit, so a browser that won't start fails this test instead of holding up the whole suite.
test("Runner: a due job goes only to the browser you chose, and Studio's own browser takes it and reports", {timeout: 150000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'runner-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const app = await createApp(store); await app.listen({host: '127.0.0.1', port: 0});
  const port = (app.server.address() as AddressInfo).port, host = `127.0.0.1:${port}`;
  // A job with an approved resume, due at once. Its posting is on .invalid, a name that never exists, so nothing is
  // reached. (Before that, it was this server's front page: a run now opens only an address that is one job's posting.)
  store.enqueue('import', 'manual', 'local', {title: 'Software Engineer', company: 'Local Co', location: 'US', text: 'Python and SQL.'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.url',?) WHERE job_id=?").run('https://careers.local-co.invalid/jobs/4455667', jobId);
  enroll(store, jobId, 'APPLY'); approveFixtureResume(store, jobId);
  const state = () => (db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(jobId) as {state: string; reason: string | null});
  const next = (body: object) => app.inject({method: 'POST', url: '/api/v1/auto/next', headers: {host, origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()}, payload: body}).then(r => r.json());
  const settings = (body: object) => app.inject({method: 'PUT', url: '/api/v1/auto/settings', headers: {host}, payload: body});
  const unwatch = watchRuns();
  try {
    await settings({mode: 'trial'});
    assert.equal((await next({runner: true, version: managedExtensionVersion, contract: 2})).none, true, "set to your Chrome: Studio's browser gets nothing");
    await settings({runner: 'studio'});
    // Its site isn't one that may submit by itself, so it is your Chrome's first (decision 4); after 12
    // hours with no Chrome to take it, Studio's own browser does (quiet-correct/conveyor tests cover the split).
    db.prepare('UPDATE auto_apply SET due_at=? WHERE job_id=?').run(Date.now() - 13 * 3600000, jobId);
    assert.equal(state().state, 'scheduled');
    for (const client of [{runner: true}, {runner: true, version: managedExtensionVersion}, {runner: true, version: '0.17.82', contract: 2}]) {
      const old = await next(client);
      assert.equal(old.none, true);
      assert.match(old.reason, /current extension/);
      assert.equal(state().state, 'scheduled', 'an outdated runner cannot consume a queued job');
    }

    await runnerTick(store, port, join(dir, 'runner'));
    const status = (await app.inject({url: '/api/v1/auto/runner', headers: {host}})).json();
    assert.deepEqual([status.where, status.up, status.extensionVersion, status.lastError], ['studio', true, managedExtensionVersion, '']);
    // The copy of the extension asks for work, takes the job, and reports what happened on the page.
    for (let i = 0; i < 300 && ['scheduled', 'running'].includes(state().state); i++) await new Promise(r => setTimeout(r, 200));
    assert.equal(state().state, 'left_for_you', `it ran and reported (${state().reason})`);
    assert.ok(db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='auto_apply'").get(jobId), 'the run is on record');
    assert.deepEqual(db.prepare('SELECT browser,ext_version,submit FROM auto_runs WHERE job_id=?').get(jobId),
      {browser: 'studio', ext_version: managedExtensionVersion, submit: 'no'}, 'the runtime reports the version and ends without Submit');

    await settings({mode: 'off'});
    await runnerTick(store, port, join(dir, 'runner'));
    assert.equal((await app.inject({url: '/api/v1/auto/runner', headers: {host}})).json().up, false, 'Off closes the browser');
  } finally { rmSync(shotFile(jobId), {force: true}); unwatch(); await stopRunner(); await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
