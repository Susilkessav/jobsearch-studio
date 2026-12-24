// Reliability plan step 2: every saved real form page (data/form-samples/, details removed, not in git) is read
// by today's filler.js and must give the fields it gave when its snapshot was taken (tests/golden/pages.json). A filler
// change that loses, adds or rewords a field on any saved page fails here and names the page and field.
// Intended? npm run golden -- --accept. A Mac without the saved pages skips them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {pageLines, readPages} from '../../ops/golden.ts';
import {scanSamples} from '../../ops/form-samples.ts';

test('every saved real form page reads the same fields (npm run golden -- --accept if a change is intended)', async t => {
  const pages = readPages(), scans = await scanSamples(undefined, new Set(Object.keys(pages)));
  if (!scans.length) { t.skip('no saved form pages on this Mac (data/form-samples/)'); return; }
  const diffs: string[] = [];
  for (const {file, scan} of scans) {
    const was = pages[file], now = pageLines(scan);
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    const lost = was.filter(l => !now.includes(l)), gained = now.filter(l => !was.includes(l));
    diffs.push(`${file}\n${lost.map(l => `    - ${l}`).join('\n')}\n${gained.map(l => `    + ${l}`).join('\n')}${!lost.length && !gained.length ? '\n    (order changed)' : ''}`);
  }
  assert.equal(diffs.length, 0, `${diffs.length} saved page(s) read differently:\n  ${diffs.join('\n  ')}`);
});
