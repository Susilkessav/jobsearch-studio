import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const {bulletEvidence, roleGuide, RP} = createRequire(import.meta.url)('../../resume/checks/jd_terms.js');

test('specific paid-work evidence outranks tool lists and stronger-sounding verbs', () => {
  const facts = [{my_part: 'Traced lost scans and implemented UTC timestamps',
    decisions: ['Use UTC timestamps to make clock changes safe'],
    why: 'Prevent lost scans when the clocks change overnight',
    numbers: [{value: '31%', of: 'workflow failures'}, {value: '9', of: 'nightly workflows'}]}];
  const strong = bulletEvidence('Traced lost scans to clock changes and implemented UTC timestamps, preventing lost scans overnight'
    + ' and cutting workflow failures 31% across 9 workflows.', facts);
  assert.ok(strong.contribution && strong.decision && strong.result && strong.measurement);
  for (const weak of ['Used Python, SQL and Airflow for workflows.', 'Stopped problems with Python and SQL.']) {
    assert.ok(strong.score > bulletEvidence(weak, facts).score);
  }
  assert.equal(bulletEvidence('Cut workflow failures 90%.', facts).measurement, false, 'unrecorded figure');
  assert.equal(bulletEvidence('Used Python 12.', facts).measurement, false, 'wrong measurement context');
  assert.equal(bulletEvidence('Cut workflow failures 31%.', facts).score,
    bulletEvidence('Cut workflow failures 31% across 9 workflows.', facts).score,
    'extra numbers alone do not earn a stronger preference');
});

test('a qualitative engineering result is strong without an invented metric', () => {
  const facts = [{my_part: 'Implemented durable intent records and recovery',
    decisions: ['Record intent before dispatch and reconcile lost confirmations'],
    why: 'Retries never repeat an irreversible action', numbers: []}];
  const strong = bulletEvidence('Prevented duplicate actions after a lost confirmation by recording intent'
    + ' before dispatch and reconciling retries.', facts);
  assert.equal(strong.measurement, false);
  assert.ok(strong.contribution && strong.decision && strong.result);
  assert.ok(strong.score > bulletEvidence('Built a Python automation tool.', facts).score);
});

test('the permanent writing policy reaches every role guide', () => {
  for (const role of RP.order) {
    const rules = roleGuide(role).general.join('\n');
    assert.match(rules, /strongest relevant accomplishment/, role);
    assert.match(rules, /STAR \(Situation, Task, Action, Result\)/, role);
    assert.match(rules, /purpose, never an achieved result/, role);
    assert.match(rules, /qualitative result/, role);
    assert.match(rules, /sole authorship or leadership/, role);
    assert.match(rules, /course, volunteer, pilot and test/, role);
  }
});

test('Truthful selection records evidence for paid roles and personal projects, not just Mapleroot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'all-role-evidence-'));
  try {
    writeFileSync(join(dir, 'mode.json'), '"truthful"');
    const jd = join(dir, 'jd.txt'), out = join(dir, 'out');
    writeFileSync(jd, 'Data Engineer\nAcme\nUnited States\n\nResponsibilities:\n'
      + 'Diagnose failed loads and lost scans in nightly runs.\n'
      + 'Build Python and SQL data pipelines with Airflow, Spark and Databricks.\n'
      + 'Requirements:\nPython, SQL, Airflow, Spark, Databricks, data quality and data modeling.\n');
    await promisify(execFile)(process.execPath, ['resume/generate.js', jd, out, '--no-polish'],
      {env: {...process.env, NO_NET: '1'}, timeout: 240_000});
    const c = JSON.parse(readFileSync(join(out, 'checks.json'), 'utf8'));
    const facts = JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8'));
    const roles = new Set<string>();
    assert.equal(c.ok, true, c.fails.join('\n'));
    for (const bullet of c.bullets) {
      const fact = facts.facts.find((f: any) => f.id === bullet.id);
      roles.add(fact.role);
      assert.equal(typeof bullet.evidence.contribution, 'boolean', bullet.id);
      assert.equal(typeof bullet.evidence.decision, 'boolean', bullet.id);
      assert.equal(typeof bullet.evidence.result, 'boolean', bullet.id);
      assert.equal(typeof bullet.evidence.measurement, 'boolean', bullet.id);
    }
    assert.ok(roles.has('copperfern-intern') && roles.has('quillon') && roles.has('brightkelp'));
    assert.ok([...roles].some(role => role.startsWith('project:')));
    assert.ok(c.bullets.some((b: any) => b.id.startsWith('copperfern.') && b.evidence.measurement));
    assert.equal(c.mode, 'truthful');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
