// Quiet by default: a folded part of a long page (a startup target's forms, every captured post, Settings'
// diagnostics, the model benchmark) is not drawn until you open it, so 164 targets are 164 lines, not 990 buttons.
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Fold} from '../../apps/web/src/find.tsx';

test('A fold draws its contents only when open', () => {
  const shut = renderToStaticMarkup(React.createElement(Fold, {summary: 'Acme · researching', children: React.createElement('button', null, 'Build brief')}));
  assert.match(shut, /<summary>Acme · researching<\/summary>/);
  assert.doesNotMatch(shut, /Build brief/);
  const open = renderToStaticMarkup(React.createElement(Fold, {summary: 'Acme', open: true, children: React.createElement('button', null, 'Build brief')}));
  assert.match(open, /<details class="fold-lazy" open="">.*Build brief/);
});
