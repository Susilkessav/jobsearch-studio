// Whose answer it is: someone you wrote to answering you was counted as the employer answering the application,
// so Insights read 33% replies with outreach against 1% without. The two are counted apart, the same on every screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {peopleAnswered, repliedAt} from '../../apps/server/src/counts.ts';
import {funnel, weekly, weeklyReview} from '../../apps/server/src/insights.ts';
import {sourceYield} from '../../apps/server/src/yield.ts';

test('an employer reply and an answer to your own message are two counts', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now(), H = 3600000;
  try {
    for (const c of ['Asked', 'Employer', 'Recruiter', 'Mailed', 'Quiet']) { store.enqueue('import', 'manual', c, {title: 'Data Engineer', company: c, location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('t')!); }
    const job = (c: string) => store.jobs().find(j => j.company === c)!.id;
    for (const j of store.jobs()) { store.event(j.id, 'submitted', {evidence: 'user_report'}); }
    db.prepare("UPDATE job_events SET created_at=? WHERE kind='submitted'").run(now - 5 * H);
    const person = (id: string, company: string, email = '') => db.prepare('INSERT INTO contacts (id,name,role,email,relationship,source,created_at,job_id,company_key) VALUES (?,?,?,?,?,?,?,?,?)').run(id, id, 'Engineer', email, 'public', 'test', now, job(company), company.toLowerCase());
    let n = 0; const msg = (contact: string, company: string, direction: 'in' | 'out', at: number) => db.prepare('INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(`m${n++}`, job(company), contact, 'linkedin', direction, direction === 'in' ? 'received' : 'sent', 'Hi', at, at);
    // You wrote first, before applying, and they answered.
    person('ann', 'Asked'); msg('ann', 'Asked', 'out', now - 6 * H); msg('ann', 'Asked', 'in', now - 2 * H);
    // The employer's own email, and a recruiter who wrote to you first.
    store.event(job('Employer'), 'reply_received', {mailId: 'e1', from: 'Jane'});
    person('rae', 'Recruiter'); msg('rae', 'Recruiter', 'in', now - 2 * H);
    // An email answer from someone you had emailed is theirs, not the employer's answer to the application.
    person('max', 'Mailed', 'max@mailed.example'); msg('max', 'Mailed', 'out', now - 6 * H);
    db.prepare(`INSERT INTO mail_receipts (message_id,received_at,from_addr,subject,kind,verdict,job_id,job_ids_json,reason,state,created_at,suggest)
      VALUES ('x1',?,'Max <Max@mailed.example>','Re: hi','reply','status',?,'[]','a reply','accepted',?,'reply')`).run(now - H, job('Mailed'), now);
    store.event(job('Mailed'), 'reply_received', {mailId: 'x1', from: 'Max'});

    assert.deepEqual([...repliedAt(store).keys()].sort(), [job('Employer'), job('Recruiter')].sort());
    const f = funnel(store, now + 1000);
    assert.deepEqual([f.all.n, f.all.replied, f.all.person], [5, 2, 2]);
    const reached = f.byOutreach['prior outreach reported by you'], cold = f.byOutreach['applied cold'];
    assert.deepEqual([reached.n, reached.replied, reached.person], [2, 0, 2], 'answers to your messages are no employer reply');
    assert.deepEqual([cold.n, cold.replied, cold.person], [3, 2, 0]);
    assert.equal(weekly(store, now + 1000).total.replied, 2);
    assert.equal(sourceYield(store).reduce((s, r) => s + r.replied, 0), 2);
    assert.equal(peopleAnswered(store), 1, 'ann: max answered by email, with no message kept');
    assert.equal(peopleAnswered(store, now), 0);
    assert.equal(typeof weeklyReview(store, now).week.people, 'number');
  } finally { db.close(); }
});
