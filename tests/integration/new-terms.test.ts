// The picker prefers a bullet that adds a main term of the posting no picked bullet says yet. On this posting the last
// project's third slot goes to the line that says REST API, not to another line that names no main term.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';

test('a bullet that adds one of the posting\'s main terms is chosen over one that repeats others', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'new-terms-'));
  try {
    writeFileSync(join(dir, 'jd.txt'), 'Backend Engineer\nAcme\nBoston, MA\n\nRequirements\nPython, TypeScript, Node.js, PostgreSQL.\nREST APIs, Docker, Kubernetes, Redis.\nCI/CD, unit testing and AWS.\nObservability and debugging.\n');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(dir, 'jd.txt'), join(dir, 'out'), '--no-polish'], {timeout: 240000}).catch(() => null);
    const c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8')), ids = c.bullets.map((b: any) => b.id);
    assert.equal(c.ok, true, c.fails.join('\n'));
    assert.ok(ids.includes('ledgerlift.tools'), ids.join(', '));
    assert.ok(c.coverage.inBullets >= 6, `${c.coverage.inBullets} of ${c.coverage.of} main terms are in a bullet`);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
