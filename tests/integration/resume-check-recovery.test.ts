import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';

test('an achievable lead passes K-01, current Mapleroot work leads, and a server outage is not a dead link', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'resume-recovery-')), run = promisify(execFile);
  try {
    const jd = join(dir, 'jd.txt'), out = join(dir, 'out');
    writeFileSync(jd, 'Backend Software Engineer, Gov\nOpenAI\nUnited States\n\n'
      + 'About OpenAI\n' + 'OpenAI brings OpenAI technology to OpenAI customers.\n'.repeat(4)
      + 'Responsibilities:\nDeploy OpenAI API features and serve inference in new environments.\n'
      + 'Requirements:\nJavaScript and React for the frontend; Python and Kubernetes for the backend.\n');
    writeFileSync(join(dir, 'mode.json'), '"truthful"');
    await run(process.execPath, ['resume/generate.js', jd, out, '--no-polish'],
      {env: {...process.env, NO_NET: '1'}, timeout: 240_000});
    const c = JSON.parse(readFileSync(join(out, 'checks.json'), 'utf8'));
    assert.equal(c.ok, true, c.fails.join('\n'));
    assert.ok(!c.log.some((a: any) => a.fails.includes('K-01')), 'choose usable evidence before attempting the draft');
    assert.deepEqual(c.bullets.filter((b: any) => b.id.startsWith('mapleroot.')).map((b: any) => b.id),
      ['mapleroot.tree-map', 'mapleroot.rainfall']);

    // Every approved alternative needs its own numeric provenance, including the shared tree count.
    const facts = JSON.parse(readFileSync('resume/kb/facts.json', 'utf8'));
    const tech = facts.facts.find((f: any) => f.id === 'mapleroot.tree-map');
    const tex = readFileSync(join(out, 'main.tex'), 'utf8');
    const variant = join(dir, 'alternative.tex');
    writeFileSync(variant, tex.replace(/^\\item .* % f:mapleroot\.tree-map$/m,
      `\\item ${tech.bullets[1]} % f:mapleroot.tree-map`));
    await run(process.execPath, ['resume/checks/resume_lint.js', variant]);

    const bin = join(dir, 'bin'); mkdirSync(bin);
    const env: NodeJS.ProcessEnv = {...process.env, PATH: `${bin}:${process.env.PATH}`}; delete env.NO_NET;
    for (const [code, expected] of [[503, 0], [403, 0], [429, 0], [404, 1], [410, 1]]) {
      writeFileSync(join(bin, 'curl'), `#!/bin/sh\nprintf '${code}'\n`, {mode: 0o755});
      let status: number | string = 0;
      const result = await run(process.execPath,
        ['resume/checks/keyword_gap.js', join(out, 'main.tex'), jd], {env})
        .catch(error => { status = error.code; return error; });
      assert.equal(status, expected, `${code}: ${result.stdout}`);
      assert.match(result.stdout, expected ? /✗ \[P-08\] Dead:/ : /! \[P-08\] Unreachable/);
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a wrapped bullet quoted with its PDF bullet marker is replaced with a fitting alternative', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'resume-wrap-recovery-'));
  try {
    cpSync('resume', join(dir, 'resume'), {recursive: true,
      filter: path => !path.endsWith('best_resume.tex')});
    symlinkSync(resolve('node_modules'), join(dir, 'node_modules'));
    const path = join(dir, 'resume/kb/facts.json'), facts = JSON.parse(readFileSync(path, 'utf8'));
    const item = facts.facts.find((f: any) => f.id === 'traillog.tests');
    item.bullets[0] = item.bullets[0].replace(/\.$/, '')
      + ', with GitHub Actions CI running the backend suite against PostgreSQL.';
    writeFileSync(path, JSON.stringify(facts));
    const jd = join(dir, 'jd.txt'), out = join(dir, 'out');
    writeFileSync(jd, 'Backend Software Engineer\nAcme\nUS\n\n'
      + 'Build health tools for iPhone users and sync health data to a Python backend.\n'
      + 'Health and wellness data needs reliable import, sync and caching.\n'
      + 'Requirements:\nSwift, XCTest unit testing, integration testing, pytest, Python, PostgreSQL, CI/CD.\n');
    writeFileSync(join(dir, 'mode.json'), '"truthful"');
    await promisify(execFile)(process.execPath,
      [join(dir, 'resume/generate.js'), jd, out, '--no-polish'],
      {env: {...process.env, NO_NET: '1'}, timeout: 240_000});
    const c = JSON.parse(readFileSync(join(out, 'checks.json'), 'utf8'));
    assert.ok(c.log.some((a: any) => a.fails.includes('P-04')), 'the initial approved line really wraps');
    assert.equal(c.ok, true, c.fails.join('\n'));
    assert.ok(!readFileSync(join(out, 'main.tex'), 'utf8').includes(item.bullets[0]));
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
