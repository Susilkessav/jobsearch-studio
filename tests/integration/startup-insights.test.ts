// Startups: what gets replies (docs/STARTUPS.md phase 8): startups first touched in the last 30 days, replied
// and interviewing, by source, path, who you wrote to and team size; older touches and untouched startups left out;
// the ranking's weights are the ones the ranking uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {startupInsights, sourceLabel} from '../../apps/server/src/startup-insights.ts';
import {WEIGHTS, startups} from '../../apps/server/src/startups.ts';

const DAY = 86_400_000;

test('What works with startups: replies by source, path, person and size', () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const now = new Date(2026, 11, 9, 12).getTime();
    const lead = (key: string, url: string, details: object = {}) => db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES (?,?,'researching','',1,1,'hiring',?,'Hiring engineers.',1,?)`).run(key, key.toUpperCase(), url, JSON.stringify(details));
    const person = (id: string, key: string, role: string) => db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key) VALUES (?,?,?,?,'public','user',1,?)").run(id, id, role, `${id}@x.example`, key);
    const sent = (id: string, contact: string, at: number) => db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,'email','out','sent','Hi',?,?)").run(id, contact, at, at);
    const reply = (id: string, contact: string, at: number) => db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at) VALUES (?,?,'email','in','received','Yes',?)").run(id, contact, at);
    lead('a', 'https://www.ycombinator.com/companies/a', {source: 'yc', teamSize: 8}); person('pa', 'a', 'CTO'); sent('m1', 'pa', now - 10 * DAY); reply('r1', 'pa', now - 9 * DAY);
    lead('b', 'https://www.ycombinator.com/companies/b', {source: 'yc', teamSize: 30}); person('pb', 'b', 'Engineering Manager'); sent('m2', 'pb', now - 2 * DAY);
    lead('c', 'https://news.ycombinator.com/item?id=3'); person('pc', 'c', 'Technical Recruiter'); sent('m3', 'pc', now - 20 * DAY);
    lead('old', 'https://news.ycombinator.com/item?id=4'); person('po', 'old', 'CEO'); sent('m4', 'po', now - 45 * DAY);
    lead('untouched', 'https://news.ycombinator.com/item?id=5');
    const d = startupInsights(store, now);
    assert.deepEqual([d.touched, d.replied, d.recent], [3, 1, 1], 'A, B, C in 30 days; the 45-day-old touch and the untouched lead left out; B is 2 days old');
    assert.deepEqual(d.bySource.map(g => [g.label, g.touched, g.replied]), [['YC', 2, 1], ['HN Who is hiring', 1, 0]]);
    assert.deepEqual(Object.fromEntries(d.byRole.map(g => [g.label, g.replied])), {'Founder or CTO': 1, 'Engineering lead': 0, Recruiter: 0});
    assert.deepEqual(Object.fromEntries(d.bySize.map(g => [g.label, g.touched])), {'Under 15': 1, '15–50': 1, 'Size unknown': 1});
    assert.deepEqual(d.byPath.map(g => g.label), ['No role: wrote to a person']);
    assert.ok(d.bySource.every(g => g.tooFew), 'groups under 5 say so');
    assert.equal(sourceLabel({signal_url: 'https://www.sec.gov/x', signal_kind: 'launch', details_json: JSON.stringify({source: 'formd'})}), 'SEC Form D');
    assert.equal(sourceLabel({signal_url: 'https://www.linkedin.com/posts/x', signal_kind: 'hiring', details_json: null}), 'LinkedIn posts');
    // The weights shown are the ranking's own: a hiring signal is worth what the list adds for it.
    const hiring = WEIGHTS.find(w => w.key === 'hiring')!;
    assert.equal(startups(store, now).find(r => r.key === 'untouched')!.score, hiring.points, 'a bare HN hiring lead scores the hiring weight');
    assert.deepEqual(d.weights, WEIGHTS);
  } finally { db.close(); }
});
