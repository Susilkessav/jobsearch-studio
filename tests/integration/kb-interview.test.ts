// KB rebuild phase 2: the repo miner reads what code shows (and what only a README claims), and the
// question sheets carry your answers into the entry files without ever erasing what a blank line didn't mention.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const require = createRequire(import.meta.url);

test('the miner counts commits, tests and CI steps, and names what only the README claims', () => {
  const {mine} = require('../../resume/kb/mine.js');
  const dir = mkdtempSync(join(tmpdir(), 'mine-'));
  try {
    mkdirSync(join(dir, 'tests')); mkdirSync(join(dir, '.github', 'workflows'), {recursive: true}); mkdirSync(join(dir, 'data'));
    writeFileSync(join(dir, 'README.md'), 'Streams events through Kafka and Docker.\nCut latency 40% across 12 services in testing.\n');
    writeFileSync(join(dir, 'app.py'), 'import docker\n');
    writeFileSync(join(dir, 'tests', 'test_app.py'), 'def test_one():\n    pass\ndef test_two():\n    pass\n');
    writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), 'name: ci\njobs:\n  t:\n    steps:\n      - run: pytest -q\n');
    writeFileSync(join(dir, 'data', 'private.py'), 'import kafka\n'); // a data folder is never read
    const git = (...a: string[]) => execFileSync('git', a, {cwd: dir, stdio: 'ignore'});
    git('init', '-q'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'first');
    const m = mine(dir);
    assert.equal(m.commits, 1);
    assert.deepEqual([m.test_files, m.test_cases], [1, 2]);
    assert.deepEqual(m.ci, [{file: '.github/workflows/ci.yml', name: 'ci', runs: ['pytest -q']}]);
    assert.ok(m.terms_in_code.includes('docker'));
    assert.ok(m.readme_only.includes('kafka'), 'Kafka is only in the README (the data folder was skipped)');
    assert.deepEqual(m.readme_numbers, ['Cut latency 40% across 12 services in testing.']);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a question sheet round trip: answers land in the entry, a blank changes nothing, none clears, yes confirms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kbi-')), kb = join(dir, 'kb');
  try {
    cpSync('tests/fixtures/kb', kb, {recursive: true});
    // The script reads the folder STUDIO_KB names; loaded fresh here so it is this copy.
    const before = process.env.STUDIO_KB; process.env.STUDIO_KB = kb;
    for (const k of Object.keys(require.cache)) if (k.includes('/resume/kb/')) delete require.cache[k];
    const {run} = require('../../resume/kb/interview.js'); process.env.STUDIO_KB = before;
    // Start from an unconfirmed entry (the real KB may already be confirmed).
    const ef = join(kb, 'entries', 'copperfern-intern.json'), ent = JSON.parse(readFileSync(ef, 'utf8'));
    for (const i of ent.items) delete i.confirmed;
    writeFileSync(ef, JSON.stringify(ent, null, 2) + '\n'); rmSync(join(kb, 'interview'), {recursive: true, force: true});
    run('2026-11-20');
    const file = join(kb, 'interview', 'copperfern-intern.md');
    const md = readFileSync(file, 'utf8');
    assert.match(md, /## copperfern\.late-scan[\s\S]*problem: Parcel scans went missing/, 'pre-filled from the fact interview');
    // Answer one item: a before number, a new decision, clear the users line, confirm it.
    const section = md.slice(md.indexOf('## copperfern.late-scan'), md.indexOf('## ', md.indexOf('## copperfern.late-scan') + 3));
    const answered = section.replace(/^before: .*$/m, 'before: about 9 failed runs a week')
      .replace(/^decisions:\n/m, 'decisions:\n- Fixed the loader over asking depots to resend, which would have taken weeks\n')
      .replace(/^users: .*$/m, 'users: none').replace(/^confirmed: no$/m, 'confirmed: yes').replace(/^team: .*$/m, 'team: ');
    writeFileSync(file, md.replace(section, answered));
    run('2026-11-20');
    const item = JSON.parse(readFileSync(join(kb, 'entries', 'copperfern-intern.json'), 'utf8')).items.find((i: any) => i.id === 'copperfern.late-scan');
    assert.equal(item.before, 'about 9 failed runs a week');
    assert.equal(item.decisions[0], 'Fixed the loader over asking depots to resend, which would have taken weeks');
    assert.equal(item.users, undefined, 'none clears it');
    assert.match(item.team, /data platform manager/, 'a blank answer leaves the KB as it was');
    assert.equal(item.confirmed, '2026-11-20');
    const facts = JSON.parse(readFileSync(join(kb, 'facts.json'), 'utf8'));
    assert.equal(facts.facts.find((f: any) => f.id === 'copperfern.late-scan').before, 'about 9 failed runs a week', 'facts.json rebuilt');
    assert.match(readFileSync(file, 'utf8'), /## copperfern\.late-scan[\s\S]*?confirmed: yes/, 'the rewritten sheet shows it confirmed');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
