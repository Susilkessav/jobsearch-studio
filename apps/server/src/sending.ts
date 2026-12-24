import {announce} from './live.ts';
// R4: sending approved email through Gmail. Off until you connect the send-only permission (npm run gmail:connect --
// --send) and switch Sending on. You approve the exact recipient, subject and body; any edit cancels the approval.
// Right before each send the checks below run again; any failure holds it with the reason. The send log is written
// first, with its own Message-ID: a second press or retry reuses it, and an unanswered send is looked up in Sent
// (read-only access) instead of being sent again. At most one follow-up, as a reply in the same thread.
import {createHash, randomBytes} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {GMAIL_SERVICE, keychain} from './accounts.ts';
import {mailboxBlocked} from './outreach.ts';
import {morningIn, zoneOf} from './recipient-time.ts';
import {family} from './classify.ts';
import {addBusinessDays} from './tracking.ts';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT, resumeName} from './studio.ts';

export const GMAIL_SEND_SERVICE = 'jobsearch-studio-app.gmail-send';
const H = 3600000, DAY = 24 * H;
type Get = (url: string, init?: RequestInit) => Promise<any>;
type Creds = {account: string; secret: string} | null;
export type SendDeps = {get?: Get; readCreds?: () => Creds; sendCreds?: () => Creds; now?: () => number; resume?: (sha: string) => Buffer | null};
// The job's approved resume, newest approval: what the first email about that job attaches.
export const approvedResume = (store: Store, jobId: string | null) => jobId ? (store.db.prepare('SELECT pdf_sha256 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL ORDER BY approved_at DESC, rowid DESC LIMIT 1').get(jobId) as {pdf_sha256: string} | undefined)?.pdf_sha256 || null : null;
// The resume bank (docs/STARTUPS.md §7): one of your approved resumes per role family, chosen by you once, for
// an email with no job (a startup that is hiring but posted no role). The family is the first role its signal names;
// one that names none is software, the usual opening at a startup. ponytail: the title rule on the signal's phrases.
export const BANK = 'resume-bank', BANK_FAMILIES = ['data', 'ai', 'backend', 'analytics'] as const;
// The approved resumes the bank offers: the ones you chose, then the newest 200. Without yours first, a choice older
// than 200 approvals read as "None" while emails still attached it.
export const bankChoices = (store: Store) => (store.db.prepare(`SELECT a.pdf_sha256 sha, a.job_id, max(a.approved_at) at FROM artifacts a WHERE a.approved_at IS NOT NULL
  GROUP BY a.pdf_sha256 ORDER BY a.pdf_sha256 IN (SELECT value FROM json_each(?)) DESC, at DESC LIMIT 200`).all(JSON.stringify(Object.values(resumeBank(store)))) as any[])
  .map(a => { const j = store.job(a.job_id); return j && {sha: a.sha, jobId: a.job_id, title: j.title, company: j.company, family: j.family, approvedAt: a.at}; }).filter(Boolean);
export const resumeBank = (store: Store): Record<string, string> => {
  const b = setting(store, BANK) || {}, ok = store.db.prepare('SELECT 1 FROM artifacts WHERE pdf_sha256=? AND approved_at IS NOT NULL');
  return Object.fromEntries(Object.entries(b).filter(([, sha]) => typeof sha === 'string' && ok.get(sha))) as Record<string, string>;
};
// What an email attaches: the job's approved resume, or for a no-job email to a startup, the bank's for its family.
export function attachmentFor(store: Store, m: {job_id: string | null; contact_id: string | null}) {
  if (m.job_id) return approvedResume(store, m.job_id);
  const lead = m.contact_id && store.db.prepare('SELECT t.signal_text s FROM contacts c JOIN targets t ON t.company_key=c.company_key WHERE c.id=?').get(m.contact_id) as {s: string | null} | undefined;
  if (!lead) return null;
  // The first phrase that names a role ("Hiring a data engineer: …"); family() reads titles, not whole posts.
  const f = String(lead.s || '').split(/[\n.:;,|!?()]+/).map(x => family(x.trim())).find(x => x !== 'other') || 'backend';
  return resumeBank(store)[f] || null;
}
const readResume = (sha: string) => { const f = join(ROOT, 'artifacts', sha, 'resume.pdf'); return existsSync(f) ? readFileSync(f) : null; };
const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
const http: Get = async (url, init) => { const r = await fetch(url, {...init, signal: AbortSignal.timeout(20000)}); const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error?.message || d.error_description || `Gmail ${r.status}`), {status: r.status}); return d; };
const setting = (store: Store, k: string) => { const r = store.db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(k) as any; return r ? JSON.parse(r.value_json) : null; };
const setSetting = (store: Store, k: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(k, JSON.stringify(v));
export const sendingOn = (store: Store) => setting(store, 'send_mode') === 'on';
export const sendCap = (store: Store): number => setting(store, 'send_cap') ?? 10;
function capUsed(store: Store, at: number) {
  const day = new Date(new Date(at).setHours(0, 0, 0, 0)).getTime();
  return (store.db.prepare("SELECT count(*) n FROM sends WHERE (state='sent' AND sent_at>=?) OR (state IN ('sending','unknown') AND checked_at>=?)").get(day, day) as {n: number}).n;
}
function otherConversation(store: Store, contactId: string, companyKey: string | null, at: number) {
  return store.db.prepare(`SELECT c.name FROM contacts c WHERE c.company_key=? AND c.id<>?
    AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.contact_id=c.id AND r.direction='in')
    AND (EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=c.id AND m.direction='out' AND m.state='sent' AND m.sent_at>=?)
      OR EXISTS (SELECT 1 FROM sends s WHERE s.contact_id=c.id AND s.state IN ('sending','unknown'))) LIMIT 1`)
    .get(companyKey, contactId, at - 30 * DAY) as {name: string} | undefined;
}
export const bodySha = (to: string, subject: string, body: string) => createHash('sha256').update(`${to.toLowerCase()}\n${subject}\n${body}`).digest('hex');
// Weekdays 8:00–18:00 local: the next such time at or after t.
// The recipient's morning when their place is known (recipient-time.ts); inHours then keeps it inside your own window.
function theirMorning(store: Store, c: any, jobId: string | null, t: number) {
  const job = jobId ? store.job(jobId) : null;
  const yc = c.company_key ? (store.db.prepare("SELECT json_extract(details_json,'$.locations') l FROM targets WHERE company_key=?").get(c.company_key) as {l: string | null} | undefined)?.l : null;
  const zone = zoneOf(job?.location) || zoneOf(yc);
  return zone ? morningIn(zone, t) : t;
}
export function inHours(t: number) {
  const d = new Date(t);
  for (let i = 0; i < 8; i++) {
    const wd = d.getDay(), h = d.getHours();
    if (wd > 0 && wd < 6 && h >= 8 && h < 18) return d.getTime();
    if (wd > 0 && wd < 6 && h < 8) { d.setHours(8, 0, 0, 0); continue; }
    d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0);
  }
  return d.getTime();
}
const token = async (get: Get, c: Creds) => { if (!c) return null; const {clientId, clientSecret, refreshToken} = JSON.parse(c.secret);
  return (await get('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token'}).toString()})).access_token as string; };
// RFC 2822 message: plain text, our Message-ID, and the reply headers for a follow-up.
export function rawMessage(m: {from: string; to: string; subject: string; body: string; id: string; inReplyTo?: string | null; attach?: {name: string; data: Buffer} | null}) {
  const enc = (s: string) => /[^\x20-\x7e]/.test(s) ? `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=` : s;
  const head = [`From: ${m.from}`, `To: ${m.to}`, `Subject: ${enc(m.subject)}`, `Message-ID: ${m.id}`, ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 8bit'];
  const text = m.body.replace(/\r?\n/g, '\r\n');
  if (!m.attach) return Buffer.from(`${head.join('\r\n')}\r\n\r\n${text}`).toString('base64url');
  // With the resume: the same plain-text body as the first part, the PDF as the second.
  const b = `studio-${createHash('sha256').update(m.id).digest('hex').slice(0, 24)}`, bits = head.pop()!, type = head.pop()!;
  const pdf = m.attach.data.toString('base64').replace(/.{76}/g, '$&\r\n');
  return Buffer.from([...head, `Content-Type: multipart/mixed; boundary="${b}"`, '', `--${b}`, type, bits, '', text, `--${b}`,
    `Content-Type: application/pdf; name="${m.attach.name}"`, `Content-Disposition: attachment; filename="${m.attach.name}"`, 'Content-Transfer-Encoding: base64', '', pdf, `--${b}--`, ''].join('\r\n')).toString('base64url');
}
const OPT_OUT = /\b(unsubscribe|remove me|do not (contact|email)|don'?t (contact|email)|stop (emailing|contacting)|please (stop|don'?t)|not interested)\b/i;

// The checks right before a send. Any reason returned holds it.
async function checks(store: Store, s: any, deps: Required<SendDeps>, readTok: string | null) {
  const db = store.db, why: string[] = [], t = deps.now();
  const m = db.prepare('SELECT * FROM messages WHERE id=?').get(s.message_id) as any, c = db.prepare('SELECT * FROM contacts WHERE id=?').get(s.contact_id) as any;
  if (!sendingOn(store)) why.push('Sending is off');
  if (!m || !c) return ['the message or person is gone'];
  if (bodySha(s.to_addr, s.subject, m.body) !== s.body_sha || (c.email || '').toLowerCase() !== s.to_addr.toLowerCase()) return ['the message or address changed after you approved it: approve it again'];
  if (c.do_not_contact) why.push(`${c.name} is marked Do not contact`);
  if (c.email_status === 'bounced') why.push(`${s.to_addr} bounced`);
  if (mailboxBlocked(store, s.to_addr, c.company_key)) why.push('a shared mailbox, not a person');
  if (capUsed(store, t) >= sendCap(store)) why.push(`today's cap of ${sendCap(store)} emails is reached`);
  if (inHours(t) !== t) why.push('outside weekday sending hours (8:00–18:00)');
  if (m.job_id) { const st = (db.prepare("SELECT json_extract(details_json,'$.status') s FROM job_events WHERE job_id=? AND kind='status' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(m.job_id) as any)?.s;
    if (['rejected', 'withdrawn', 'archived'].includes(st)) why.push(`the job is ${st}`); }
  // A follow-up: only one, only while nobody replied.
  const first = s.reply_to_send ? db.prepare('SELECT * FROM sends WHERE id=?').get(s.reply_to_send) as any : null;
  if (s.reply_to_send && (!first || first.state !== 'sent')) why.push('the first message was not sent');
  const since = first?.sent_at || 0;
  if (first && db.prepare("SELECT 1 FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.direction='in' AND m.created_at>=? AND (c.id=? OR c.company_key=?)").get(since, c.id, c.company_key)) why.push('they (or someone at the company) replied: answer them yourself');
  // Someone else at the company is already in an unanswered conversation with you.
  const other = otherConversation(store, c.id, c.company_key, t);
  if (other) why.push(`you're already writing to ${other.name} at this company`);
  // Gmail itself, right now (read-only): a reply, an opt-out or a bounce since the first message.
  if (first && readTok) {
    const q = async (query: string) => (await deps.get(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5&q=${encodeURIComponent(`${query} after:${Math.floor(since / 1000)}`)}`, {headers: {authorization: `Bearer ${readTok}`}})).messages || [];
    const replies = await q(`from:${s.to_addr}`);
    if (replies.length) {
      why.push('they replied in Gmail: answer them yourself');
      const snip = (await deps.get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${replies[0].id}?format=metadata`, {headers: {authorization: `Bearer ${readTok}`}})).snippet || '';
      if (OPT_OUT.test(snip)) { db.prepare('UPDATE contacts SET do_not_contact=1 WHERE id=?').run(c.id); why.push('they asked not to be contacted: marked Do not contact'); }
    }
    if ((await q(`from:(mailer-daemon OR postmaster) ${s.to_addr}`)).length) { db.prepare("UPDATE contacts SET email_status='bounced' WHERE id=?").run(c.id); why.push(`the first email to ${s.to_addr} bounced`); }
  } else if (first && !readTok) why.push("can't check Gmail for a reply (read-only Gmail isn't connected)");
  return why;
}

const set = (store: Store, id: string, state: string, x: Record<string, unknown> = {}, t = Date.now()) => {
  const cols = Object.keys(x).map(k => `${k}=@${k}`).join(', ');
  store.db.prepare(`UPDATE sends SET state=@state, updated_at=@t${cols ? `, ${cols}` : ''} WHERE id=@id`).run({...x, state, t, id});
  announce('sending');
};

// Every worker tick: resolve unknowns from Sent, then send what's due and passes its checks (one at a time).
export async function sendTick(store: Store, d: SendDeps = {}) {
  const deps: Required<SendDeps> = {get: d.get || http, readCreds: d.readCreds || (() => keychain(GMAIL_SERVICE)), sendCreds: d.sendCreds || (() => keychain(GMAIL_SEND_SERVICE)), resume: d.resume || readResume, now: d.now || (() => Date.now())};
  const db = store.db, t = deps.now();
  // Interrupted mid-send (the process stopped): it may have gone out, so it's checked in Sent like any unknown.
  db.prepare("UPDATE sends SET state='unknown', reason='interrupted while sending; checking Sent', updated_at=? WHERE state='sending' AND checked_at<?").run(t, t - 2 * 60000);
  const due = db.prepare("SELECT * FROM sends WHERE state IN ('queued','held') AND due_at<=? ORDER BY due_at LIMIT 5").all(t) as any[];
  const unknown = db.prepare("SELECT * FROM sends WHERE state='unknown'").all() as any[];
  const recent = db.prepare("SELECT * FROM sends WHERE state='sent' AND sent_at>=? AND coalesce(checked_at,0)<?").all(t - 3 * DAY, t - H) as any[];
  if (!due.length && !unknown.length && !recent.length) return {sent: 0};
  let readTok: string | null = null; try { readTok = await token(deps.get, deps.readCreds()); } catch {}
  // Unknown outcome: is our Message-ID in Sent? Then it was sent. Never sent again on its own.
  for (const s of unknown) {
    if (!readTok) continue;
    const result = await deps.get(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(`in:sent rfc822msgid:${s.rfc822_id}`)}`, {headers: {authorization: `Bearer ${readTok}`}}).catch(() => null);
    const hit = result?.messages?.[0];
    db.transaction(() => {
      if (!db.prepare("SELECT 1 FROM sends WHERE id=? AND state='unknown'").get(s.id)) return;
      if (hit?.id) { set(store, s.id, 'sent', {gmail_id: hit.id, thread_id: hit.threadId || null, sent_at: s.checked_at || t, reason: 'confirmed from Sent after Gmail did not answer'}, t); markSent(store, s, s.checked_at || t); }
      else set(store, s.id, 'unknown', {reason: result ? 'Waiting for confirmation in Gmail Sent.' : 'Gmail Sent could not be checked. Delivery is still unknown.'}, t);
    })();
  }
  // A bounce in the three days after sending: the address is marked bounced and that message's follow-up stops.
  for (const s of recent) {
    if (!readTok) break;
    const b = (await deps.get(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=3&q=${encodeURIComponent(`from:(mailer-daemon OR postmaster) ${s.to_addr} after:${Math.floor(s.sent_at / 1000)}`)}`, {headers: {authorization: `Bearer ${readTok}`}}).catch(() => ({}))).messages || [];
    db.prepare('UPDATE sends SET checked_at=? WHERE id=?').run(t, s.id);
    if (b.length) db.transaction(() => {
      db.prepare("UPDATE contacts SET email_status='bounced' WHERE id=?").run(s.contact_id);
      db.prepare("UPDATE messages SET state='bounced' WHERE id=?").run(s.message_id);
      db.prepare("UPDATE followups SET state='cancelled', closed_reason='bounced', closed_at=? WHERE message_id=? AND state='pending'").run(t, s.message_id);
      db.prepare("UPDATE sends SET state='cancelled', reason='the first email bounced', updated_at=? WHERE reply_to_send=? AND state IN ('queued','held')").run(t, s.id);
    })();
  }
  let sent = 0;
  for (const s of due) {
    const why = await checks(store, s, deps, readTok).catch(() => ['Gmail could not be checked for a reply.']);
    if (!db.prepare("SELECT 1 FROM sends WHERE id=? AND state IN ('queued','held')").get(s.id)) continue;
    if (why.length) {
      const permanent = why.some(w => /changed after you approved|Do not contact|bounced|replied|asked not to|shared mailbox|is rejected|is withdrawn|is archived|gone|first message was not sent/.test(w));
      set(store, s.id, permanent ? 'cancelled' : 'held', {reason: why.join('; '), due_at: permanent ? s.due_at : inHours(t + 15 * 60000)}, t);
      continue;
    }
    const sc = deps.sendCreds(); if (!sc) { set(store, s.id, 'held', {reason: 'the send-only Gmail permission is not connected: npm run gmail:connect -- --send', due_at: t + H}, t); continue; }
    // Written as "sending" first: if the process dies mid-send, the next tick treats it as unknown, never as unsent.
    try {
      const tok = await token(deps.get, sc).catch(() => null);
      if (!tok) {
        db.prepare("UPDATE sends SET state='held', reason='Gmail authorization failed. Check the sending connection.', due_at=?, updated_at=? WHERE id=? AND state IN ('queued','held')").run(t + H, t, s.id);
        continue;
      }
      const first = s.reply_to_send ? db.prepare('SELECT rfc822_id, thread_id FROM sends WHERE id=?').get(s.reply_to_send) as any : null;
      const body = db.transaction(() => {
        const current = db.prepare("SELECT m.body,m.job_id,m.contact_id,c.email,c.do_not_contact,c.email_status,c.company_key FROM sends s JOIN messages m ON m.id=s.message_id JOIN contacts c ON c.id=s.contact_id WHERE s.id=? AND s.state IN ('queued','held')").get(s.id) as any;
        if (!current || !sendingOn(store)) return null;
        const closed = current.job_id && (db.prepare("SELECT json_extract(details_json,'$.status') st FROM job_events WHERE job_id=? AND kind='status' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(current.job_id) as {st: string} | undefined)?.st;
        if (current.do_not_contact || current.email_status === 'bounced' || current.email?.toLowerCase() !== s.to_addr.toLowerCase() || bodySha(s.to_addr, s.subject, current.body) !== s.body_sha ||
          ['rejected','withdrawn','archived','offer'].includes(closed) || db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='in'").get(s.contact_id) ||
          (s.attach_sha && attachmentFor(store, current) !== s.attach_sha)) {
          set(store, s.id, 'cancelled', {reason: 'The conversation, job, address or draft changed after approval.'}, t);
          return null;
        }
        if (capUsed(store, t) >= sendCap(store) || otherConversation(store, s.contact_id, current.company_key, t)) return null;
        set(store, s.id, 'sending', {checked_at: t}, t);
        return current.body as string;
      }).immediate();
      if (body === null) continue;
      const pdf = s.attach_sha ? deps.resume(s.attach_sha) : null;
      if (s.attach_sha && (!pdf || createHash('sha256').update(pdf).digest('hex') !== s.attach_sha)) { set(store, s.id, 'failed', {reason: 'The resume approved with this email is missing on disk: approve it again.'}, t); continue; }
      const r = await deps.get('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {method: 'POST', headers: {authorization: `Bearer ${tok}`, 'content-type': 'application/json'},
        body: JSON.stringify({raw: rawMessage({from: sc.account, to: s.to_addr, subject: s.subject, body, id: s.rfc822_id, inReplyTo: first?.rfc822_id, attach: pdf ? {name: `${resumeName(store)}_Resume.pdf`, data: pdf} : null}), ...(first?.thread_id ? {threadId: first.thread_id} : {})})});
      if (!r?.id) throw new Error('Gmail returned no message ID.');
      db.transaction(() => { set(store, s.id, 'sent', {gmail_id: r.id, thread_id: r.threadId || null, sent_at: t, reason: null}, t); markSent(store, s, t); })();
      sent++;
    } catch (e: any) {
      if (!db.prepare("SELECT 1 FROM sends WHERE id=? AND state='sending'").get(s.id)) continue;
      // A refusal (4xx) means not sent; anything else (timeout, network, 5xx) may have gone out: check Sent next.
      if (e.status >= 400 && e.status < 500) set(store, s.id, 'failed', {reason: `Gmail refused it: ${e.message}`}, t);
      else set(store, s.id, 'unknown', {reason: `Gmail didn't answer (${e.message}); checking Sent before anything else`}, t);
    }
  }
  return {sent};
}
// The message is sent: same bookkeeping as marking it sent by hand (event, follow-up reminder).
function markSent(store: Store, s: any, t: number) {
  const db = store.db, m = db.prepare('SELECT * FROM messages WHERE id=?').get(s.message_id) as any; if (!m || m.state === 'sent') return;
  db.prepare("UPDATE messages SET state='sent', sent_at=? WHERE id=?").run(t, m.id);
  if (m.job_id) store.event(m.job_id, 'message_sent', {messageId: m.id, channel: 'email', via: 'gmail', sendId: s.id});
  if (s.reply_to_send) db.prepare("UPDATE followups SET state='done',closed_reason='followed_up',closed_at=? WHERE message_id=(SELECT message_id FROM sends WHERE id=?) AND state='pending'").run(t, s.reply_to_send);
  else if (!db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='in'").get(s.contact_id))
    db.prepare("INSERT INTO followups (id,job_id,contact_id,message_id,kind,note,due_at,created_at) VALUES (?,?,?,?,'message',?,?,?)").run(randomBytes(9).toString('hex'), m.job_id, s.contact_id, m.id, 'Check for a reply to your email, then follow up once', addBusinessDays(t, 5), t);
}

// Approving one email to send: your button, and sending by rule (send-rule.ts) with the same checks. byRule marks it,
// and `earliest` keeps it at least that late (time for you to remove it from the Going out list).
export function approveSend(store: Store, messageId: string, at: number, o: {byRule?: boolean; earliest?: number; laterAt?: number; preview?: boolean; expected?: string} = {}) {
  const db = store.db;
  const m = db.prepare('SELECT * FROM messages WHERE id=?').get(messageId) as any || fail('Message not found.', 404);
  if (m.channel !== 'email') fail('Only an email draft can be sent from Gmail.', 409);
  const live = db.prepare("SELECT * FROM sends WHERE message_id=? AND state IN ('queued','held','sending','unknown')").get(m.id) as any; if (live) return {...live, alreadyApproved:true};
  if (m.direction !== 'out' || !['draft', 'copied'].includes(m.state)) fail('Only an unsent draft can be approved.', 409);
  const c = m.contact_id ? db.prepare('SELECT * FROM contacts WHERE id=?').get(m.contact_id) as any : null;
  if (!c?.email) fail('This person has no email address: send it on LinkedIn yourself.', 409);
  if (mailboxBlocked(store, c.email, c.company_key)) fail(`${c.email} is a shared mailbox, not a person.`, 409);
  if (c.do_not_contact) fail(`${c.name} is marked Do not contact.`, 409);
  const prior = db.prepare("SELECT * FROM sends WHERE contact_id=? AND state='sent' ORDER BY sent_at").all(c.id) as any[];
  const evidence = m.outreach_evidence && JSON.parse(m.outreach_evidence);
  if (evidence?.priorMessageId && !prior.some(s => s.message_id === evidence.priorMessageId && s.thread_id)) fail('Send this follow-up manually in the original thread.', 409);
  if (db.prepare("SELECT 1 FROM sends WHERE contact_id=? AND state IN ('queued','held','sending','unknown')").get(c.id)) fail('Resolve the previous email before approving another.', 409);
  if (prior.length >= 2) fail(`You've sent ${c.name} two emails: leave it there.`, 409);
  const subject = (prior.length ? `Re: ${prior[0].subject.replace(/^re:\s*/i, '')}` : (m.subject || '').trim()) || fail('Add a subject first.', 422);
  const id = randomBytes(9).toString('hex'), t = at, followDue = prior.length ? Math.max(addBusinessDays(prior[0].sent_at, 5), t) : t;
  // The first email about a job attaches its approved resume, named here so your approval covers that exact file.
  const attach = prior.length ? null : attachmentFor(store, m);
  const earliest = inHours(theirMorning(store, c, m.job_id, Math.max(followDue, o.earliest ?? 0)));
  const snapshot = bodySha(c.email, subject, JSON.stringify([m.body, attach]));
  if (o.preview) return {to:c.email, subject, body:m.body, file:attach ? `${resumeName(store)}_Resume.pdf` : null, earliest, snapshot};
  if (o.expected !== undefined && o.expected !== snapshot) fail('The draft, address or attachment changed. Review it again.', 409);
  const due = o.laterAt ?? earliest;
  if (!Number.isSafeInteger(due) || due < (o.laterAt === undefined ? followDue : earliest) || inHours(due) !== due)
    fail('Choose a time after the suggested time, on a weekday between 8 AM and 6 PM in Studio’s sending time zone.', 422);
  db.prepare(`INSERT INTO sends (id,message_id,contact_id,to_addr,subject,body_sha,rfc822_id,reply_to_send,state,approved_at,due_at,updated_at,attach_sha) VALUES (?,?,?,?,?,?,?,?, 'queued', ?,?,?,?)`)
    .run(id, m.id, c.id, c.email, subject, bodySha(c.email, subject, m.body), `<studio-${id}@jobsearch-studio.local>`, prior[0]?.id || null, t, due, t, attach);
  if (o.byRule) db.prepare('UPDATE sends SET by_rule=1 WHERE id=?').run(id);
  announce('sending');
  return db.prepare('SELECT * FROM sends WHERE id=?').get(id) as any;
}
export function sendingRoutes(app: FastifyInstance, store: Store, d: SendDeps = {}) {
  const db = store.db, now = d.now || (() => Date.now());
  app.get('/api/v1/sending', async () => ({mode: sendingOn(store) ? 'on' : 'off', cap: sendCap(store), connected: !!(d.sendCreds || (() => keychain(GMAIL_SEND_SERVICE)))(),
    sends: db.prepare('SELECT s.*, c.name FROM sends s JOIN contacts c ON c.id=s.contact_id ORDER BY s.updated_at DESC LIMIT 50').all()}));
  app.put('/api/v1/sending', {schema: {body: {type: 'object', additionalProperties: false, properties: {mode: {enum: ['on', 'off']}, cap: {type: 'integer', minimum: 0, maximum: 30}}}}}, async req => {
    const b = req.body as any; if (b.mode) setSetting(store, 'send_mode', b.mode); if (b.cap !== undefined) setSetting(store, 'send_cap', b.cap);
    return {mode: sendingOn(store) ? 'on' : 'off', cap: sendCap(store)};
  });
  // Approve one email exactly as it is now. Pressing twice returns the same approval.
  app.get('/api/v1/messages/:id/approve-send', async req => ({
    ...approveSend(store, (req.params as any).id, now(), {preview:true}),
    mode:sendingOn(store) ? 'on' : 'off', cap:sendCap(store),
    connected:!!(d.sendCreds || (()=>keychain(GMAIL_SEND_SERVICE)))(),
    zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));
  app.post('/api/v1/messages/:id/approve-send', {schema:{body:{type:'object', additionalProperties:false, properties:{
    laterAt:{type:'integer', minimum:0}, expected:{type:'string',maxLength:128},
  }}}}, async req => approveSend(store, (req.params as any).id, now(), req.body as any));
  app.get('/api/v1/sends/outbox', async () => ({
    mode:sendingOn(store) ? 'on' : 'off', cap:sendCap(store),
    connected:!!(d.sendCreds || (()=>keychain(GMAIL_SEND_SERVICE)))(),
    sends:db.prepare(`SELECT s.id,s.state,s.subject,s.to_addr,s.reason,s.due_at,s.by_rule,s.attach_sha,c.name,c.company_name
      FROM sends s JOIN contacts c ON c.id=s.contact_id
      WHERE s.state IN ('queued','held','sending','unknown') ORDER BY s.due_at,s.id`).all(),
    // A sent email left the list at once, so a full schedule that went out looked like nothing sent.
    sent:db.prepare(`SELECT s.id,s.subject,s.to_addr,s.sent_at,s.by_rule,c.name,c.company_name FROM sends s JOIN contacts c ON c.id=s.contact_id
      WHERE s.state='sent' AND s.sent_at>=? ORDER BY s.sent_at DESC`).all(Date.now()-7*86400000),
  }));
  app.post('/api/v1/sends/:id/cancel', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async req => {
    const n = db.prepare("UPDATE sends SET state='cancelled', reason='you cancelled it', updated_at=? WHERE id=? AND state IN ('queued','held')").run(now(), (req.params as any).id).changes;
    if (!n) fail('Only a queued or held email can be cancelled.', 409);
    announce('sending');
    return {ok: true};
  });
  app.post('/api/v1/sends/:id/not-sent', {schema: {body: {type: 'object', additionalProperties: false, required: ['verified'], properties: {verified: {const: true}}}}}, async req => {
    const n = db.prepare("UPDATE sends SET state='failed', reason='you verified this email was not sent', updated_at=? WHERE id=? AND state='unknown'").run(now(), (req.params as any).id).changes;
    if (!n) fail('This email does not have an unknown outcome.', 409);
    return {ok: true};
  });
}
// An edited draft is a different email: its approval goes (outreach.ts calls this when you save an edit).
export const cancelOnEdit = (store: Store, messageId: string) => store.db.prepare("UPDATE sends SET state='cancelled', reason='edited after approval: approve it again', updated_at=? WHERE message_id=? AND state IN ('queued','held')").run(Date.now(), messageId);
