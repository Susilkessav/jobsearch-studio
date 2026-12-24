// Spacing (docs/archive/STARTUP-FLOW.md phase 7): one note a company a day; at a startup under 50 people a week
// between people, so the first one can answer; held notes leave the queue and are listed as held; a reply lifts it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {startups} from '../../apps/server/src/startups.ts';
import {heldItems, queueItems} from '../../apps/web/src/approve-queue.tsx';

const DAY = 86_400_000, H = 3_600_000;

test('A second note to the same company waits', () => {
  const db = database(':memory:'), store = new Store(db), t0 = new Date(2026, 11, 10, 10).getTime();
  try {
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json,picked_on)
      VALUES ('zed','Zed','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=1','Hiring.',?,'{"teamSize":8}',?)`).run(t0 - DAY, '2026-12-10');
    db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key) VALUES ('kim','Kim','CTO','kim@zed.example','public','user',1,'zed'),('lee','Lee','Engineer','lee@zed.example','public','user',1,'zed')").run();
    db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES ('m1','kim','linkedin','out','sent','Hi Kim',?,?)").run(t0 - 2 * H, t0 - 2 * H);
    const row = (now: number) => startups(store, now).find(r => r.key === 'zed')!;
    assert.match(row(t0).hold!.why, /one note a day at Zed: you wrote to Kim today/);
    assert.match(row(t0 + 3 * DAY).hold!.why, /Zed is small: give Kim a week to answer first/);
    assert.equal(row(t0 + 8 * DAY).hold, null, 'after a week, free');
    // The queue: Lee's note isn't offered while held, and it's listed as held.
    const held = {followups: [], today: [{...row(t0), stage: 'today', steps: [{key: 'reach', done: false, required: true}]}], inMotion: []};
    assert.deepEqual(queueItems(held).map(x => x.id), []); assert.deepEqual(heldItems(held).map((r: any) => r.key), ['zed']);
    db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at) VALUES ('r1','kim','linkedin','in','received','Thanks!',?)").run(t0 - H);
    assert.equal(row(t0).hold, null, 'a reply: no hold');
  } finally { db.close(); }
});
