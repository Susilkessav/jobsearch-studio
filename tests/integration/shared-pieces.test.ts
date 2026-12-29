// One look on every screen: a date, a switch, a tab or a button colour comes from its shared place, never a screen's own.
// STILL lists the screens not moved yet, each with what it still builds by hand. A new one fails; so does one that has
// moved and is still listed, so the list only gets shorter. When it is empty the clean-up is done.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {dayOf, dayTime} from '../../apps/web/src/dates.ts';

const dir = 'apps/web/src/', files = readdirSync(dir).filter(f => /\.tsx?$/.test(f) && !['pieces.tsx', 'dates.ts', 'mock.ts'].includes(f));
const using = (what: RegExp) => files.filter(f => what.test(readFileSync(dir + f, 'utf8'))).sort();
const STILL = {
  'its own switch': [/className="segmented/, ['startups.tsx']],
  'its own tabs': [/className="(tabs|workspace-subnav)"/, ['applications.tsx', 'outreach.tsx', 'startups.tsx']],
  // A part of a page that opens is a row with See (FoldRow); a triangle is only for more inside a row or a card.
  'its own fold': [/<details[^>]*className="(fold|panel|filters|row-more)[ "]/, ['applications.tsx', 'duplicates.tsx', 'insights.tsx', 'jobs.tsx', 'needs.tsx', 'outreach.tsx', 'posts.tsx', 'startup-insights.tsx', 'today.tsx']],
} as const;

test('no screen builds its own switch, tabs or fold, except the ones still to move', () => {
  for (const [name, [what, still]] of Object.entries(STILL)) assert.deepEqual(using(what), [...still], name);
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
