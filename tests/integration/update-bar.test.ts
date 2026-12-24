// A newer dashboard build: an open tab compares the bundle it runs with the one the server now names.
import test from 'node:test';
import assert from 'node:assert/strict';
import {bundleOf} from '../../apps/web/src/live.ts';

test('the served page names its bundle; another name means a newer build', () => {
  const page = (h: string) => `<!doctype html><script type="module" crossorigin src="/assets/index-${h}.js"></script><link rel="stylesheet" href="/assets/index-${h}.css">`;
  assert.equal(bundleOf(page('CYw6Vndh')), '/assets/index-CYw6Vndh.js');
  assert.notEqual(bundleOf(page('CYw6Vndh')), bundleOf(page('B1x_9-zz')));
  assert.equal(bundleOf('<script type="module" src="/src/main.tsx"></script>'), null, 'the dev server: no check');
});
