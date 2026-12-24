// One set of sizes and colours (docs/DASHBOARD-CLEANUP.md phase 3). style.css had grown 33 text sizes and 23 corner
// sizes, a few per redesign. Every rule outside the resume studio uses the tokens at the top of the file.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';

const css = readFileSync('apps/web/src/style.css', 'utf8').replace(/\/\*[^]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].trim(), m[2]]).filter(([s]) => !/\.fo-|\.folio/.test(s) && !s.startsWith(':root'));

test('every text and corner size is a token', () => {
  const own = rules.flatMap(([s, b]) => [...b.matchAll(/(?:font-size|border-radius|(?<![-\w])font):([^;]+)/g)]
    .filter(m => /\d(px|rem)/.test(m[1])).map(m => `${s.slice(0, 60)} {${m[0]}}`));
  assert.deepEqual(own, [], 'use --type-… or --r-…');
});

test('every token a rule uses exists, and both themes set the same colours', () => {
  const set = (block: string) => [...block.matchAll(/(--[\w-]+):/g)].map(m => m[1]);
  const defined = new Set(set(css)), light = /:root\{([^}]*)\}/.exec(css)![1], dark = /:root\[data-theme=dark\]\{([^}]*)\}/.exec(css)![1];
  const code = readdirSync('apps/web/src').filter(f => f.endsWith('.tsx')).map(f => readFileSync(`apps/web/src/${f}`, 'utf8')).join('\n');
  for (const m of code.matchAll(/['"](--[\w-]+)['"]/g)) defined.add(m[1]); // set by a screen (a bar's width)
  assert.deepEqual([...new Set([...css.matchAll(/var\((--[\w-]+)\)/g)].map(m => m[1]))].filter(v => !defined.has(v)), []);
  const colours = [...light.matchAll(/(--[\w-]+):#/g)].map(m => m[1]);
  assert.deepEqual(colours.filter(c => !set(dark).includes(c)), [], 'a light colour with no dark one');
});

test('System is made only of the shared pieces', () => {
  const src = readFileSync('apps/web/src/system.tsx', 'utf8');
  assert.doesNotMatch(src, /<(section|table|dl|ul|aside|header)\b|style=\{/);
});
