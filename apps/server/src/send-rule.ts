// Sending by rule (owner's decision docs/STARTUPS.md §14): an email written by Studio's rule-based draft
// (outreach.ts draftMessage), unedited, of a kind whose template you approved once, to a named person whose address
// was written publicly, confirmed by Hunter or added by you, goes without a one-by-one approval: it is queued at least
// 12 hours ahead (and for their morning) on the Going out list, where you can remove it until it goes.
// Off by default; Trial shows what would go and sends nothing; only you turn it on. Stops: a daily limit; more than 2
// bounces in a day or over 5% in a week pauses it; "unsubscribe"/"not interested" marks the person Do not contact; 1 in
// 10 sent is shown to you for a "Right?", and No pauses it. Shared inboxes and LinkedIn are never sent by rule.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {ROLE_MAILBOX, RULE_VERSION, draftMessage, isSharedInbox, ruleSha} from './outreach.ts';
import {approveSend} from './sending.ts';
import {startups} from './startups.ts';

const H = 3_600_000, DAY = 24 * H;
export const INTENTS = {hiring_inquiry: 'A startup with no posted role', posted_role: 'About a role (after you applied)', follow_up: 'Follow-up'} as const;
type Intent = keyof typeof INTENTS;
export type Rule = {mode: 'off' | 'trial' | 'on'; perDay: number; intents: Partial<Record<Intent, {version: number; at: number}>>; paused?: {why: string; at: number} | null;
  trial?: {at: number; items: {messageId: string; company: string; name: string; subject: string}[]}};
const KEY = 'send-rule';
export const rule = (store: Store): Rule => { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(KEY) as {v: string} | undefined;
  return {mode: 'off', perDay: 5, intents: {}, paused: null, ...(r ? JSON.parse(r.v) : {})}; };
const save = (store: Store, r: Rule) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(KEY, JSON.stringify(r));

// The drafts that may go by rule now, oldest first, and why each other one can't (for Trial and the settings page).
export function qualifying(store: Store, now = Date.now()) {
  const r = rule(store), db = store.db;
  const rows = new Map(startups(store, now).map(x => [x.key, x]));
  const out: {messageId: string; company: string; name: string; subject: string}[] = [];
  for (const m of db.prepare(`SELECT m.*, c.name, c.email, c.email_status, c.source, c.do_not_contact, c.role, c.company_key ck FROM messages m JOIN contacts c ON c.id=m.contact_id
      WHERE m.direction='out' AND m.state='draft' AND m.channel='email' AND m.outreach_evidence IS NOT NULL ORDER BY m.created_at`).all() as any[]) {
    const e = JSON.parse(m.outreach_evidence), intent = e.intent as Intent;
    if (e.rule !== RULE_VERSION || r.intents[intent]?.version !== RULE_VERSION) continue; // not rule-written, or its kind not approved
    if (e.ruleSha !== ruleSha(m.subject, m.body)) continue; // you edited it: it's yours to approve
    // "About a role" is approved for after you applied (two "I'm interested" notes would have gone before).
    if (intent === 'posted_role' && !(m.job_id && db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(m.job_id))) continue;
    if (!m.email || m.do_not_contact || m.email_status === 'bounced' || isSharedInbox(m) || ROLE_MAILBOX.test(m.email)) continue; // a person only
    if (!(m.email_status === 'confirmed' || ['post', 'site', 'user'].includes(m.source))) continue; // an address of uncertain origin
    const s = m.ck && rows.get(m.ck);
    if (s && (s.stage === 'closed' || (s.notStartup && !s.picked_on) || (intent !== 'follow_up' && s.hold))) continue;
    if (db.prepare("SELECT 1 FROM sends WHERE message_id=? AND state IN ('queued','held','sending','unknown','sent')").get(m.id)) continue;
    out.push({messageId: m.id, company: s?.company || m.ck || '', name: m.name, subject: m.subject || ''});
  }
  return out;
}

const dayStart = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const STOP_WORDS = /\b(unsubscribe|stop (emailing|contacting|messaging)|remove me|not interested|please (do not|don'?t) (email|contact))\b/i;

// Every 15 minutes (worker.ts). Returns what it did, for the log and the tests.
export function sendRuleTick(store: Store, now = Date.now()) {
  const db = store.db, r = rule(store);
  // A reply asking to stop: Do not contact, whatever the mode.
  let stopped = 0;
  for (const m of db.prepare("SELECT contact_id, body FROM messages WHERE direction='in' AND created_at>=? AND contact_id IS NOT NULL").all(now - 7 * DAY) as any[])
    if (STOP_WORDS.test(m.body || '')) stopped += db.prepare('UPDATE contacts SET do_not_contact=1 WHERE id=? AND do_not_contact=0').run(m.contact_id).changes;
  if (r.mode === 'off') return {stopped, queued: 0};
  if (r.mode === 'trial') { save(store, {...r, trial: {at: now, items: qualifying(store, now)}}); return {stopped, queued: 0, trial: r.trial?.items.length}; }
  // Pause on bounces: more than 2 in a day, or over 5% of 10+ sent by rule in a week; or a "No" on a sample.
  const sentBy = (since: number) => (db.prepare("SELECT count(*) n FROM sends WHERE by_rule=1 AND state='sent' AND sent_at>=?").get(since) as any).n as number;
  const bouncedBy = (since: number) => (db.prepare("SELECT count(*) n FROM sends s JOIN messages m ON m.id=s.message_id WHERE s.by_rule=1 AND m.state='bounced' AND s.sent_at>=?").get(since) as any).n as number;
  const no = db.prepare("SELECT 1 FROM sends WHERE by_rule=1 AND sample_answer='no'").get();
  const why = bouncedBy(now - DAY) > 2 ? 'more than 2 emails bounced in a day' : sentBy(now - 7 * DAY) >= 10 && bouncedBy(now - 7 * DAY) / sentBy(now - 7 * DAY) > 0.05 ? 'over 5% bounced this week'
    : no ? 'you answered No on a sample' : null;
  if (why && !r.paused) { save(store, {...r, paused: {why, at: now}});
    db.prepare("UPDATE sends SET state='cancelled', reason='sending by rule paused', updated_at=? WHERE by_rule=1 AND state IN ('queued','held')").run(now); return {stopped, queued: 0, paused: why}; }
  if (r.paused) return {stopped, queued: 0, paused: r.paused.why};
  const today = (db.prepare('SELECT count(*) n FROM sends WHERE by_rule=1 AND approved_at>=?').get(dayStart(now)) as any).n as number;
  let queued = 0;
  for (const q of qualifying(store, now).slice(0, Math.max(0, r.perDay - today))) {
    try { const s = approveSend(store, q.messageId, now, {byRule: true, earliest: now + 12 * H});
      const n = (db.prepare('SELECT count(*) n FROM sends WHERE by_rule=1').get() as any).n as number;
      if (n % 10 === 1) db.prepare('UPDATE sends SET sample=1 WHERE id=?').run(s.id); // the 1st, 11th, 21st…: shown to you after it goes
      queued++; } catch { /* the same checks as your button refused it: it stays a draft for you */ }
  }
  return {stopped, queued};
}

export function sendRuleRoutes(app: FastifyInstance, store: Store) {
  const db = store.db;
  // Settings: the mode, the daily limit, each kind's template (with the latest example to read), and why it's paused.
  app.get('/api/v1/send-rule', async () => {
    const r = rule(store);
    const examples = Object.fromEntries(Object.keys(INTENTS).map(k => [k, (db.prepare(`SELECT m.subject, m.body FROM messages m WHERE m.direction='out' AND m.channel='email'
      AND json_extract(m.outreach_evidence,'$.intent')=? AND json_extract(m.outreach_evidence,'$.rule')=? ORDER BY m.created_at DESC LIMIT 1`).get(k, RULE_VERSION) as any) || null]));
    for (const k of Object.keys(examples)) examples[k] ||= preview(store, k);
    return {...r, version: RULE_VERSION, kinds: INTENTS, examples};
  });
  app.put('/api/v1/send-rule', {schema: {body: {type: 'object', additionalProperties: false, properties: {mode: {enum: ['off', 'trial', 'on']}, perDay: {type: 'integer', minimum: 1, maximum: 20},
    approve: {enum: Object.keys(INTENTS)}, revoke: {enum: Object.keys(INTENTS)}, resume: {const: true}}}}}, async req => {
    const b = req.body as any, r = rule(store), t = Date.now();
    if (b.mode) r.mode = b.mode; if (b.perDay) r.perDay = b.perDay;
    if (b.approve) r.intents[b.approve as Intent] = {version: RULE_VERSION, at: t}; if (b.revoke) delete r.intents[b.revoke as Intent];
    if (b.resume) { r.paused = null; db.prepare("UPDATE sends SET sample_answer='no-seen' WHERE by_rule=1 AND sample_answer='no'").run(); }
    save(store, r); return rule(store);
  });
  // The Going out list: queued by rule, removable until it goes; and samples waiting for your "Right?".
  app.get('/api/v1/send-rule/going-out', async () => ({
    going: db.prepare(`SELECT s.id, s.due_at, s.subject, c.name, ifnull(c.company_name, c.company_key) company, m.body FROM sends s JOIN contacts c ON c.id=s.contact_id JOIN messages m ON m.id=s.message_id
      WHERE s.by_rule=1 AND s.state IN ('queued','held') ORDER BY s.due_at`).all(),
    samples: db.prepare(`SELECT s.id, s.sent_at, s.subject, c.name, ifnull(c.company_name, c.company_key) company, m.body FROM sends s JOIN contacts c ON c.id=s.contact_id JOIN messages m ON m.id=s.message_id
      WHERE s.by_rule=1 AND s.sample=1 AND s.state='sent' AND s.sample_answer IS NULL ORDER BY s.sent_at`).all()}));
  app.post('/api/v1/send-rule/sample/:id', {schema: {body: {type: 'object', additionalProperties: false, required: ['right'], properties: {right: {type: 'boolean'}}}}}, async req => {
    db.prepare("UPDATE sends SET sample_answer=? WHERE id=? AND by_rule=1").run((req.body as any).right ? 'yes' : 'no', (req.params as any).id);
    return sendRuleTick(store);
  });
}

// No draft of a kind in the current wording yet: write one for a real startup person inside a savepoint and
// roll it back (a follow-up dated two weeks on, as if its wait had passed), so the owner can read the exact words before approving. Nothing is saved; the placeholder address
// used for a person with no email exists only inside the rolled-back step.
export function preview(store: Store, kind: string): {subject: string; body: string; preview: string} | null {
  const db = store.db;
  const who = kind === 'follow_up'
    ? db.prepare(`SELECT DISTINCT m.contact_id id, c.name, ifnull(c.company_name,c.company_key) company FROM messages m JOIN contacts c ON c.id=m.contact_id
        WHERE m.direction='out' AND m.channel='email' AND m.state='sent' ORDER BY m.created_at DESC LIMIT 10`).all()
    : db.prepare(`SELECT c.id, c.name, t.company FROM contacts c JOIN targets t ON t.company_key=c.company_key
        WHERE c.do_not_contact=0 AND t.linked_job_id IS NULL ORDER BY instr(trim(c.name),' ')=0, t.updated_at DESC LIMIT 20`).all();
  db.exec('SAVEPOINT rule_preview');
  try {
    for (const c of who as any[]) {
      try {
        db.prepare("UPDATE contacts SET email=coalesce(email,'preview@example.invalid'), email_status=CASE WHEN email_status='bounced' THEN NULL ELSE email_status END WHERE id=?").run(c.id);
        db.prepare("DELETE FROM messages WHERE contact_id=? AND direction='out' AND state IN ('draft','copied')").run(c.id);
        db.prepare("DELETE FROM sends WHERE contact_id=? AND state IN ('queued','held','sending','unknown')").run(c.id);
        const m = db.prepare('SELECT subject, body, outreach_evidence ev FROM messages WHERE id=?').get(draftMessage(store, c.id, {intent: kind as any, channel: 'email'}, Date.now() + (kind === 'follow_up' ? 14 * 86_400_000 : 0)).id) as any;
        if (JSON.parse(m.ev || '{}').rule !== RULE_VERSION) continue;
        return {subject: m.subject, body: m.body, preview: `Written for ${c.name} at ${c.company} to show the wording; not saved.`};
      } catch { /* this person doesn't fit the kind: try the next */ }
    }
    return null;
  } finally { db.exec('ROLLBACK TO rule_preview; RELEASE rule_preview'); }
}
