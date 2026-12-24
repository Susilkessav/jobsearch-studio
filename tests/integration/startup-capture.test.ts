// Capture and follow-through (docs/archive/STARTUP-FLOW.md phase 10): a page you add becomes a startup you added (its
// own site kept, a job board's not); a promised referral is checked after 3 days, then thanked, in the queue after
// replies; a post that asks for replies there says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {startups} from '../../apps/server/src/startups.ts';
import {prepRoutes} from '../../apps/server/src/startup-prep.ts';
import {queueItems} from '../../apps/web/src/approve-queue.tsx';

const DAY = 86_400_000;

test('Capture, referrals and reply on their post', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); prepRoutes(app, store);
  try {
    const cap = (payload: object) => app.inject({method: 'POST', url: '/api/v1/startups/capture', payload});
    assert.deepEqual((await cap({company: 'Nimbus', url: 'https://nimbus.example/blog/launch', title: 'We launched Nimbus | Nimbus'})).json(), {key: 'nimbus', added: true});
    assert.equal((await cap({company: 'Nimbus', url: 'https://nimbus.example/about'})).json().added, false, 'once');
    assert.equal((await cap({company: 'Board', url: 'https://jobs.ashbyhq.com/board/1'})).statusCode, 200);
    assert.equal((await cap({company: '', url: 'https://x.example'})).statusCode, 400);
    const row = (k: string, now = Date.now()) => startups(store, now).find(r => r.key === k)!;
    assert.equal(row('nimbus').reasons[0], 'startup: you added it'); assert.equal(row('nimbus').website, 'https://nimbus.example');
    for (const [company, url, source] of [
      ['Speck', 'https://speedrun-talent-network.com/companies/speck', 'a16z Speedrun'],
      ['Orbit', 'https://jobs.eclipse.capital/companies/orbit', 'Eclipse'],
      ['Photon', 'https://jobs.luxcapital.com/companies/photon', 'Lux Capital'],
    ]) {
      const {key} = (await cap({company, url})).json();
      assert.equal(row(key).source, source);
      assert.equal(row(key).website, null);
    }
    assert.equal(row('board').website, null, "a job board isn't their website");

    // Referral: promised → (3 days) check → it went in → thank → done.
    db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key) VALUES ('mia','Mia','CTO','mia@nimbus.example','public','user',1,'nimbus')").run();
    const ref = (step: string) => app.inject({method: 'POST', url: '/api/v1/startups/nimbus/referral', payload: {step, contactId: 'mia'}});
    await ref('promised');
    assert.equal(row('nimbus').referral!.name, 'Mia'); assert.equal(row('nimbus').referral!.due, null, 'not yet: give it 3 days');
    const later = Date.now() + 3 * DAY + 1000;
    assert.equal(row('nimbus', later).referral!.due!.kind, 'check');
    const q = queueItems({followups: [], today: [], inMotion: [row('nimbus', later)]});
    assert.deepEqual(q.map(x => [x.kind, x.p?.name]), [['referral', 'Mia']]);
    await ref('confirmed'); assert.equal(row('nimbus').referral!.due!.kind, 'thank');
    await ref('thanked'); assert.equal(row('nimbus').referral!.due, null);

    // A post that asks for replies there.
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at)
      VALUES ('pond','Pond','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=7','Pond | SF | We are a seed startup. Reply here or email me.',1)`).run();
    assert.equal(row('pond').replyOnPost, true); assert.equal(row('nimbus').replyOnPost, false);
  } finally { await app.close(); db.close(); }
});
