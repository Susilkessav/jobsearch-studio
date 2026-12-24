// Companies to follow (docs/JOB-COLLECTION.md phase 5): visa sponsors for entry-level roles in your families,
// most filings first; consulting firms hidden unless asked; employers already followed or set aside left out; Follow
// uses a board Studio knows from a job of theirs, else a Greenhouse board whose name matches, else asks for a link.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {leadRoutes, sponsorLeads} from '../../apps/server/src/leads.ts';

const put = (store: Store, key: string, name: string, titles: [string, number][]) => store.db.prepare(`INSERT INTO sponsor_history
  (employer_key,fiscal_year,source,employer_name,filings,certified,titles_json,states_json,imported_at) VALUES (?,2026,'q1.xlsx',?,?,?,?,?,1)`)
  .run(key, name, titles.reduce((n, t) => n + t[1], 0), titles.reduce((n, t) => n + t[1], 0), JSON.stringify(titles.map(([title, filings]) => ({title, filings, medianWage: 120000}))), JSON.stringify({CA: 3}));

test('Visa sponsors to follow: ranked, filtered, followed through a known or matching board', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  try {
    put(store, 'acme robotics', 'Acme Robotics, Inc.', [['Software Engineer I', 6], ['Senior Software Engineer', 40]]);
    put(store, 'beta', 'Beta, Inc.', [['Data Engineer', 9]]);
    put(store, 'gamma', 'Gamma LLC', [['Machine Learning Engineer', 3]]);
    put(store, 'infy consulting', 'Infy Consulting Services', [['Software Developer', 50]]);
    put(store, 'delta', 'Delta Corp', [['Accountant', 20], ['Software Engineer', 1]]);
    put(store, 'followed', 'Followed Inc.', [['Software Engineer', 30]]);
    store.addBoard('Followed', 'followed', 'https://followed.example/careers');
    // A job of Acme's from a Workday link: Workday boards are off, so it isn't offered as Acme's board.
    store.enqueue('import', 'manual', 'a', {url: 'https://acme.wd1.myworkdayjobs.com/Careers/job/San-Jose/Software-Engineer-I_R1', title: 'Software Engineer I', company: 'Acme Robotics', location: 'San Jose, CA', text: 'New grads.'});
    await new Worker(store).run(store.claim('w')!);
    const list = (o = {}) => sponsorLeads(store, o).leads.map(l => [l.key, l.fitting]);
    assert.deepEqual(list(), [['beta', 9], ['acme robotics', 6], ['gamma', 3]], 'senior titles, other families, consulting, too few and followed are left out');
    assert.deepEqual(list({consulting: true})[0], ['infy consulting', 50]);
    assert.deepEqual(list({q: 'gam'}), [['gamma', 3]]);
    assert.ok(!sponsorLeads(store).leads.find(l => l.key === 'acme robotics')!.board);

    const asked: string[] = [];
    leadRoutes(app, store, async url => { asked.push(url); if (url.endsWith('/boards/beta')) return {body: JSON.stringify({name: 'Beta'})};
      if (url.endsWith('/boards/gamma')) return {body: JSON.stringify({name: 'Gamma Rays Ltd'})}; throw new Error('Source returned HTTP 404.'); });
    const follow = (k: string) => app.inject({method: 'POST', url: `/api/v1/sponsors/leads/${encodeURIComponent(k)}/follow`});
    let r = await follow('acme robotics'); assert.equal(r.statusCode, 404); assert.equal(r.json().needLink, true);
    assert.ok(asked.every(u => !/myworkday/.test(u)), 'nothing asked of Workday');
    r = await follow('beta'); assert.deepEqual([r.statusCode, r.json().ats, r.json().board], [200, 'greenhouse', 'beta']);
    const beta = r.json();
    db.prepare("UPDATE sources SET access_state='paused' WHERE id=?").run(beta.sourceId);
    const replay = await follow('beta');
    assert.deepEqual([replay.statusCode, replay.json().sourceId, replay.json().taskId, replay.json().state], [200, beta.sourceId, beta.taskId, 'paused']);
    r = await follow('gamma'); assert.equal(r.statusCode, 404, "a board named for someone else isn't theirs"); assert.equal(r.json().needLink, true);
    assert.deepEqual(list(), [['acme robotics', 6], ['gamma', 3]], 'followed employers leave the list');
    await app.inject({method: 'POST', url: '/api/v1/sponsors/leads/gamma/dismiss'});
    assert.deepEqual(list(), [['acme robotics', 6]], 'set aside for good');
  } finally { await app.close(); db.close(); }
});
