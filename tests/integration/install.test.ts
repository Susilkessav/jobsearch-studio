// install.sh without the downloads: what it refuses, and what uninstalling keeps or deletes, in a made-up home folder.
// The whole install runs on GitHub's fresh Macs (.github/workflows/install.yml).
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

const put = (f: string, text: string, mode = 0o644) => { mkdirSync(dirname(f), {recursive: true}); writeFileSync(f, text, {mode}); };
function home(service = 0) { // an installed Studio whose Node and Keychain are stand-ins that write down what they were asked
  const h = mkdtempSync(join(tmpdir(), 'studio home ')), root = join(h, 'JobSearchStudio');
  put(join(root, '.studio'), ''); put(join(root, 'app/data/kb/profile.json'), '{}'); put(join(root, 'app/artifacts/a/resume.pdf'), 'pdf'); put(join(root, 'Open Studio.command'), '');
  put(join(root, 'app/node_modules/node/bin/node'), `#!/bin/sh\necho "$@" >> "${h}/asked"\nexit ${service}\n`, 0o755);
  put(join(root, 'tools/env/bin/security'), `#!/bin/sh\necho "$@" >> "${h}/asked"\n`, 0o755);
  return {h, root, asked: () => readFileSync(join(h, 'asked'), 'utf8')};
}
const run = (h: string, args: string[], input = '', script = 'install.sh') => { const r = spawnSync('/bin/bash', [script, ...args], {input, encoding: 'utf8', env: {HOME: h, PATH: '/usr/bin:/bin', TMPDIR: tmpdir(), STUDIO_NO_OPEN: '1'}}); return {code: r.status, out: r.stdout + r.stderr}; };

test('uninstall keeps your data unless you type DELETE, and anything else changes nothing', () => {
  const a = home(), no = run(a.h, ['uninstall'], 'delete\n');
  assert.equal(no.code, 1); assert.match(no.out, /Nothing was removed/); assert.ok(existsSync(join(a.root, 'app/data/kb/profile.json')));
  assert.equal(run(a.h, ['uninstall']).code, 1, 'a closed window is not an answer'); assert.ok(existsSync(join(a.root, 'app')));
  const keep = run(a.h, ['uninstall'], '\n');
  assert.equal(keep.code, 0, keep.out); assert.match(a.asked(), /ops\/service\.ts uninstall/); assert.doesNotMatch(a.asked(), /delete-generic-password/);
  assert.deepEqual(readdirSync(a.root).sort(), ['.studio', 'saved-data']);
  assert.equal(readFileSync(join(a.root, 'saved-data/artifacts/a/resume.pdf'), 'utf8'), 'pdf'); assert.ok(existsSync(join(a.root, 'saved-data/data/kb/profile.json')));

  const b = home(), all = run(b.h, ['uninstall'], 'DELETE\n');
  assert.equal(all.code, 0, all.out); assert.ok(!existsSync(b.root)); assert.match(b.asked(), /delete-generic-password -s jobsearch-studio-app\.pollinations/);
  // Every key Studio can save is on the list.
  const saved = new Set(readdirSync('apps/server/src').flatMap(f => [...readFileSync(join('apps/server/src', f), 'utf8').matchAll(/'jobsearch-studio-app\.([a-z-]+)'/g)].map(m => m[1])));
  assert.ok(saved.size > 4); for (const k of saved) assert.ok(b.asked().includes(`jobsearch-studio-app.${k}\n`), k);
});

test('an application still being filled stops an uninstall', () => {
  const a = home(1), r = run(a.h, ['uninstall'], 'DELETE\n');
  assert.equal(r.code, 1); assert.match(r.out, /still filling in an application, so nothing was removed/); assert.ok(existsSync(join(a.root, 'app/data/kb/profile.json')));
});

test('it leaves a folder it did not make alone, and a download cut off anywhere does nothing', () => {
  const h = mkdtempSync(join(tmpdir(), 'studio-home-')); put(join(h, 'JobSearchStudio/mine.txt'), 'mine');
  const r = run(h, []); assert.equal(r.code, 1); assert.match(r.out, /didn't make|needs 5 GB|needs 13\.5/); assert.deepEqual(readdirSync(join(h, 'JobSearchStudio')), ['mine.txt']);
  const whole = readFileSync('install.sh', 'utf8'), empty = mkdtempSync(join(tmpdir(), 'studio-home-')), cut = join(h, 'cut.sh');
  for (const part of [0.2, 0.5, 0.8, 0.95]) { writeFileSync(cut, whole.slice(0, Math.floor(whole.length * part))); run(empty, [], '', cut); }
  writeFileSync(cut, whole.slice(0, whole.lastIndexOf('main "$@"') + 3)); run(empty, [], '', cut);
  assert.deepEqual(readdirSync(empty), []);
});
