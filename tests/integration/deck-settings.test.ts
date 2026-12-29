// Deck phase 4: the "wait on you" limit and the daily goal are settings (fixed at 8 and 10 before), and the
// deck's progress carries them so the screen holds at your limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {deckRoutes} from '../../apps/server/src/deck.ts';

test('deck limit and goal: defaults, saved, carried by progress, bounded', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); deckRoutes(app, store);
  try {
    assert.deepEqual((await app.inject('/api/v1/deck/settings')).json(), {hold: 8, goal: 10, apply: 5, reach: 3});
    const put = (b: object) => app.inject({method: 'PUT', url: '/api/v1/deck/settings', payload: b});
    assert.deepEqual((await put({hold: 5})).json(), {hold: 5, goal: 10, apply: 5, reach: 3});
    assert.deepEqual((await put({goal: 25})).json(), {hold: 5, goal: 25, apply: 5, reach: 3});
    const p = (await app.inject('/api/v1/deck/progress')).json();
    assert.deepEqual([p.hold, p.goal], [5, 25]);
    assert.equal((await put({goal: 0, reach: 0})).json().reach, 0, '0 is no goal: its ring is hidden');
    assert.equal((await put({apply: -1})).statusCode, 400);
    assert.equal((await put({hold: 99})).statusCode, 400);
  } finally { await app.close(); db.close(); }
});
