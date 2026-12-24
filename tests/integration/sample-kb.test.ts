// npm run sample must never write over your own facts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// @ts-ignore -- a plain script
import {installSample} from '../../ops/sample-kb.mjs';

test('the sample facts go in only where you have none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-'));
  try {
    assert.equal(installSample(join(dir, 'new')), true);
    assert.match(readFileSync(join(dir, 'new', 'profile.json'), 'utf8'), /jane\.doe@example\.com/);
    mkdirSync(join(dir, 'mine')); writeFileSync(join(dir, 'mine', 'profile.json'), '{"mine": true}');
    assert.equal(installSample(join(dir, 'mine')), false, 'something of yours is there, so nothing is copied');
    assert.deepEqual(readdirSync(join(dir, 'mine')), ['profile.json']);
    assert.equal(readFileSync(join(dir, 'mine', 'profile.json'), 'utf8'), '{"mine": true}');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
