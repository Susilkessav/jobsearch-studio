// Which wording gets answers: each person once, by the first message; only an answer after it counts; someone
// written to under 14 days ago is still waiting; an edited note is apart from the wording it started from.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {wordingResults} from '../../apps/server/src/wording-results.ts';

test('answers are counted per person and wording, with time to answer', () => {
  const db = database(':memory:'), store = new Store(db), DAY = 86400000, now = Date.parse('2027-01-20T12:00:00Z'); let n = 0;
  db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES ('j','opening',1,1)").run();
  const person = () => { const id = `c${++n}`; db.prepare("INSERT INTO contacts (id,company_key,name,relationship,source,created_at) VALUES (?,'acme',?,'public','manual',1)").run(id, id); return id; };
  const send = (c: string, daysAgo: number, d: object | null) => { const id = `m${++n}`; db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES (?,'j',?,'linkedin','out','sent','x',?,?)").run(id, c, now - daysAgo * DAY, now - daysAgo * DAY);
    if (d) store.event('j', 'message_sent', {messageId: id, channel: 'linkedin', ...d}); };
  const answer = (c: string, daysAgo: number) => db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at) VALUES (?,'j',?,'linkedin','in','received','ok',?)").run(`m${++n}`, c, now - daysAgo * DAY);
  try {
    const t = {wording: 'template', style: 3, edited: false}, a = person(), b = person(), c = person(), d = person(), old = person();
    send(a, 20, t); answer(a, 18); send(a, 17, {wording: 'followup'}); // the follow-up isn't a second person
    send(b, 20, t); answer(b, 25); // said before you wrote: not an answer to it
    send(c, 3, t); answer(c, 1); // under 14 days: waiting, answered or not
    send(d, 20, {...t, edited: true}); answer(d, 19); send(old, 40, null);
    assert.deepEqual(wordingResults(store, now), [
      {wording: 'template', style: 3, edited: false, people: 2, waiting: 1, answered: 1},
      {wording: 'template', style: 3, edited: true, people: 1, waiting: 0, answered: 1},
      {wording: 'unknown', style: null, edited: false, people: 1, waiting: 0, answered: 0}]);
  } finally { db.close(); }
});
