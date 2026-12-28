// Light and dark: every text colour is readable (4.5:1) on every background it can sit on, in both themes,
// and the dashboard's own rules use the theme's colours instead of fixed ones (the dark resume studio and the logo
// keep theirs), so a new hard-coded colour can't quietly break dark mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css = readFileSync('apps/web/src/style.css', 'utf8');
const block = (sel: string) => Object.fromEntries([...css.slice(css.indexOf(sel + '{')).match(/\{([^}]*)\}/)![1].matchAll(/--([a-z-]+):(#[0-9a-f]{6})/g)].map(m => [m[1], m[2]]));
const lum = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };

test('Every text colour passes 4.5:1 on every background, light and dark', () => {
  for (const [name, t] of [['light', block(':root')], ['dark', block(':root[data-theme=dark]')]] as const) {
    assert.equal(Object.keys(t).length, 32, `${name}: all tokens defined`);
    const grounds = ['page', 'panel', 'sunken', 'hover', 'brand-soft', 'you-soft', 'work-soft', 'bad-soft'];
    const pairs: [string, string][] = [
      ...['ink', 'ink-muted', 'ink-faint'].flatMap(fg => grounds.map(bg => [fg, bg] as [string, string])),
      ...['brand', 'you', 'work', 'bad'].flatMap(k => [[`${k}-ink`, `${k}-soft`], [`${k}-ink`, 'page'], [`${k}-ink`, 'panel']] as [string, string][]),
      ['on-brand', 'brand']];
    for (const [fg, bg] of pairs) assert.ok(ratio(t[fg], t[bg]) >= 4.5, `${name}: --${fg} on --${bg} is ${ratio(t[fg], t[bg]).toFixed(2)}:1`);
    // Today's rings are shapes, not text: 3:1 on the dark stage.
    for (const k of ['sent', 'people', 'decide']) assert.ok(ratio(t[`c-${k}`], t['stage-face']) >= 3, `${name}: the ${k} ring shows on the stage`);
  }
});

test("The dashboard's rules use theme colours, not fixed ones", () => {
  const fixed = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, sel]) => !sel.trim().startsWith(':root') && !sel.split(',').every(s => /^\s*(\.folio(?!\.job-pane)|\.fo-|\.kw|\.brand-mark)/.test(s)))
    .flatMap(([, sel, body]) => [...body.matchAll(/(?<!-)\b([a-z-]+):[^;]*?(#[0-9a-fA-F]{3,8}\b)/g)].filter(m => ![5, 9].includes(m[2].length)).map(m => `${sel.trim()} ${m[1]}:${m[2]}`));
  assert.deepEqual(fixed, [], 'shadows and overlays may use a see-through colour; everything else uses var(--…)');
});
