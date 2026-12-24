// Reliability plan step 4: health per site and extension version from the run records, and a site that may
// submit by itself pauses when its clean share halves. An open question you haven't answered is not a fault; resuming
// a site counts afresh, so it isn't paused again at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {autoRoutes, checkSiteHealth, siteHealth, testedSite} from '../../apps/server/src/auto.ts';

test('site health: open questions are clean, a broken week pauses Greenhouse, resuming counts afresh', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now(), DAY = 864e5, app = Fastify();
  autoRoutes(app, store, () => now, () => 'key');
  let n = 0;
  const run = (code: string, at: number, version = '0.17.107', reason: string | null = null) => {
    const id = `j${++n}`; db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES (?,'opening',1,1)").run(id);
    db.prepare("INSERT INTO auto_runs (id,job_id,posting_key,browser,ext_version,started_at,ended_at,code,reason,submit) VALUES (?,?,?,?,?,?,?,?,?,'no')")
      .run(`r${n}`, id, `greenhouse:acme:${n}`, 'chrome', version, at, at + 1000, code, reason ?? code);
  };
  const gh = 'https://job-boards.greenhouse.io/acme/jobs/1';
  try {
    for (let i = 0; i < 6; i++) run('question_open', now - 10 * DAY); // the week before: all clean
    for (let i = 0; i < 6; i++) run('question_open', now - DAY, '0.17.106');
    run('limit_reached', now - DAY); // not a fill at all
    checkSiteHealth(store, now);
    let h = siteHealth(store, now).find(x => x.site === 'Greenhouse')!;
    assert.deepEqual([h.week.runs, h.week.clean, h.before.runs], [6, 6, 6]);
    assert.ok(testedSite(gh), 'questions waiting for you never pause a site');

    for (let i = 0; i < 6; i++) run('form_not_found', now - DAY);
    run('question_open', now - DAY, '0.17.107', '1 field(s) failed to fill');
    h = siteHealth(store, now).find(x => x.site === 'Greenhouse')!;
    assert.deepEqual(h.versions.map(v => [v.version, v.clean, v.runs]), [['0.17.106', 6, 6], ['0.17.107', 0, 7]], 'by extension version');
    checkSiteHealth(store, now);
    assert.equal(testedSite(gh), false, 'clean share 46% after 100%: paused');
    const trust = (await app.inject({method: 'GET', url: '/api/v1/auto/trust'})).json();
    assert.match(trust.paused[0].why, /clean fills fell to 46% of 13 runs this week \(100% the week before\); most often: form not found/);
    assert.ok(trust.health.some((x: any) => x.site === 'Greenhouse'), 'Settings gets the numbers');

    await app.inject({method: 'POST', url: '/api/v1/auto/trust/Greenhouse', payload: {action: 'resume'}});
    checkSiteHealth(store, now);
    assert.ok(testedSite(gh), 'resumed: the bad week before it is not counted again');
  } finally { await app.close(); db.close(); }
});
