// A second, independent PDF reader (pdf.js, by line) checks each draft beside Poppler, so a quirk of one parser
// can't hide a break: the example resume reads intact, the same page in two columns does not (A-09).
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('pdf.js reads the example by line; two columns mix its headings and entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ats2-'));
  try {
    const gold = readFileSync('tests/fixtures/kb/examples/data_engineer_example.tex', 'utf8');
    const a = gold.indexOf('\\section{SKILLS}'), b = gold.indexOf('\\section{PROJECTS}'), e = gold.indexOf('\\end{document}');
    writeFileSync(join(dir, 'one.tex'), gold);
    writeFileSync(join(dir, 'two.tex'), gold.slice(0, a) + '\\noindent\\begin{minipage}[t]{0.49\\textwidth}\n' + gold.slice(a, b)
      + '\\end{minipage}\\hfill\\begin{minipage}[t]{0.49\\textwidth}\n' + gold.slice(b, e) + '\\end{minipage}\n' + gold.slice(e));
    for (const f of ['one.tex', 'two.tex']) spawnSync('tectonic', [f], {cwd: dir});
    const check = (f: string) => spawnSync(process.execPath, ['resume/checks/ats_parse.js', join(dir, f)], {encoding: 'utf8'});
    const one = check('one.tex');
    assert.equal(one.status, 0, one.stdout);
    assert.match(one.stdout, /Two parsers \(Poppler and pdf\.js\)/);
    const two = check('two.tex');
    assert.notEqual(two.status, 0);
    assert.match(two.stdout, /\[A-09\] pdf\.js doesn't read the heading "SKILLS" as a line of its own/);
    assert.match(two.stdout, /\[A-09\] pdf\.js doesn't read "Data Platform Intern -- extended from Co-op" with "Jul 2024 -- Apr 2025" on one line/);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
