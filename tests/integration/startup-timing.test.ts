// Timing, tune-up and habit (docs/archive/STARTUP-FLOW.md phase 9): an email waits for the recipient's Tue–Thu morning
// when their place is known; the Monday tune-up suggests from your replies and changes a source's weight only on Yes,
// once a week; the 8 AM nudge sums up today's session and the 5 PM one comes only when the minimum isn't met.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {morningIn, zoneOf} from '../../apps/server/src/recipient-time.ts';
import {answerTune, tuneSuggestions} from '../../apps/server/src/startup-insights.ts';
import {startups} from '../../apps/server/src/startups.ts';
import {startupNudge} from '../../apps/server/src/notify.ts';

const DAY = 86_400_000;

test('Recipient morning', () => {
  assert.equal(zoneOf('Boston, MA'), 'America/New_York'); assert.equal(zoneOf('San Francisco, CA, USA'), 'America/Los_Angeles');
  assert.equal(zoneOf('Austin'), 'America/Chicago'); assert.equal(zoneOf('Remote'), null); assert.equal(zoneOf('Bengaluru, KA, India'), null);
  const friNoonUtc = Date.UTC(2026, 11, 11, 17); // Fri 12:00 in New York
  const t = morningIn('America/New_York', friNoonUtc);
  assert.equal(new Date(t).toISOString(), '2026-12-15T13:00:00.000Z', 'Tue Dec 15, 8:00 AM in New York');
  const inWindow = Date.UTC(2026, 11, 16, 14, 7); // Wed 9:07 AM New York
  assert.equal(morningIn('America/New_York', inWindow), inWindow, 'already their morning: now');
});

test('Monday tune-up and the nudges', () => {
  const db = database(':memory:'), store = new Store(db), now = new Date(2026, 11, 14, 8, 30).getTime(); // a Monday
  try {
    // 5 HN startups touched, 3 replied; 5 from LinkedIn posts touched, none replied.
    for (let i = 0; i < 10; i++) {
      const hn = i < 5, key = `s${i}`;
      db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at) VALUES (?,?,'researching','',1,1,'hiring',?,'We are a seed-stage startup.',?)`)
        .run(key, key.toUpperCase(), hn ? `https://news.ycombinator.com/item?id=${i}` : `https://www.linkedin.com/posts/${i}`, now - 20 * DAY);
      db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key) VALUES (?,?,'CTO',?,'public','user',1,?)").run(`p${i}`, `P${i}`, `p${i}@x.example`, key);
      db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,'email','out','sent','Hi',?,?)").run(`m${i}`, `p${i}`, now - 10 * DAY, now - 10 * DAY);
      if (hn && i < 3) db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at) VALUES (?,?,'email','in','received','Sure',?)").run(`r${i}`, `p${i}`, now - 9 * DAY);
    }
    const s = tuneSuggestions(store, now);
    assert.deepEqual(s.suggestions.map(x => [x.source, x.points]), [['HN Who is hiring', 10]]);
    const before = startups(store, now).find(r => r.key === 's4')!.score;
    assert.deepEqual(answerTune(store, 'HN Who is hiring', 10, false, now).suggestions, [], 'No: asked again next week, not this one');
    assert.equal(startups(store, now).find(r => r.key === 's4')!.score, before, 'No changes nothing');
    const nextWeek = now + 7 * DAY;
    answerTune(store, 'HN Who is hiring', 10, true, nextWeek);
    assert.ok(startups(store, nextWeek).find(r => r.key === 's4')!.reasons.includes('your tune-up: HN Who is hiring +10'), 'Yes: +10 for HN leads');

    // Nudges: at 8:30 the session sum-up, once; at 5:30 only when the minimum isn't met.
    const said: string[] = []; const n = (_: string, text: string) => { said.push(text); };
    db.prepare("INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at) VALUES ('fresh','Fresh','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=99','A seed-stage startup hiring.',?)").run(now - DAY);
    const am = startupNudge(store, n, now);
    assert.match(am!, /startup.* · about \d+ min\. Startups → Start today's session\./);
    assert.equal(startupNudge(store, n, now + 3600_000), null, 'once a morning');
    const pm = startupNudge(store, n, new Date(2026, 11, 14, 17, 30).getTime());
    assert.match(pm!, /^0 of 5 startups worked today: \d+ left/);
    assert.equal(startupNudge(store, n, new Date(2026, 11, 19, 9).getTime()), null, 'never on a weekend');
    assert.equal(said.length, 2);
  } finally { db.close(); }
});
