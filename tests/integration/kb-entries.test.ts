// KB rebuild phase 1: the KB you edit is one file per job or project in your folder's entries/, and facts.json
// is rebuilt from them (resume/kb/build.js) for every reader. These checks keep the two from drifting apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {addSkillToKb} from '../../apps/server/src/studio.ts';

const require = createRequire(import.meta.url);
const kb = require('../../resume/kb/build.js');

test('facts.json is exactly what the entry files build (run npm run kb after editing an entry)', () => {
  assert.equal(readFileSync(kb.OUT, 'utf8'), kb.text());
});

test('every entry is a role or a project, and every work item says how we know it', () => {
  const {list} = kb.entries();
  assert.ok(list.length >= 10);
  for (const e of list) {
    assert.ok(['role', 'project'].includes(e.kind), `${e.key}: kind`);
    for (const item of e.items) {
      assert.ok(['repo-verified', 'owner-stated'].includes(item.status), `${item.id}: status`);
      assert.ok(Array.isArray(item.skills), `${item.id}: skills`);
      assert.ok(!('bullets' in item) && !('role' in item), `${item.id}: approved_lines, not bullets; the entry is its role`);
    }
  }
  // The newest role leads, then Copperfern's Intern above its Co-op.
  assert.deepEqual(list.filter((e: any) => e.kind === 'role').map((e: any) => e.key), ['mapleroot', 'copperfern-intern', 'copperfern-coop', 'quillon', 'brightkelp']);
});

test("the keywords tab's \"I've used it, here\" writes the term into its entry file and rebuilds facts.json", () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-')), copy = join(dir, 'kb');
  try {
    cpSync('tests/fixtures/kb', copy, {recursive: true});
    const before = readFileSync(join(copy, 'entries', 'quillon.json'), 'utf8');
    addSkillToKb('kafka', 'copperfern.scan-volume', copy);
    const entry = JSON.parse(readFileSync(join(copy, 'entries', 'copperfern-coop.json'), 'utf8'));
    const item = entry.items.find((i: any) => i.id === 'copperfern.scan-volume');
    assert.ok(item.skills.includes('kafka'));
    assert.equal(item.skills_added.at(-1).term, 'kafka');
    const facts = JSON.parse(readFileSync(join(copy, 'facts.json'), 'utf8'));
    assert.ok(facts.facts.find((f: any) => f.id === 'copperfern.scan-volume').skills.includes('kafka'), 'facts.json rebuilt');
    assert.equal(readFileSync(join(copy, 'entries', 'quillon.json'), 'utf8'), before, 'other entries untouched');
    assert.throws(() => addSkillToKb('kafka', 'no.such-fact', copy), /No such fact/);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
