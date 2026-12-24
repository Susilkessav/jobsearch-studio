import assert from 'node:assert/strict';
import test from 'node:test';
import {createApp} from '../../apps/server/src/api.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {tsentaListings} from '../../apps/server/src/tsenta.ts';
import {Worker} from '../../apps/server/src/worker.ts';

test('Tsenta imports 50 recent listings per page and deduplicates overlaps and repeated clicks', async () => {
  const db = database(':memory:');
  const store = new Store(db);
  const url = 'https://example.com/jobs/backend';
  const requests: string[] = [];
  const app = await createApp(store, tsentaListings({
    credential: () => ({account: 'client', secret: 'refresh'}),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      requests.push(path);
      assert.equal(init?.redirect, 'error');
      if (path === '/oauth/token') {
        assert.equal(String(init.body), 'grant_type=refresh_token&client_id=client&refresh_token=refresh');
        return Response.json({access_token: 'access'});
      }
      assert.equal(path, '/api/v1/agent/tools/get-job-recommendations');
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer access');
      const query = JSON.parse(String(init.body));
      const page = query.page;
      assert.deepEqual(query, {
        locations: ['country:US', 'country:IN'], datePosted: '24h', limit: 50, page,
      });
      if (page === 2) {
        const jobs = Array.from({length: 49}, (_, i) => ({url: `https://example.com/jobs/${i}`}));
        return Response.json({result: {jobs: [{url: url + '?utm_source=page-two'}, ...jobs], hasMore: false}});
      }
      assert.equal(page, 1);
      return Response.json({result: {jobs: [
        {url}, {url: url + '?utm_source=tsenta'}, {url: 'https://127.0.0.1/jobs'}, {url: 'file:///tmp/post'},
        // not your role, or too senior: left out before queuing.
        {url: 'https://example.com/jobs/sales', title: 'Account Executive'}, {url: 'https://example.com/jobs/staff', title: 'Staff Software Engineer'},
      ], hasMore: true}});
    },
  }));
  const run = (page?: number) => app.inject({
    method: 'POST', url: '/api/v1/imports/tsenta', headers: {host: '127.0.0.1:4328'}, payload: {page},
  });

  try {
    const response = await run();
    assert.equal(response.statusCode, 202);
    const {taskIds, matches, nextPage, skipped} = response.json();
    assert.equal(matches, 6); assert.equal(skipped, 2, 'a sales role and a staff role are left out');
    assert.equal(nextPage, 2);
    assert.equal(taskIds.length, 1);
    assert.equal(requests.length, 2);
    assert.deepEqual((await run()).json(), {taskIds: [], matches: 6, skipped: 2, alreadyQueued: 1, nextPage: 2});
    const worker = new Worker(store, async (input) => {
      assert.equal(input, url);
      const posting = {
        '@type': 'JobPosting', title: 'Backend Engineer', description: 'Build APIs in Python.',
        hiringOrganization: {name: 'Example'},
        jobLocation: {address: {addressLocality: 'Boston', addressRegion: 'MA', addressCountry: 'US'}},
      };
      return {url, status: 200, body: `<script type="application/ld+json">${JSON.stringify(posting)}</script>`};
    });
    await worker.tick();
    assert.equal(store.jobs()[0]?.title, 'Backend Engineer');
    assert.deepEqual(store.sources(), []);
    const history = await app.inject({url: '/api/v1/tasks?scope=imports', headers: {host: '127.0.0.1:4328'}});
    assert.equal(history.json().tasks[0].id, taskIds[0]);
    assert.equal(history.json().tasks[0].state, 'succeeded');
    const second = (await run(nextPage)).json();
    assert.equal(second.matches, 50);
    assert.equal(second.taskIds.length, 49);
    assert.equal(second.alreadyQueued, 1);
    assert.equal(second.nextPage, null);
    assert.deepEqual((await run(2)).json(), {taskIds: [], matches: 50, skipped: 0, alreadyQueued: 50, nextPage: null});
    assert.equal((await run(0)).statusCode, 400);
  } finally { await app.close(); db.close(); }
});

test('Tsenta import reports missing setup without reaching the network or queuing work', async () => {
  const db = database(':memory:');
  let contacted = false;
  const app = await createApp(new Store(db), tsentaListings({
    credential: () => null,
    fetch: async () => { contacted = true; throw new Error('Unexpected network request'); },
  }));
  try {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/imports/tsenta', headers: {host: '127.0.0.1:4328'}, payload: {},
    });
    assert.equal(response.statusCode, 400);
    assert.match(response.json().error, /Connect your existing Tsenta account/);
    assert.equal(contacted, false);
    assert.equal((db.prepare("SELECT count(*) AS n FROM tasks WHERE kind='import'").get() as {n: number}).n, 0);
  } finally { await app.close(); db.close(); }
});
