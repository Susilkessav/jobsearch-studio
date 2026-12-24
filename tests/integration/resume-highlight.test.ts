import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const {highlight} = createRequire(import.meta.url)('../../resume/highlight.js');

test('a bullet with no bold gets its first standalone number bolded', () => {
  assert.equal(highlight('Built a model from 116 mapped buildings across 1,728 cases.'), 'Built a model from \\textbf{116} mapped buildings across 1,728 cases.');
  assert.equal(highlight('Cut triage 20\\% on 10M+ rows'), 'Cut triage \\textbf{20\\%} on 10M+ rows');
  assert.equal(highlight('Served on S3 with GPT-4o and Nova-3'), 'Served on S3 with GPT-4o and Nova-3', 'digits in names stay plain');
  assert.equal(highlight('Cut failures \\textbf{31\\%} across 9 workflows'), 'Cut failures \\textbf{31\\%} across 9 workflows', 'already bold: unchanged');
});

test('resume links are blue', () => {
  const tpl = fs.readFileSync(new URL('../../resume/templates/compact.tex', import.meta.url), 'utf8');
  assert.match(tpl, /urlcolor=blue/);
  assert.doesNotMatch(tpl, /allcolors=black/);
});
