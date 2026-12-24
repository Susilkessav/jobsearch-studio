// One model queue: one call at a time; what you click goes before waiting background work, never interrupting the
// call that's running; the priority follows the work through its awaits.
import test from 'node:test';
import assert from 'node:assert/strict';
import {background, queued, modelStatus, resetModelQueue} from '../../apps/server/src/model-queue.ts';

test('Model queue: a click goes ahead of waiting background work, one call at a time', async () => {
  resetModelQueue();
  const order: string[] = [], gates: Record<string, () => void> = {};
  const call = (name: string) => queued(() => new Promise<void>(done => { order.push(`start ${name}`); gates[name] = () => { order.push(`end ${name}`); done(); }; }));
  const tick = () => new Promise(r => setTimeout(r, 5));
  // Background work started inside background(): its later awaits keep the priority.
  const bg1 = background('templates for Twitch', async () => { await tick(); await call('bg1'); });
  await tick(); await tick();
  const bg2 = background('brief for KLA', () => call('bg2'));
  const bg3 = background('answers for Figma', () => call('bg3'));
  await tick();
  const click = call('click');
  await tick();
  assert.deepEqual(order, ['start bg1'], 'one call at a time');
  const s = modelStatus();
  assert.deepEqual([s.running?.label, s.running?.background, s.waiting.map(w => w.background)], ['templates for Twitch', true, [true, true, false]]);
  gates.bg1(); await tick();
  assert.equal(order.at(-1), 'start click', 'the click goes next, ahead of the waiting background work');
  gates.click(); await click; await tick();
  assert.equal(order.at(-1), 'start bg2'); gates.bg2(); await tick(); gates.bg3(); await Promise.all([bg1, bg2, bg3]);
  assert.deepEqual(order, ['start bg1', 'end bg1', 'start click', 'end click', 'start bg2', 'end bg2', 'start bg3', 'end bg3']);
  assert.equal(modelStatus().running, null);
});
