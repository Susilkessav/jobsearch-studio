import {queueReceiptExport,flushReceiptExports} from './receipt-exports.ts';
// Email receipts, the reader (design: FINAL_PLAN.md "Was it submitted?"). Every 15 minutes while an application is
// open (a Fill in the last 7 days), Gmail is listed read-only for mail from job-board systems and those employers,
// after the earliest open Fill. Each message is decided once (receipts.ts) and stored by its Gmail id. Only mail that
// names one of your open applications has its text read. Shadow mode (the default) records nothing: it shows what it
// would have recorded until you turn it on. Unknowns become questions in Today; nothing is ever sent or changed.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {keychain, GMAIL_SERVICE, registrable} from './accounts.ts';
import {decide, names, namesTitle, kindOf, stripQuoted, mailbox, massMail, namedAsCompany, worthTelling, SKEW_MS, type Attempt, type MailFacts} from './receipts.ts';
import {recordSubmission} from './tracking.ts';

// A Fill stays open for 30 days (was 7): a confirmation can come late, or you submit a filled tab days later.
const DAY = 86400000, OPEN_DAYS = 30, TRACK_DAYS = 120;
// Where application mail comes from (from the inbox survey); an open attempt's own employer domain is added to these.
export const ATS_SENDERS = ['greenhouse-mail.io', 'greenhouse.io', 'myworkday.com', 'workday.com', 'myworkdaysite.com', 'icims.com', 'lever.co', 'ashbyhq.com',
  'smartrecruiters.com', 'workablemail.com', 'bamboohr.com', 'successfactors.com', 'oraclecloud.com', 'oracle.com', 'jobvite.com', 'kula.ai', 'paradox.ai',
  'paylocity.com', 'dayforce.com', 'adp.com', 'ukg.net', 'brassring.com', 'teamtailor-mail.com'];
const ATS_HOST = /(greenhouse\.io|myworkdayjobs\.com|myworkday(site)?\.com|icims\.com|lever\.co|ashbyhq\.com|smartrecruiters\.com|workable\.com|bamboohr\.com|successfactors\.(com|eu)|oraclecloud\.com|jobvite\.com|kula\.ai|paradox\.ai)$/;

type Get = (url: string, init?: RequestInit) => Promise<any>;
const http: Get = async (url, init) => { const r = await fetch(url, {...init, signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)}); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error_description || d.error?.message || `Gmail ${r.status}`); return d; };
// Switches in app_settings (key, value_json), the table migration 002 made for settings.
const setting = (store: Store, key: string) => { const r = store.db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(key) as {value_json: string} | undefined; return r ? JSON.parse(r.value_json) as string : null; };
const setSetting = (store: Store, key: string, value: string) => store.db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key, JSON.stringify(value));
export const mailMode = (store: Store) => (setting(store, 'mail_receipts_mode') as 'shadow' | 'on' | null) || 'shadow';

// Open attempts: a Fill in the last 7 days, not rejected / withdrawn. Submitted ones stay listed (flagged), so a later
// confirmation email is kept as corroboration instead of being ignored.
// Also every application submitted in the last 120 days (not closed), so a rejection, interview or reply weeks later
// is still matched to it.
export function openAttempts(store: Store, now = Date.now()) {
  const rows = store.db.prepare(`SELECT job_id, min(started) started FROM (
      SELECT job_id, min(created_at) started FROM job_events WHERE kind='autofill' AND created_at>=? GROUP BY job_id
      UNION ALL SELECT s.job_id, coalesce((SELECT min(created_at) FROM job_events f WHERE f.job_id=s.job_id AND f.kind='autofill'), s.created_at) FROM job_events s WHERE s.kind='submitted' AND s.created_at>=?)
    GROUP BY job_id`).all(now - OPEN_DAYS * DAY, now - TRACK_DAYS * DAY) as {job_id: string; started: number}[];
  const out: (Attempt & {submitted: boolean})[] = [];
  for (const r of rows) {
    const j = store.job(r.job_id); if (!j) continue;
    const status = (store.db.prepare("SELECT json_extract(details_json,'$.status') s FROM job_events WHERE job_id=? AND kind='status' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(r.job_id) as any)?.s;
    if (['rejected', 'withdrawn', 'archived'].includes(status)) continue;
    out.push({jobId: j.id, company: j.company, title: j.title, url: j.url, startedAt: r.started, submitted: !!store.db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(r.job_id)});
  }
  return out;
}

// Two From headers are joined, so they read as two senders and mailbox() refuses them, rather than trusting the first.
export const header = (m: any, n: string): string => { const all = (m.payload?.headers || []).filter((x: any) => x.name.toLowerCase() === n).map((x: any) => x.value);
  return (n === 'from' ? all.join(', ') : all[0]) || ''; };
const part = (p: any, type: string): string => p?.mimeType === type && p.body?.data ? Buffer.from(p.body.data, 'base64url').toString('utf8') : (p?.parts || []).map((x: any) => part(x, type)).join('\n');
// The readable text of a message: the plain part when it has words (Greenhouse sends an empty one), else the HTML.
export const textOf = (payload: any) => {
  const plain = part(payload, 'text/plain').trim();
  const html = part(payload, 'text/html').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'");
  return (plain || html).replace(/[ \t ]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
};

// A confirmation naming a role: one employer's two were ignored for want of a Fill, and the jobs kept asking to be
// applied to; some employers confirm one role two or three times. The first confirmation records the
// role's jobs submitted (every listing of it, so none is applied to again); one that comes more than 30 minutes after
// the role was recorded submitted is a second application, flagged on Today.
export function byRole(store: Store, facts: MailFacts, candidates: Attempt[], mode: string) {
  const db = store.db;
  if (!facts.excerpt || kindOf(facts) !== 'confirmation') return null;
  const titled = candidates.filter((a, i, all) => all.findIndex(x => x.jobId === a.jobId) === i && names(facts, a) && namesTitle(facts, a));
  const sent = titled.map(a => ({a, at: (db.prepare("SELECT min(created_at) at FROM job_events WHERE job_id=? AND kind='submitted'").get(a.jobId) as any)?.at as number | null}))
    .filter(x => x.at).sort((x, y) => x.at! - y.at!)[0];
  if (sent) {
    if (facts.date <= sent.at! + 30 * 60000) return null;
    if (!db.prepare("SELECT 1 FROM job_events WHERE kind='applied_twice' AND json_extract(details_json,'$.mailId')=?").get(facts.id)) store.event(sent.a.jobId, 'applied_twice', {mailId: facts.id, at: facts.date});
    return {state: 'duplicate', jobId: sent.a.jobId, jobIds: [sent.a.jobId],
      reason: `a second confirmation for ${sent.a.title}, ${Math.round((facts.date - sent.at!) / 360000) / 10} hours after it was recorded submitted: it may have gone out twice`};
  }
  if (!titled.length || mode !== 'on') return null;
  let ok = 0; for (const a of titled) try { recordSubmission(store, a.jobId, {evidence: 'email', url: null, text: `${facts.subject}\n${facts.excerpt}`.slice(0, 2000), mailId: facts.id, mailAt: facts.date}); ok++; } catch {}
  return ok ? {state: 'recorded', jobId: titled[0].jobId, jobIds: titled.map(a => a.jobId), reason: `a confirmation naming ${titled[0].title} at ${titled[0].company}`} : null;
}
// The same, once, over confirmations already read (oldest first): what byRole would have done had it existed.
export function recheckByRole(store: Store) {
  const jobs = store.jobs().map(j => ({jobId: j.id, company: j.company, title: j.title, url: j.url, startedAt: 0}));
  const rows = store.db.prepare("SELECT * FROM mail_receipts WHERE kind='confirmation' AND excerpt IS NOT NULL AND state NOT IN ('recorded','duplicate','duplicate_once','duplicate_twice','undone') ORDER BY received_at").all() as any[];
  let changed = 0;
  for (const m of rows) {
    const r = byRole(store, {id: m.message_id, from: m.from_addr, subject: m.subject, excerpt: m.excerpt, date: m.received_at}, jobs, mailMode(store)); if (!r) continue;
    store.db.prepare('UPDATE mail_receipts SET state=?, reason=?, job_id=?, job_ids_json=?, decided_at=? WHERE message_id=?').run(r.state, r.reason, r.jobId, JSON.stringify(r.jobIds), Date.now(), m.message_id); changed++;
  }
  return {changed};
}

// Once: suggestions still waiting that today's rules would not make (your own sent mail, surveys, thank-yous) are
// withdrawn, and an interview email of the last 60 days that fitted no application is shown. Your own answers stay.
export function recheckSuggestions(store: Store, account: string, now = Date.now()) {
  const db = store.db, own = (from: string) => { const b = mailbox(from); return !!b && `${b.local}@${b.host}` === account.toLowerCase(); };
  const facts = (r: any): MailFacts => ({id: r.message_id, from: r.from_addr, subject: r.subject, excerpt: r.excerpt || undefined, date: r.received_at});
  const out = {withdrawn: 0, shown: 0};
  for (const r of db.prepare("SELECT * FROM mail_receipts WHERE state='suggest' AND suggest IN ('reply','interview','assessment')").all() as any[]) {
    const m = facts(r), kind = kindOf(m), jobs = (JSON.parse(r.job_ids_json || '[]') as string[]).map(i => store.job(i)?.company).filter(Boolean) as string[];
    const holds = !own(r.from_addr) && (r.suggest !== 'reply' ? kind === r.suggest : (kind === 'update' || kind === 'other') && !massMail(m) && (!jobs.length || jobs.some(c => namedAsCompany(m, c))));
    if (holds) continue;
    db.prepare("UPDATE mail_receipts SET state='ignored', reason=? WHERE message_id=?").run(own(r.from_addr) ? 'you sent it' : `not ${r.suggest === 'reply' ? 'a reply' : `an ${r.suggest}`} after all`, r.message_id); out.withdrawn++;
  }
  for (const r of db.prepare("SELECT * FROM mail_receipts WHERE state='ignored' AND kind IS NULL AND received_at>?").all(now - 60 * DAY) as any[]) {
    const k = own(r.from_addr) ? null : worthTelling(facts(r)); if (!k) continue;
    db.prepare("UPDATE mail_receipts SET state='notice', kind=?, reason=? WHERE message_id=?").run(k, NO_JOB, r.message_id); out.shown++;
  }
  return out;
}
const NO_JOB = 'it fits none of your applications in Studio';

// One scan at a time: two at once (the 15-minute timer and Check now) ran out Gmail's per-minute read quota.
let scanning: Promise<any> | null = null;
export function scanMail(store: Store, opts: {get?: Get; creds?: {account: string; secret: string} | null; now?: number} = {}) {
  if (!opts.get && scanning) return scanning;
  const run = scanOnce(store, opts); if (!opts.get) scanning = run.finally(() => { scanning = null; });
  return run;
}
async function scanOnce(store: Store, opts: {get?: Get; creds?: {account: string; secret: string} | null; now?: number}) {
  const db = store.db, now = opts.now ?? Date.now(), get = opts.get || http;
  const attempts = openAttempts(store, now);
  let all: Attempt[] | null = null;
  const everyJob = () => all ??= store.jobs().map(j => ({jobId: j.id, company: j.company, title: j.title, url: j.url, startedAt: 0}));
  setSetting(store, 'mail_last_scan', String(now));
  // Once: emails kept by subject only, never read (171, "Thank you for applying to …"), go back through the
  // whole reading below, from the oldest of them, so the tracker records what they confirm.
  const reread = !setting(store, 'mail_reread_unread_v2');
  const unread = reread ? db.prepare("SELECT message_id, received_at FROM mail_receipts WHERE excerpt IS NULL AND subject LIKE '%appl%' AND subject NOT LIKE 'Security code%'").all() as {message_id: string; received_at: number}[] : [];
  const c = opts.creds === undefined ? keychain(GMAIL_SERVICE) : opts.creds;
  if (!c) { setSetting(store, 'mail_error', 'Gmail is not connected. Run: npm run gmail:connect'); return {scanned: 0, decided: 0, error: 'not connected'}; }
  if (!setting(store, 'mail_recheck_kinds')) { recheckSuggestions(store, c.account, now); setSetting(store, 'mail_recheck_kinds', String(now)); }
  try {
    const {clientId, clientSecret, refreshToken} = JSON.parse(c.secret);
    const tok = await get('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token'}).toString()});
    const auth = {headers: {authorization: `Bearer ${tok.access_token}`}};
    const senders = [...new Set([...ATS_SENDERS, ...attempts.flatMap(a => { try { const h = new URL(a.url || '').hostname; return ATS_HOST.test(h) ? [] : [registrable(h)]; } catch { return []; } })])];
    // From the oldest open application, else since the last finished scan (at least two days back): LinkedIn's
    // "application sent" and employers' receipts for any job Studio has are read even with no Fill open.
    const since = Math.min(...attempts.map(a => a.startedAt), Number(setting(store, 'mail_last_scan_done')) || now, now - 2 * DAY, ...unread.map(u => u.received_at)) - SKEW_MS;
    // Replies come from the employer's own address, which the job's link doesn't give: the employer's name is searched
    // too. Only sender and subject are read unless the email names one of these applications.
    const companies = [...new Set(attempts.map(a => a.company.replace(/["{}()]/g, ' ').trim()).filter(c => c.length >= 3))];
    // LinkedIn's "Your application was sent to …" (Easy Apply) is searched by its words, not its sender: LinkedIn sends
    // job alerts from the same address.
    const q = `after:${Math.floor(since / 1000)} {${[...senders.map(d => `from:${d}`), '"your application was sent to"', ...companies.map(c => `"${c}"`)].join(' ')}}`;
    const ids: string[] = []; let page = '';
    do { const r = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=100&q=${encodeURIComponent(q)}${page ? `&pageToken=${page}` : ''}`, auth); ids.push(...(r.messages || []).map((m: any) => m.id)); page = r.nextPageToken || ''; } while (page && ids.length < (reread ? 1500 : 300));
    // Done only when a scan gets through them all (Gmail allows so many reads a minute: the first try ran out).
    // An email kept unread is replaced only once it has been read again (just before its new row is written): one the
    // search no longer returns, or a scan stopped by Gmail's quota, keeps its old row instead of being lost.
    const again = new Set(unread.map(u => u.message_id));
    const seen = new Set((db.prepare(`SELECT message_id FROM mail_receipts WHERE message_id IN (${ids.map(() => '?').join(',') || "''"})`).all(...ids) as any[]).map(r => r.message_id).filter(m => !again.has(m)));
    const mode = mailMode(store); let decided = 0;
    for (const id of ids.filter(i => !seen.has(i))) {
      if (reread) await new Promise(r => setTimeout(r, opts.get ? 0 : 150)); // under Gmail's per-minute read quota
      const meta = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence`, auth);
      const facts: MailFacts = {id, from: header(meta, 'from'), subject: header(meta, 'subject'), date: Number(meta.internalDate),
        bulk: !!header(meta, 'list-unsubscribe') || /bulk|list/i.test(header(meta, 'precedence'))}, thread = meta.threadId || null;
      // A reply in a conversation already tied to one job belongs to that job, whatever it names.
      const threadJob = thread && (db.prepare('SELECT job_id FROM mail_receipts WHERE thread_id=? AND job_id IS NOT NULL ORDER BY received_at DESC LIMIT 1').get(thread) as any)?.job_id;
      const inThread = threadJob ? attempts.filter(a => a.jobId === threadJob) : [];
      const mine = inThread.length ? inThread : attempts.filter(a => names(facts, a));
      // Every job at the employers it names, Fill or not: a confirmation for a role you applied to on the site yourself.
      const named = mine.length ? [] : everyJob().filter(a => names(facts, a));
      // Only mail that names one of your applications or jobs is read; everything else keeps its subject and sender only.
      if (mine.length || named.length) { const full = await get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, auth); facts.excerpt = stripQuoted(textOf(full.payload)); }
      const v = decide(facts, mine, inThread.length > 0);
      const job = 'jobId' in v ? v.jobId : null, att = mine.find(a => a.jobId === job);
      // About jobs already recorded as submitted: a confirmation is kept as corroboration; anything else asks nothing.
      const allDone = mine.length > 0 && mine.every(a => a.submitted);
      // A suggested stage change (rejection, interview, assessment, offer, reply) always waits for your Yes, in either mode.
      // Unsure which job, for a stage-change email: still a suggestion, and you pick the job when you answer.
      const sugg = v.verdict === 'status' ? v.suggest : v.verdict === 'unknown' ? v.suggest || null : null;
      let state = sugg ? 'suggest' : v.verdict === 'ignored' || (allDone && v.verdict !== 'completed') ? 'ignored' : v.verdict === 'unknown' ? 'ask' : v.verdict === 'not_completed' ? 'notice' : v.verdict !== 'completed' ? 'ask' : att?.submitted ? 'corroborates' : mode === 'on' ? 'recorded' : 'shadow';
      let reason = v.reason;
      // Your own sent mail is never news. It keeps its job, so an answer in that conversation lands on the same one.
      const sent = !!meta.labelIds?.includes('SENT'), tell = !sent && !mine.length && v.verdict === 'ignored' ? worthTelling(facts) : null;
      if (sent) { state = 'ignored'; reason = 'you sent it'; }
      if (tell) { state = 'notice'; reason = NO_JOB; }
      if (state === 'recorded') {
        try { recordSubmission(store, job!, {evidence: 'email', url: null, text: `${facts.subject}\n${facts.excerpt || ''}`.slice(0, 2000), mailId: id, mailAt: facts.date}); }
        catch (e) { state = /Already recorded/.test((e as Error).message) ? 'corroborates' : 'ask'; if (state === 'ask') reason = (e as Error).message; }
      }
      if (state !== 'recorded' && !sent && !tell) { const r = byRole(store, facts, [...mine, ...named], mode);
        if (r) { state = r.state; reason = r.reason; Object.assign(v, {verdict: 'completed', jobId: r.jobId, jobIds: r.jobIds}); } }
      // One job this email could be about: it is kept with that job, so it shows there and a Yes needs no pick.
      const ids = 'jobIds' in v ? v.jobIds : [], jobId = 'jobId' in v ? v.jobId : job || (ids?.length === 1 ? ids[0] : null);
      if (again.has(id)) db.prepare('DELETE FROM mail_receipts WHERE message_id=?').run(id);
      db.prepare('INSERT OR IGNORE INTO mail_receipts (message_id,received_at,from_addr,subject,excerpt,kind,verdict,job_id,job_ids_json,reason,state,created_at,thread_id,suggest) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, facts.date, facts.from, facts.subject, v.verdict === 'ignored' && !mine.length ? null : (facts.excerpt || '').slice(0, 2000), tell || (mine.length || named.length ? (sugg || kindOf(facts)) : null), v.verdict, jobId, JSON.stringify('jobIds' in v ? v.jobIds : jobId ? [jobId] : []), reason, state, now, thread, sent ? null : sugg);
      decided++;
    }
    setSetting(store, 'mail_error', ''); setSetting(store, 'mail_last_scan_done', String(now));
    if (reread) setSetting(store, 'mail_reread_unread_v2', String(now));
    return {scanned: ids.length, decided};
  } catch (e) {
    const msg = /invalid_grant|expired|revoked/i.test((e as Error).message) ? 'Gmail is disconnected (Google expired or revoked access). Run: npm run gmail:connect' : (e as Error).message;
    setSetting(store, 'mail_error', msg); return {scanned: 0, decided: 0, error: msg};
  }
}

// Undo a submission recorded by mistake: the receipt, its follow-up and the event go; the history keeps a line.
export function undoSubmission(store: Store, jobId: string) {
  const db = store.db;
  const ev = db.prepare("SELECT details_json FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId) as any;
  if (!ev) return {ok: false, error: 'Not recorded as submitted.'};
  db.transaction(() => {
    const dispatchId = JSON.parse(ev.details_json).dispatchId;
    if (dispatchId) db.prepare("UPDATE auto_dispatches SET state='unknown',reason='The local receipt was undone. Check the employer before applying again.' WHERE id=?").run(dispatchId);
    db.prepare("DELETE FROM job_events WHERE job_id=? AND kind='submitted'").run(jobId);
    db.prepare('DELETE FROM receipts WHERE job_id=?').run(jobId);
    const folders=store.db.prepare("SELECT DISTINCT json_extract(details_json,'$.folder') folder FROM job_events WHERE job_id=? AND kind='resume_linked'").all(jobId) as {folder:string|null}[];
    for(const {folder} of folders)if(folder)queueReceiptExport(store,jobId,folder+'/receipt.json',null);
    store.db.prepare('UPDATE receipt_exports SET content=NULL,pending=1 WHERE job_id=?').run(jobId);
    db.prepare("UPDATE followups SET state='cancelled', closed_reason='submission_undone', closed_at=? WHERE job_id=? AND kind='application' AND state='pending'").run(Date.now(), jobId);
    db.prepare("UPDATE mail_receipts SET state='undone', decided_at=? WHERE job_id=? AND state IN ('recorded','answered','corroborates')").run(Date.now(), jobId);
    store.event(jobId, 'submission_undone', JSON.parse(ev.details_json));
  })();
  flushReceiptExports(store);
  return {ok: true};
}

// How often each kind of email was read right, from your answers: the evidence to look at before trusting more of it.
export function mailAccuracy({db}: Store) {
  const out: Record<string, {right: number; wrong: number}> = {};
  for (const r of db.prepare("SELECT coalesce(suggest, CASE WHEN verdict='completed' THEN 'confirmation' END) k, state, count(*) n FROM mail_receipts WHERE state IN ('accepted','declined','dismissed','answered') GROUP BY 1, 2").all() as {k: string | null; state: string; n: number}[]) {
    if (!r.k) continue; const c = out[r.k] ||= {right: 0, wrong: 0};
    if (r.state === 'accepted' || r.state === 'answered') c.right += r.n; else c.wrong += r.n;
  }
  return out;
}
export function mailReceipts(app: FastifyInstance, store: Store) {
  const db = store.db;
  const fail = (msg: string, code = 400): never => { const e: any = new Error(msg); e.statusCode = code; throw e; };
  // Once: the confirmations read before byRole existed.
  if (!setting(store, 'mail_recheck_role')) { recheckByRole(store); setSetting(store, 'mail_recheck_role', String(Date.now())); }
  // Once: emails to check kept with no job though only one job fits, or though they name the job's title
  // (Symbotic's rejection, "an earlier application?"): kept with that job now.
  if (!setting(store, 'mail_relink_jobs')) {
    for (const r of db.prepare("SELECT message_id, from_addr, subject, excerpt, received_at, job_ids_json FROM mail_receipts WHERE job_id IS NULL AND state IN ('suggest','ask')").all() as any[]) {
      const ids: string[] = JSON.parse(r.job_ids_json || '[]'), facts = {id: r.message_id, from: r.from_addr, subject: r.subject, excerpt: r.excerpt, date: r.received_at};
      const titled = ids.filter(i => { const j = store.job(i); return j && namesTitle(facts, {jobId: i, company: j.company, title: j.title, url: j.url, startedAt: 0}); });
      const one = ids.length === 1 ? ids[0] : titled.length === 1 ? titled[0] : null;
      if (one) db.prepare('UPDATE mail_receipts SET job_id=? WHERE message_id=?').run(one, r.message_id);
    }
    setSetting(store, 'mail_relink_jobs', String(Date.now()));
  }
  const named = (r: any) => { const ids: string[] = JSON.parse(r.job_ids_json); return {...r, jobs: ids.map(i => { const j = store.job(i); return j ? {id: j.id, company: j.company, title: j.title} : null; }).filter(Boolean)}; };
  // A "would record" for a job that has since been recorded as submitted is corroboration, not a question.
  app.get('/api/v1/mail-receipts', async () => (db.prepare("UPDATE mail_receipts SET state='corroborates' WHERE state='shadow' AND job_id IN (SELECT job_id FROM job_events WHERE kind='submitted')").run(), {
    mode: mailMode(store), lastScan: Number(setting(store, 'mail_last_scan')) || null, error: setting(store, 'mail_error') || null, open: openAttempts(store).filter(a => !a.submitted).length,
    rows: (db.prepare("SELECT * FROM mail_receipts WHERE state<>'ignored' ORDER BY received_at DESC LIMIT 50").all() as any[]).map(named),
    accuracy: mailAccuracy(store),
  }));
  // Your answer to a suggestion: yes (the stage changes, pending follow-ups stop), no (not that kind of email), or not
  // this job. Nothing changes until you answer.
  const STATUS: Record<string, string | null> = {rejection: 'rejected', interview: 'interviewing', assessment: 'interviewing', offer: 'offer', reply: null};
  // jobId: which job, when the email could be about more than one (you pick; it must be one of them).
  app.post('/api/v1/mail-receipts/:id/suggestion', {schema: {body: {type: 'object', additionalProperties: false, required: ['answer'], properties: {answer: {enum: ['yes', 'no', 'not_this_job']}, jobId: {type: 'string', maxLength: 64}}}}}, async req => {
    const r = db.prepare("SELECT * FROM mail_receipts WHERE message_id=? AND state='suggest'").get((req.params as any).id) as any || fail('No suggestion waiting for this email.', 409);
    const answer = (req.body as any).answer, now = Date.now(), pickJob = (req.body as any).jobId as string | undefined;
    if (answer === 'yes' && !r.job_id) { if (!pickJob || !JSON.parse(r.job_ids_json).includes(pickJob)) fail('Pick which of the jobs this email is about.', 422); r.job_id = pickJob; }
    db.transaction(() => {
      if (answer === 'yes') {
        const status = STATUS[r.suggest];
        if (status) store.event(r.job_id, 'status', {status, mailId: r.message_id});
        else store.event(r.job_id, 'reply_received', {mailId: r.message_id, from: r.from_addr.replace(/<.*>/, '').trim()});
        // A rejection or an offer closes every follow-up on the job, as the status button does (two notes to people
        // about a rejected University of Washington job stayed due); a reply or interview closes the status check only.
        db.prepare(`UPDATE followups SET state='cancelled', closed_reason=?, closed_at=? WHERE job_id=? AND state='pending' ${status === 'rejected' || status === 'offer' ? '' : "AND kind='application'"}`)
          .run(r.suggest === 'reply' ? 'reply_received' : status, now, r.job_id);
      }
      db.prepare('UPDATE mail_receipts SET state=?, job_id=coalesce(job_id, ?), decided_at=? WHERE message_id=?').run(answer === 'yes' ? 'accepted' : answer === 'no' ? 'declined' : 'dismissed', r.job_id ?? null, now, r.message_id);
    })();
    return {ok: true, accuracy: mailAccuracy(store)};
  });
  // Settle "possibly sent twice" (phase 5): your word from the employer's records. Once: the second email was a
  // repeat for one application. Twice: two applications went in (withdraw one with the employer if you like). Either
  // way it leaves Today; the history keeps the email and your answer.
  app.post('/api/v1/mail-receipts/:id/settle', {schema: {body: {type: 'object', additionalProperties: false, required: ['answer'], properties: {answer: {enum: ['once', 'twice']}}}}}, async req => {
    const r = db.prepare("SELECT message_id, job_id FROM mail_receipts WHERE message_id=? AND state='duplicate'").get((req.params as any).id) as {message_id: string; job_id: string} | undefined
      || fail('Nothing to settle for this email.', 409);
    const answer = (req.body as any).answer as 'once' | 'twice';
    db.transaction(() => {
      db.prepare('UPDATE mail_receipts SET state=?, decided_at=? WHERE message_id=?').run(`duplicate_${answer}`, Date.now(), r.message_id);
      if (r.job_id) store.event(r.job_id, 'applied_twice_settled', {mailId: r.message_id, answer});
    })();
    return {ok: true};
  });
  app.post('/api/v1/mail-receipts/scan', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async () => scanMail(store));
  app.put('/api/v1/mail-receipts/mode', {schema: {body: {type: 'object', additionalProperties: false, required: ['mode'], properties: {mode: {enum: ['shadow', 'on']}}}}}, async req => { setSetting(store, 'mail_receipts_mode', (req.body as any).mode); return {mode: mailMode(store)}; });
  // Your answer to an unknown (or a shadow "would record"): this job, or not a confirmation.
  app.post('/api/v1/mail-receipts/:id/answer', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobId'], properties: {jobId: {type: ['string', 'null'], maxLength: 64}}}}}, async req => {
    const r = db.prepare('SELECT * FROM mail_receipts WHERE message_id=?').get((req.params as any).id) as any || fail('Email not found.', 404);
    const jobId = (req.body as any).jobId as string | null;
    if (jobId) {
      if (!JSON.parse(r.job_ids_json).includes(jobId)) fail('That job is not one this email could be about.', 422);
      recordSubmission(store, jobId, {evidence: 'email', url: null, text: `${r.subject}\n${r.excerpt || ''}`, mailId: r.message_id, mailAt: r.received_at, reviewedEmail: true});
    }
    db.prepare('UPDATE mail_receipts SET state=?, job_id=coalesce(?, job_id), decided_at=? WHERE message_id=?').run(jobId ? 'answered' : 'dismissed', jobId, Date.now(), r.message_id);
    return {ok: true};
  });
  app.post('/api/v1/jobs/:id/submitted/undo', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async req => { const r = undoSubmission(store, (req.params as any).id); if (!r.ok) fail(r.error!, 409); return r; });
}
