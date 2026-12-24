// The sample facts npm test installs must never replace, mix with or delete your own.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// @ts-ignore -- a plain script, shared with npm test
import {installSample, removeSample} from '../../ops/sample-kb.mjs';

test('the sample facts go in only where you have none, and only they come out', () => {
  const kb = mkdtempSync(join(tmpdir(), 'kb-'));
  try {
    assert.equal(installSample(kb), true);
    assert.match(readFileSync(join(kb, 'profile.json'), 'utf8'), /jane\.doe@example\.com/);
    removeSample(kb);
    assert.deepEqual(readdirSync(kb), [], 'nothing of the sample stays');

    mkdirSync(join(kb, 'entries')); writeFileSync(join(kb, 'entries', 'mine.json'), '{}');
    assert.equal(installSample(kb), false, 'your facts are there, so nothing is copied');
    assert.ok(!existsSync(join(kb, 'facts.json')));

    rmSync(join(kb, 'entries'), {recursive: true});
    installSample(kb); writeFileSync(join(kb, 'profile.json'), '{"mine": true}');
    removeSample(kb);
    assert.deepEqual(readdirSync(kb), ['profile.json'], 'a file you changed is yours and stays');
  } finally { rmSync(kb, {recursive: true, force: true}); }
});
