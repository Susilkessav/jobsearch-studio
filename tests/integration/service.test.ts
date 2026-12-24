// Studio as a login service: the LaunchAgent starts ops/up.ts with Studio's own Node from the project folder, finds
// Homebrew's tools, restarts only after a failed exit (up.ts exits 0 when Studio already runs), and logs to data/.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LABEL, plist} from '../../ops/service.ts';

test('Login service plist: valid, the right program, restart only on failure, a log', () => {
  const p = plist('/Users/me/Job & Studio'), f = join(mkdtempSync(join(tmpdir(), 'svc-')), 'a.plist'); writeFileSync(f, p);
  const d = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', f], {encoding: 'utf8'}));
  assert.equal(d.Label, LABEL);
  assert.deepEqual(d.ProgramArguments, ['/Users/me/Job & Studio/node_modules/node/bin/node', '--import', 'tsx', '/Users/me/Job & Studio/ops/up.ts']);
  assert.equal(d.WorkingDirectory, '/Users/me/Job & Studio', 'escaped for XML, read back intact');
  assert.match(d.EnvironmentVariables.PATH, /\/opt\/homebrew\/bin/);
  assert.deepEqual([d.RunAtLoad, d.KeepAlive], [true, {SuccessfulExit: false}]);
  assert.equal(d.StandardErrorPath, '/Users/me/Job & Studio/data/studio.log');
  // Beside install.sh's own tools, those come before Homebrew's.
  const root = mkdtempSync(join(tmpdir(), 'svc-')); mkdirSync(join(root, 'tools')); writeFileSync(join(root, 'tools', 'versions'), ''); writeFileSync(f, plist(join(root, 'app')));
  const e = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', f], {encoding: 'utf8'})).EnvironmentVariables;
  assert.ok(e.PATH.startsWith(`${root}/tools/env/bin:/opt/homebrew/bin:`)); assert.deepEqual([e.TECTONIC_CACHE_DIR, e.PLAYWRIGHT_BROWSERS_PATH], [`${root}/tools/tex`, `${root}/tools/browsers`]);
});

// the service started while a terminal's npm run up held the port, exited 0, and launchd never brought it back
// when that copy stopped. Under the service up.ts now waits; from a terminal it still exits at once.
test('ops/up.ts: from a terminal it leaves a running Studio alone; under the service it waits to take over', async () => {
  const {createServer} = await import('node:http'), {spawn} = await import('node:child_process');
  const fake = createServer((_, res) => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', () => r()));
  const port = String((fake.address() as any).port);
  const run = (xpc: string) => spawn('node_modules/node/bin/node', ['--import', 'tsx', 'ops/up.ts'], {env: {...process.env, PORT: port, XPC_SERVICE_NAME: xpc, STUDIO_WAIT_MS: '200'}});
  try {
    const term = run('0'); let out = '';
    term.stdout.on('data', d => { out += d; });
    assert.equal(await new Promise(r => term.on('exit', r)), 0);
    assert.match(out, /already running/);
    const svc = run(LABEL); let log = '';
    svc.stdout.on('data', d => { log += d; });
    await new Promise(r => setTimeout(r, 4000));
    assert.equal(svc.exitCode, null, 'still waiting while the other copy answers');
    assert.match(log, /will take over when that copy stops/);
    svc.kill();
  } finally { fake.close(); }
});
