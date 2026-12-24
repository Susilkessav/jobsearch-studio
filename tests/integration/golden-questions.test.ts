// Reliability plan step 1: every question read on a real application form keeps what the answer rules do with
// it (tests/golden/questions.json, from ops/golden.ts). A rules change that moves any of them fails here and names each
// one, so a fix for one employer's form can't quietly change another's. Intended? npm run golden -- --accept.
import '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {recorded} from './recorded.ts';
import {outcomes, readGolden} from '../../ops/golden.ts';

test('every real form question still gets the outcome it had (npm run golden -- --accept if a change is intended)', recorded('tests/golden/questions.json'), () => {
  const rows = readGolden();
  assert.ok(rows.length > 1000, 'the golden set is there');
  const now = outcomes(rows), moved = rows.map((r, i) => ({r, now: now[i]})).filter(x => x.r.out !== x.now)
    .map(x => `${x.r.company}: ${x.r.label.slice(0, 90)}\n    was ${x.r.out}\n    now ${x.now}`);
  assert.equal(moved.length, 0, `${moved.length} real question(s) moved:\n  ${moved.slice(0, 40).join('\n  ')}`);
});
