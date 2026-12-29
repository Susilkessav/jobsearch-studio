// One look on every screen: a date, a switch, a tab or a button colour comes from its shared place, never a screen's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {dayOf, dayTime} from '../../apps/web/src/dates.ts';

const dir = 'apps/web/src/', files = readdirSync(dir).filter(f => /\.tsx?$/.test(f) && !['pieces.tsx', 'dates.ts', 'mock.ts'].includes(f));
const using = (what: RegExp) => files.filter(f => what.test(readFileSync(dir + f, 'utf8'))).sort();
const OWN = {
  'its own switch': /className="segmented/,
  'its own tabs': /className="(tabs|workspace-subnav)"|role="tab"/,
  // A part of a page that opens is a row with See (FoldRow); a triangle is only for more inside a row or a card.
  'its own fold or menu': /<details[^>]*className="(fold|panel|filters|row-more)[ "]/,
  'its own table': /<table\b/,
  'capitals spaced out as a heading': /className="eyebrow"/,
};

test('no screen builds its own switch, tabs, fold, menu or table: pieces.tsx has one of each', () => {
  for (const [name, what] of Object.entries(OWN)) assert.deepEqual(using(what), [], name);
});

test('the side panel has the dashboard\'s buttons: green for the main one, never a stage\'s colour', () => {
  const css = readFileSync('extension/sidepanel.html', 'utf8').match(/<style>([^]*?)<\/style>/)![1];
  assert.doesNotMatch(css, /f88379|82c8e5|--people|--sky/);
});

test('every date is written one way', () => {
  // "December 2026", the age of a posting's month, is not a date.
  assert.deepEqual(using(/toLocale(Date|Time)String\(|new Date\([^)]*\)\.toLocaleString\(/), ['find-rules.ts']);
  const now = new Date().getFullYear();
  assert.equal(dayOf(new Date(now, 11, 14, 15)), 'Dec 14'); assert.match(dayTime(new Date(now, 11, 14, 15)), /^Dec 14, 3:00\sPM$/);
  assert.equal(dayOf(new Date(now - 1, 0, 2)), `Jan 2, ${now - 1}`, 'another year is named');
});

test("a button never has a stage's colour", () => {
  const css = readFileSync(dir + 'style.css', 'utf8').replace(/\/\*[^]*?\*\//g, '');
  const own = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, s, b]) => /data-do|\.(primary|secondary)\b/.test(s) && /--c-(?!sent)|--tone/.test(b)).map(m => m[1].trim());
  assert.deepEqual(own, []);
});
