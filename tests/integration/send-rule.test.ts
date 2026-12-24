// Sending by rule (docs/STARTUPS.md §14): off sends nothing; Trial lists and sends nothing; On queues only
// unedited rule-written drafts of approved kinds, to a named person's trusted address, at least 12 hours ahead, within
// the daily limit, marking samples; an edited draft or a shared inbox waits for you; "unsubscribe" marks Do not
// contact; bounces or a No on a sample pause it and cancel what's queued.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {draftMessage, RULE_VERSION} from '../../apps/server/src/outreach.ts';
import {preview, qualifying, rule, sendRuleTick} from '../../apps/server/src/send-rule.ts';
import {Worker} from '../../apps/server/src/worker.ts';

const H = 3_600_000;

test('Sending by rule, with its safeguards', async () => {
  const db = database(':memory:'), store = new Store(db), now = new Date(2026, 11, 14, 9).getTime();
  try {
    const set = (r: object) => db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('send-rule',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify({...rule(store), ...r}));
    const lead = (key: string, size = 8) => db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES (?,?,'researching','',1,1,'hiring','https://news.ycombinator.com/item?id=1','We are rebuilding our Airflow pipelines in Python and SQL.',?,?)`).run(key, key[0].toUpperCase() + key.slice(1), now - 2 * 86_400_000, JSON.stringify({teamSize: size}));
    const person = (id: string, key: string, email: string, o: string = "'user'") => db.prepare(`INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key,company_name) VALUES (?,?,'CTO',?,'public',${o},1,?,?)`).run(id, id, email, key, key);
    lead('acme'); lead('beta'); lead('gamma'); person('mia', 'acme', 'mia@acme.example'); person('lee', 'beta', 'lee@beta.example'); person('team', 'gamma', 'hello@gamma.example');
    db.prepare("UPDATE contacts SET role='Shared inbox' WHERE id='team'").run();
    const mia = draftMessage(store, 'mia', {intent: 'hiring_inquiry', channel: 'email'}, now).id;
    const lee = draftMessage(store, 'lee', {intent: 'hiring_inquiry', channel: 'email'}, now).id;
    const team = draftMessage(store, 'team', {intent: 'hiring_inquiry', channel: 'email'}, now).id;
    db.prepare("UPDATE messages SET body=body || ' (edited)' WHERE id=?").run(lee);
    const sends = () => db.prepare('SELECT message_id, by_rule, sample, due_at, state FROM sends').all() as any[];

    assert.deepEqual(sendRuleTick(store, now), {stopped: 0, queued: 0}); assert.equal(sends().length, 0, 'off: nothing');
    set({mode: 'on'}); sendRuleTick(store, now); assert.equal(sends().length, 0, 'on, but no template approved: nothing');
    set({mode: 'trial', intents: {hiring_inquiry: {version: RULE_VERSION - 1, at: now}}});
    sendRuleTick(store, now);
    assert.deepEqual(rule(store).trial!.items, [], 'an older approval does not cover the revised draft');
    set({mode: 'trial', intents: {hiring_inquiry: {version: RULE_VERSION, at: now}}});
    sendRuleTick(store, now);
    assert.deepEqual(rule(store).trial!.items.map(x => x.messageId), [mia], 'trial: Mia only (Lee edited, a shared inbox never)'); assert.equal(sends().length, 0, 'trial sends nothing');
    assert.ok(!qualifying(store, now).some(x => x.messageId === team || x.messageId === lee));
    // A mailbox saved as a person ("Marketing") never goes by rule.
    lead('mlabs'); person('mkt', 'mlabs', 'marketing@mlabs.example', "'site'");
    const mkt = draftMessage(store, 'mkt', {intent: 'hiring_inquiry', channel: 'email'}, now).id;
    assert.ok(!qualifying(store, now).some(x => x.messageId === mkt), 'marketing@ is a mailbox');
    // About a role: only once you've applied to it.
    store.enqueue('import', 'manual', 'r', {url: 'https://jobs.ashbyhq.com/acme/9', title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python, SQL and Airflow pipelines. '.repeat(10)});
    for (let t; (t = store.claim('t')); ) await new Worker(store).run(t);
    const jobId = store.jobs()[0].id; set({intents: {hiring_inquiry: {version: RULE_VERSION, at: now}, posted_role: {version: RULE_VERSION, at: now}}});
    person('ann', 'acme', 'ann@acme.example'); const role = draftMessage(store, 'ann', {intent: 'posted_role', channel: 'email', jobId}, now).id;
    assert.ok(!qualifying(store, now).some(x => x.messageId === role), 'not applied: waits for you');
    db.prepare("DELETE FROM messages WHERE id=?").run(role); store.event(jobId, 'submitted', {evidence: 'user_report'});
    const role2 = draftMessage(store, 'ann', {intent: 'posted_role', channel: 'email', jobId}, now).id;
    assert.ok(qualifying(store, now).some(x => x.messageId === role2), 'applied: may go');
    db.prepare("DELETE FROM messages WHERE id=?").run(role2);

    set({mode: 'on', perDay: 1}); sendRuleTick(store, now);
    const s = sends(); assert.equal(s.length, 1); assert.equal(s[0].message_id, mia); assert.equal(s[0].by_rule, 1); assert.equal(s[0].sample, 1, 'the first is a sample');
    assert.ok(s[0].due_at >= now + 12 * H, 'at least 12 hours on the Going out list');
    // The daily limit: another qualifying draft waits for tomorrow.
    lead('delta'); person('dan', 'delta', 'dan@delta.example'); draftMessage(store, 'dan', {intent: 'hiring_inquiry', channel: 'email'}, now);
    sendRuleTick(store, now + H); assert.equal(sends().length, 1, 'limit 1 a day');

    // "Unsubscribe": Do not contact.
    db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at) VALUES ('in1','lee','email','in','received','Please unsubscribe me.',?)").run(now);
    assert.equal(sendRuleTick(store, now + 2 * H).stopped, 1); assert.equal((db.prepare("SELECT do_not_contact d FROM contacts WHERE id='lee'").get() as any).d, 1);

    // A No on the sample: paused, and what's queued is cancelled.
    db.prepare("UPDATE sends SET sample_answer='no'").run();
    assert.equal(sendRuleTick(store, now + 3 * H).paused, 'you answered No on a sample');
    assert.deepEqual(sends().map(x => x.state), ['cancelled']); assert.equal(rule(store).paused!.why, 'you answered No on a sample');
  } finally { db.close(); }
});

// with no draft in the current wording yet, Settings shows one written for a real person and rolled back.
test('Send by rule: a preview of the wording is written and not kept', () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  try {
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES ('acme','Acme','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=1','We are rebuilding our Airflow pipelines in Python and SQL.',?,'{}')`).run(now - 86_400_000);
    db.prepare("INSERT INTO contacts (id,name,role,relationship,source,created_at,company_key,company_name) VALUES ('mia','Mia Chen','CTO','public','user',1,'acme','Acme')").run();
    const p = preview(store, 'hiring_inquiry');
    assert.ok(p, 'a person with no email still gives a preview'); assert.match(p!.body, /Hi Mia/); assert.match(p!.preview, /not saved/);
    assert.equal((db.prepare('SELECT count(*) n FROM messages').get() as any).n, 0, 'nothing saved');
    assert.equal((db.prepare("SELECT email FROM contacts WHERE id='mia'").get() as any).email, null, 'the placeholder address is gone');
    assert.equal(preview(store, 'follow_up'), null, 'no sent email: no follow-up preview');
  } finally { db.close(); }
});
