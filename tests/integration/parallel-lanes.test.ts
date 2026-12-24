// Phase B: lanes run several tasks side by side, never two of one kind for the same job; resume drafts up to 3 at
// once; hosted model calls at most 8 at once across Studio.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {deps, modelChat, modelRoutes, useModels, HOSTED_SLOTS} from '../../apps/server/src/models.ts';

test('claims: up to 3 resume drafts at once, one per job; no lane takes a job already running that kind', () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    for (const id of ['a', 'a', 'b', 'c', 'd']) store.enqueue('tailor', id, `${id}-${Math.random()}`);
    const got = [1, 2, 3, 4].map(() => store.claim('w', Date.now(), 'resume', 3)?.entity_id ?? null);
    assert.deepEqual(got.slice(0, 3).sort(), ['a', 'b', 'c'], 'three drafts, each for a different job');
    assert.equal(got[3], null, 'the fourth waits: three are running');
    store.enqueue('triage', 'x', 'one'); store.enqueue('triage', 'x', 'two'); store.enqueue('triage', 'y', 'one');
    const quick = [1, 2, 3].map(() => store.claim('w', Date.now(), 'quick')?.entity_id ?? null);
    assert.deepEqual(quick, ['x', 'y', null], "x's second triage waits for its first");
  } finally { db.close(); }
});

test('hosted calls: at most 8 at once, the rest wait their turn', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); modelRoutes(app, store);
  const saved = {...deps}; let now = 0, peak = 0;
  deps.key = () => 'sk_test';
  deps.fetch = (async () => { now++; peak = Math.max(peak, now); await new Promise(r => setTimeout(r, 20)); now--;
    return Response.json({choices: [{message: {content: 'ok'}}], usage: {prompt_tokens: 1, completion_tokens: 1}}); }) as any;
  try {
    await app.inject({method: 'PUT', url: '/api/v1/models', payload: {level: 'public', cap: 10}});
    await app.inject({method: 'PUT', url: '/api/v1/models', payload: {task: 'idea', model: 'openai/gpt-6-luna'}});
    const out = await Promise.all(Array.from({length: 20}, (_, i) => modelChat('idea', `idea ${i}`, async () => 'local')));
    assert.ok(out.every(x => x === 'ok'));
    assert.equal(peak, HOSTED_SLOTS, 'never more than the limit at once, and the limit is used');
  } finally { Object.assign(deps, saved); useModels(null); await app.close(); db.close(); }
});
