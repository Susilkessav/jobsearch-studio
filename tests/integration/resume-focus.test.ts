import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

test('focused resumes keep relevant skills and distinct results without losing work history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'resume-focus-'));
  const facts = JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8'));
  const roleOf = new Map(facts.facts.map((f: any) => [f.id, f.role]));
  try {
    writeFileSync(join(dir, 'mode.json'), '"truthful"');
    for (const title of ['Data Engineer', 'Software Engineer']) {
      const input = join(dir, 'jd.txt'), output = join(dir, title);
      writeFileSync(input, `${title}\nAcme\nUnited States\n\nResponsibilities:\n`
        + 'Build Python services and REST APIs backed by SQL databases.\n'
        + 'Group misread words from scanned pages and reduce page review time.\n'
        + 'Diagnose failed loads and lost scans in Airflow data pipelines.\n\n'
        + 'Requirements:\nPython, SQL, Docker, AWS, CI/CD, Git, unit testing.\n');
      await promisify(execFile)(process.execPath,
        ['resume/generate.js', input, output, '--no-polish'],
        {env: {...process.env, NO_NET: '1'}, timeout: 240_000});
      const tex = readFileSync(join(output, 'main.tex'), 'utf8');
      const checks = JSON.parse(readFileSync(join(output, 'checks.json'), 'utf8'));
      assert.equal(checks.ok, true, checks.fails.join('\n'));
      assert.equal(checks.pages, 1);

      const skills = tex.slice(tex.indexOf('\\section{SKILLS}'), tex.indexOf('\\end{tabularx}'));
      const rows = skills.split('\n').filter(line => line.includes(' & '));
      assert.ok(rows.length >= 3 && rows.length <= 4, 'skills fit in compact, readable groups');
      for (const term of ['Python', 'SQL', 'Docker', 'AWS']) assert.ok(skills.includes(term), term);
      assert.ok(!skills.includes('TensorFlow'), 'an unrelated older role does not expand SKILLS');
      assert.ok(!skills.includes('SageMaker'), 'secondary bullets keep their own unrelated tools');

      const selected = checks.bullets.map((b: any) => b.id);
      assert.ok(selected.includes('quillon.ocr-groups') || selected.includes('quillon.ocr-ranking'));
      assert.ok(!(selected.includes('quillon.ocr-groups') && selected.includes('quillon.ocr-ranking')),
        'the same 18% page-review result appears once, even with different fact IDs');
      const counts = new Map<string, number>();
      for (const id of selected) {
        const role = roleOf.get(id) as string;
        counts.set(role, (counts.get(role) || 0) + 1);
      }
      for (const [role, n] of Object.entries({mapleroot: 2, 'copperfern-intern': 4,
        'copperfern-coop': 3, quillon: 3, brightkelp: 3})) assert.equal(counts.get(role), n, role);
      assert.equal([...counts.keys()].filter(role => role.startsWith('project:')).length, 2);
      assert.match(tex, /Web Developer\} -- Volunteer/);
      assert.ok(tex.indexOf('\\textbf{Mapleroot}') < tex.indexOf('\\textbf{Copperfern}'));
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
