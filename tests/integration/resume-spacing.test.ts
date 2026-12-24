import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

type LayoutCheck = {ok: boolean; pages: number; pageFill: number};
const {fitResumeSpacing} = createRequire(import.meta.url)('../../resume/spacing.js') as {
  fitResumeSpacing: (stretch: number, result: LayoutCheck, renderAt: (stretch: number) => LayoutCheck) =>
    {stretch: number; result: LayoutCheck};
};

const onePage = (pageFill: number) => ({ok: true, pages: 1, pageFill});

test('a valid sparse résumé gains spacing until it reaches the preferred fill', () => {
  const tried: number[] = [];
  const fit = fitResumeSpacing(1.13, onePage(94), (stretch: number) => {
    tried.push(stretch);
    return onePage(94 + tried.length);
  });
  assert.deepEqual(tried, [1.15, 1.17, 1.19]);
  assert.deepEqual(fit, {stretch: 1.19, result: onePage(97)});
});

test('spacing keeps the last valid layout when a trial spills or reaches the cap', () => {
  assert.deepEqual(fitResumeSpacing(1.13, onePage(92), (stretch: number) =>
    stretch === 1.15 ? onePage(93) : {ok: false, pages: 2, pageFill: 99}),
  {stretch: 1.15, result: onePage(93)});
  assert.deepEqual(fitResumeSpacing(1.49, onePage(92), () => onePage(93)),
    {stretch: 1.5, result: onePage(93)});
  assert.deepEqual(fitResumeSpacing(1.2, onePage(97), () => assert.fail('already full')),
    {stretch: 1.2, result: onePage(97)});
});
