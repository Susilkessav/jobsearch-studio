// Watch the pool (docs/archive/STARTUP-FLOW.md phase 6): a fitting role, a raise or a launch that arrives after Studio
// started watching a startup is news: +30 for 7 days, its first reason; the first sighting isn't news; a startup you've
// already written to gets told about the new role.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {startups, WEIGHTS} from '../../apps/server/src/startups.ts';
import {queueItems} from '../../apps/web/src/approve-queue.tsx';

const DAY = 86_400_000;

test('News since Studio started watching', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  try {
    const lead = (key: string, createdAt: number, extra = '{}') => db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES (?,?,'researching','',?,?,'hiring','https://news.ycombinator.com/item?id=1','Hiring engineers.',?,?)`).run(key, key[0].toUpperCase() + key.slice(1), createdAt, createdAt, createdAt, extra);
    lead('acme', now - 10 * DAY); lead('fresh', now - 3600000);
    lead('funded', now - 20 * DAY, JSON.stringify({raised: {amount: 3000000, at: now - 2 * DAY}}));
    for (const [co, title] of [['Acme', 'Data Engineer'], ['Fresh', 'Data Engineer']])
      store.enqueue('import', 'manual', co, {url: `https://jobs.ashbyhq.com/${co.toLowerCase()}/1`, title, company: co, location: 'Boston, MA', text: 'Entry level. Python and SQL. '.repeat(10)});
    for (let t; (t = store.claim('t')); ) await new Worker(store).run(t);
    const row = (k: string) => startups(store, Date.now()).find(r => r.key === k)!; // after the imports: their time is the past
    const news = WEIGHTS.find(w => w.key === 'news')!.points;
    assert.equal(row('acme').news, 'Acme just posted Data Engineer (today)');
    assert.equal(row('acme').reasons[0], 'Acme just posted Data Engineer (today)', 'said first: the reason to act today');
    assert.equal(row('fresh').news, null, 'a lead and its role seen together: a first sighting, not news');
    assert.equal(row('acme').score - row('fresh').score, news, 'worth the news weight');
    assert.equal(row('funded').news, 'Funded just raised $3M (2 days ago)');

    // Already written to before the role appeared: told about it.
    db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key) VALUES ('mia','Mia','CTO','mia@acme.example','public','user',1,'acme')").run();
    db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES ('m1','mia','email','out','sent','Hi Mia',?,?)").run(now - 3 * DAY, now - 3 * DAY);
    const acme = row('acme');
    assert.equal(acme.roleNews?.title, 'Data Engineer'); assert.equal(acme.stage, 'touched', 'written to, a role to apply to: started');
    const q = queueItems({followups: [], today: [], inMotion: [acme]});
    assert.deepEqual(q.map(x => [x.id, x.kind, x.p?.name]), [['n:acme', 'news', 'Mia']]);
  } finally { db.close(); }
});
