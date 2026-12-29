import {submissionHistory} from './submission-history.ts';
import {modelNotice} from './models.ts';
import {healthNotice} from './health.ts';
import {apifyStopped} from './apify.ts';
import {pipelineRows, studioCounts, studioState, toDecide} from './counts.ts';
import {sourcedOutreach} from './sourced-outreach.ts';
import {answerConflict, norm} from './answers.ts';
import {queueReceiptExport,flushReceiptExports} from './receipt-exports.ts';
// Step 3: answers, contacts, messages (draft/copied/sent/received), submissions, follow-ups, Today queue.
// Rules: copying is never sending; a reply or bounce cancels pending follow-ups; only a user report or captured
// confirmation marks a job submitted.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {id} from './db.ts';
import {postedOf, type Store} from './store.ts';
import {deckSettings} from './deck.ts';
import {sameForm, samePosting} from './posting-match.ts';
import {careerOf} from './classify.ts';
import {CHECKS, ROOT} from './studio.ts';
import {approvedCover} from './cover.ts';
import {applyUrl} from './stage.ts';
import {applicationStates} from './application-state.ts';
import {heldForFit, takenDown} from './pipeline.ts';
import {addPerson} from './outreach.ts';
import {AGAIN, capFor, companyLoads, releaseNotice} from './auto.ts';
import {companyKey} from './briefs.ts';
import {dispatchStatus, reopenHeld, runRecorded, type Run, unresolvedDispatch, type Dispatch, type DispatchPacket} from './auto-dispatch.ts';
const OUTREACH = join(ROOT, 'data', 'outreach');

const run = promisify(execFile);
const DAY = 86400000;
type Fail = Error & {statusCode?: number};
const fail = (msg: string, statusCode = 400): never => { const e: Fail = new Error(msg); e.statusCode = statusCode; throw e; };

export const normalizeQuestion = norm; // one normaliser for saved answers (answers.ts)
export function addBusinessDays(from: number, days: number) {
  const d = new Date(from); let left = days;
  while (left > 0) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) left--; }
  return d.getTime();
}

// Resume 2 outreach file: "To:" line, "## Hiring manager email" (with "Subject:"), "## Referral note".
export function parseOutreach(md: string) {
  const section = (name: string) => (md.split(/^## /m).find(s => s.toLowerCase().startsWith(name)) || '').split('\n').slice(1).join('\n').trim();
  const email = section('hiring manager email'), subject = /^Subject:\s*(.+)$/m.exec(email)?.[1]?.trim() || null;
  const to = /^To:\s*(\S+@\S+?)[\s,(]/m.exec(md + ' ')?.[1] || null;
  return {to, subject, email: email.replace(/^Subject:.*\n+/m, '').trim(), referral: section('referral note')};
}

const str = (maxLength = 500) => ({type: 'string', maxLength});
const body = (properties: Record<string, unknown>, required: string[] = []) => ({schema: {body: {type: 'object', additionalProperties: false, properties, required}}});

// The one way a submission is recorded (the route above, and email receipts in mail.ts): the receipt names the PDF
// actually uploaded, the follow-up is scheduled, and the application folder keeps receipt.json.
export function recordSubmission(store: Store, jobId: string, b: {evidence: 'user_report' | 'confirmation_page' | 'email'; via?: 'linkedin'; url?: string | null; text?: string | null; run?: any; mailId?: string | null; mailAt?: number; reviewedEmail?: boolean}, now = () => Date.now(), root=ROOT) {
  const db = store.db, run = b.run;
  const pending = unresolvedDispatch(store, jobId);
  const byFill = run?.attempt && db.prepare('SELECT * FROM auto_dispatches WHERE job_id=? AND fill_attempt=?').get(jobId, run.attempt) as Dispatch | undefined;
  if (byFill?.state === 'confirmed') return {ok: true, replayed: true};
  if (pending?.state === 'pending' && b.evidence === 'user_report') fail('Wait for the current dispatch to finish checking for confirmation.', 409);
  if (byFill && pending && byFill.id !== pending.id) fail('This confirmation is from a different application attempt.', 409);
  if (pending && b.evidence === 'confirmation_page' && pending.fill_attempt !== run?.attempt)
    fail('This confirmation could not be linked to the pending attempt. Check the email or record it yourself.', 422);
  if (pending && b.evidence === 'email' && (!b.mailAt || b.mailAt < pending.armed_at ||
    (!b.reviewedEmail && db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind IN ('submitted_earlier','submission_undone')").get(jobId))))
    fail('This email needs review before it can confirm the current attempt.', 422);
  // You said it wasn't sent, and this says it was: the same dispatch, unless its page says it never pressed (then you
  // sent it yourself).
  const closed = pending ? undefined : byFill ?? (b.evidence === 'email' ? db.prepare("SELECT * FROM auto_dispatches WHERE job_id=? ORDER BY armed_at DESC LIMIT 1").get(jobId) as Dispatch | undefined : undefined);
  const closedRun = closed?.state === 'aborted' ? db.prepare('SELECT * FROM auto_runs WHERE dispatch_id=?').get(closed.id) as Run | undefined : undefined;
  const dispatch = pending ?? (closedRun && closedRun.submit !== 'no' && (b.evidence !== 'email' || (b.mailAt ?? 0) >= closed!.armed_at) ? closed : undefined);
  const already = () => !!db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId);
  const settle = () => { if (!dispatch) return;
    db.prepare('UPDATE auto_dispatches SET state=?,reason=NULL WHERE id=?').run(b.evidence === 'user_report' ? 'reported' : 'confirmed', dispatch.id);
    if (b.evidence === 'user_report') runRecorded(store, dispatch.id, 'submit_unknown', 'You recorded it as submitted.', now());
    else runRecorded(store, dispatch.id, 'confirmed', b.evidence === 'email' ? "Confirmed by the employer's email." : 'Confirmation page seen.', now());
    reopenHeld(store);
  };
  // A second submission of one job (two runs may have pressed): its own record is settled, and the first one stays.
  if (pending && already()) return db.transaction(() => { settle(); store.event(jobId, 'applied_twice', {dispatchId: pending.id, evidence: b.evidence}); return {ok: true, twice: true}; }).immediate();
  const frozen = dispatch?.packet_json ? JSON.parse(dispatch.packet_json) as DispatchPacket : null;
  if (db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId)) fail('Already recorded as submitted.', 409);
  // For manual submissions without a dispatch snapshot, a later Fill may have kept the uploaded resume.
  const sha = dispatch ? frozen?.resumeSha256 : run?.uploadedSha || (db.prepare("SELECT json_extract(details_json,'$.uploadedSha') sha FROM job_events WHERE job_id=? AND kind='autofill' AND json_extract(details_json,'$.uploadedSha') IS NOT NULL ORDER BY created_at DESC LIMIT 1").get(jobId) as any)?.sha;
  const art = sha && db.prepare('SELECT id, pdf_sha256 FROM artifacts WHERE job_id=? AND pdf_sha256=?').get(jobId, sha) as any;
  const folder = art && (db.prepare("SELECT json_extract(details_json,'$.folder') f FROM job_events WHERE job_id=? AND kind='resume_linked' AND json_extract(details_json,'$.pdfSha256')=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId, art.pdf_sha256) as any)?.f;
  const version = !dispatch && db.prepare('SELECT id, version_number FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(jobId) as {id: string; version_number: number} | undefined;
  const coverSent = !dispatch && (run?.summary?.coverAttached || db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='autofill' AND json_extract(details_json,'$.summary.coverAttached')=1").get(jobId));
  const cover = coverSent ? approvedCover(store, jobId, root) : null;
  const packet = dispatch ? frozen || {jobVersion: null, attempt: null, coverPdfSha256: null, answers: []} : {jobVersion: version ? {id: version.id, number: version.version_number} : null, attempt: run?.attempt ?? null, coverPdfSha256: cover?.pdfSha ?? null,
    answers: db.prepare('SELECT field_id AS id, label, value FROM job_answers WHERE job_id=? ORDER BY label').all(jobId)};
  const pdfSha256 = art?.pdf_sha256 ?? sha ?? null;
  const written = db.transaction(() => {
    if (byFill && db.prepare("SELECT 1 FROM auto_dispatches WHERE id=? AND state='confirmed'").get(byFill.id)) return false;
    if (db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId)) fail('Already recorded as submitted.', 409);
    if (unresolvedDispatch(store, jobId)?.id !== pending?.id) fail('The current application attempt changed. Check it again.', 409);
    db.prepare('INSERT INTO receipts (id,job_id,artifact_id,evidence,url,text,captured_at) VALUES (?,?,?,?,?,?,?)').run(id(), jobId, art?.id ?? null, b.evidence, b.url || null, b.text || null, now());
    if(folder)queueReceiptExport(store,jobId,resolve(ROOT,folder,'receipt.json'),JSON.stringify({submittedAt:new Date(now()).toISOString(),evidence:b.evidence,url:b.url||null,pdfSha256,text:b.text||null},null,2));
    // The packet you approved for this job is deleted just below, so the submission keeps what trust per site needs
    // (siteEvidence, auto.ts). Before that, it was lost here and no real submission ever counted. LinkedIn's "Applied"
    // was sent on LinkedIn, not on the employer's form, so it never carries one.
    const rv = b.via ? undefined : db.prepare('SELECT url, packet_json, approved_at FROM auto_packet_reviews WHERE job_id=? AND approved_at IS NOT NULL').get(jobId) as {url: string; packet_json: string; approved_at: number} | undefined;
    const review = rv && {url: rv.url, approvedAt: rv.approved_at, resumeSha256: JSON.parse(rv.packet_json).resumeSha256 ?? null};
    store.event(jobId, 'submitted', {evidence: b.evidence, ...(b.via ? {via: b.via} : {}), artifactId: art?.id ?? null, pdfSha256, ...(b.mailId ? {mailId: b.mailId} : {}), ...(dispatch ? {dispatchId: dispatch.id} : {}), ...(review ? {review} : {}), packet});
    db.prepare('DELETE FROM auto_packet_reviews WHERE job_id=?').run(jobId);
    settle();
    db.prepare("UPDATE auto_apply SET state='submitted',lease_until=NULL,reason=?,updated_at=? WHERE job_id=?")
      .run(dispatch && b.evidence !== 'user_report' ? 'submitted automatically' : 'recorded as submitted', now(), jobId);
    db.prepare('INSERT INTO followups (id,job_id,contact_id,message_id,kind,note,due_at,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id(), jobId, null, null, 'application', 'Check application status; follow up if there is a contact', addBusinessDays(now(), 7), now());
    return true;
  }).immediate();
  if (!written) return {ok: true, replayed: true};
  flushReceiptExports(store,root);
  return {ok: true, artifactId: art?.id ?? null, pdfSha256};
}

// The confirmation-page wording; extension/filler.js has the same (STUDIO_CONFIRMATION), and states.test.ts fails if they differ.
export const CONFIRMATION = /\b(?:your application (?:has been |was )?(?:successfully )?(?:submitted|received)|application (?:has been |was )(?:successfully )?(?:submitted|received)|thanks? (?:you )?for applying|application submitted|thanks? (?:you )?for submitting your application|we(?:'ve| have) received your application)\b/i; // Lever: "Application submitted!" 
export function tracking(app: FastifyInstance, store: Store, now = () => Date.now(), root=ROOT) {
  const db = store.db;
  const job = (jobId: string) => store.job(jobId) || fail('Job not found.', 404);
  const cancelPending = (jobId: string, reason: string, contactId?: string | null) =>
    db.prepare(`UPDATE followups SET state='cancelled', closed_reason=?, closed_at=? WHERE job_id=? AND state='pending' ${contactId ? 'AND (contact_id=? OR contact_id IS NULL)' : ''}`)
      .run(...[reason, now(), jobId, ...(contactId ? [contactId] : [])]).changes;
  const followup = (jobId: string | null, kind: string, note: string, dueAt: number, contactId: string | null = null, messageId: string | null = null) =>
    db.prepare('INSERT INTO followups (id,job_id,contact_id,message_id,kind,note,due_at,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id(), jobId, contactId, messageId, kind, note, dueAt, now());
  const addMessage = (m: {jobId: string, contactId?: string | null, channel: string, direction: string, state: string, subject?: string | null, body: string}) => {
    const mid = id();
    db.prepare('INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(mid, m.jobId, m.contactId || null, m.channel, m.direction, m.state, m.subject || null, m.body, now(), m.direction === 'in' ? now() : null);
    return mid;
  };
  const inbound = (jobId: string, contactId: string | null, state: 'received' | 'bounced') => {
    const cancelled = cancelPending(jobId, state === 'received' ? 'reply_received' : 'bounced', state === 'bounced' ? contactId : null);
    if (state === 'received') { store.event(jobId, 'reply_received', {contactId}); followup(jobId, 'reply', 'Reply received — answer it', now(), contactId); }
    else store.event(jobId, 'message_bounced', {contactId});
    return cancelled;
  };

  // ---- Answer library
  // Answers that contradict your profile come first, flagged, so a wrong one isn't reused on the next form unnoticed.
  app.get('/api/v1/answers', async () => ({answers: (db.prepare('SELECT * FROM profile_answers ORDER BY confirmed, question_text').all() as any[])
    .map(a => ({...a, conflict: answerConflict(a.question_text, a.answer_text)})).sort((x, y) => Number(!!y.conflict) - Number(!!x.conflict))}));
  app.put('/api/v1/answers', body({question: str(1000), answer: str(5000), confirmed: {type: 'boolean'}, baseAnswer:{type:['string','null'],maxLength:5000}}, ['question', 'answer']), async req => {
    const b = req.body as any, key = normalizeQuestion(b.question); if (!key) fail('Enter a question.');
    const old=db.prepare('SELECT answer_text FROM profile_answers WHERE question_key=?').get(key) as {answer_text:string}|undefined;
    if(b.baseAnswer!==undefined && (old?.answer_text??null)!==b.baseAnswer)fail(b.baseAnswer===null?'You already have an answer to this question. Use Edit on it below.':'This answer changed in another session. Reload before saving.',409);
    db.prepare(`INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',?,?)
      ON CONFLICT(question_key) DO UPDATE SET question_text=excluded.question_text, answer_text=excluded.answer_text, confirmed=excluded.confirmed, updated_at=excluded.updated_at`)
      .run(id(), key, b.question.trim(), b.answer, b.confirmed === false ? 0 : 1, now());
    return {ok: true, key};
  });
  app.delete('/api/v1/answers/:key', async req => ({deleted: db.prepare('DELETE FROM profile_answers WHERE question_key=?').run((req.params as any).key).changes}));

  // ---- Per-job tracking
  app.get('/api/v1/jobs/:id/tracking', async req => {
    const jobId = (req.params as any).id, current = job(jobId), company = current.company.toLowerCase().replace(/[^a-z0-9]/g, '');
    const events = db.prepare(`SELECT kind, details_json, created_at FROM job_events WHERE job_id=? AND kind IN ('submitted','submitted_earlier','reapply','reply_received','message_bounced','status','legacy_ledger','submission_undone','applied_twice','applied_twice_settled') ORDER BY created_at,rowid`).all(jobId)
      .map((e: any) => ({kind: e.kind, at: e.created_at, ...JSON.parse(e.details_json)}));
    // The latest Fill on the employer page (not a recipe's own log): what it filled and what it left open.
    const fill = db.prepare("SELECT details_json, created_at FROM job_events WHERE job_id=? AND kind='autofill' AND json_extract(details_json,'$.summary.recipe') IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as {details_json: string; created_at: number} | undefined;
    const f = fill && JSON.parse(fill.details_json);
    const dispatch = unresolvedDispatch(store, jobId);
    const workflow = applicationStates(store, [current]).get(jobId)!;
    return {
      events,
      stage: workflow.stage,
      workflow,
      submission: submissionHistory(store, jobId, events),
      dispatch: dispatch ? {...dispatchStatus(dispatch), url: dispatch.url} : null,
      lastFill: f ? {at: fill!.created_at, url: f.url || null, filled: f.summary?.filled ?? 0, kept: f.summary?.kept ?? 0, needsYou: f.summary?.needsYou ?? 0, requiredOpen: f.summary?.requiredOpen ?? (f.open || []).length, open: f.open || [], resumeAttached: !!f.uploadedSha, coverAttached: !!f.summary?.coverAttached} : null,
      pendingReceiptExports: (db.prepare('SELECT count(*) n FROM receipt_exports WHERE job_id=? AND pending=1').get(jobId) as {n:number}).n,
      contacts: db.prepare('SELECT * FROM contacts WHERE job_id=? OR id IN (SELECT contact_id FROM messages WHERE job_id=?) OR (company_id IS NOT NULL AND company_id=(SELECT company_id FROM jobs WHERE id=?)) ORDER BY created_at').all(jobId, jobId, jobId),
      messages: db.prepare('SELECT * FROM messages WHERE job_id=? ORDER BY created_at').all(jobId),
      followups: db.prepare('SELECT * FROM followups WHERE job_id=? ORDER BY state, due_at').all(jobId),
      receipts: db.prepare('SELECT * FROM receipts WHERE job_id=? ORDER BY captured_at').all(jobId),
      outreachFiles: (existsSync(OUTREACH) ? readdirSync(OUTREACH) : []).filter(f => f.endsWith('_outreach.md') && f.slice(0, -12).toLowerCase().replace(/[^a-z0-9]/g, '') === company),
    };
  });

  app.post('/api/v1/jobs/:id/contacts', body({name: str(200), role: str(200), email: str(320), profileUrl: str(2000), relationship: {type: 'string', enum: ['known', 'referral', 'recruiter', 'hiring_manager', 'public', 'unverified']}}, ['name', 'relationship']), async req => {
    // Same person at the same company is merged (outreach.ts addPerson); shared mailboxes are refused.
    const j = job((req.params as any).id) as any, b = req.body as any;
    return addPerson(store, {...b, company: j.company, jobId: j.id});
  });

  app.post('/api/v1/jobs/:id/messages', body({channel: {type: 'string', enum: ['email', 'linkedin', 'other']}, direction: {type: 'string', enum: ['out', 'in']}, subject: str(500), body: str(20000), contactId: str(64)}, ['channel', 'direction', 'body']), async req => {
    const jobId = (req.params as any).id, b = req.body as any; job(jobId);
    const mid = addMessage({jobId, contactId: b.contactId, channel: b.channel, direction: b.direction, state: b.direction === 'in' ? 'received' : 'draft', subject: b.subject, body: b.body});
    const cancelled = b.direction === 'in' ? inbound(jobId, b.contactId || null, 'received') : 0;
    return {id: mid, cancelledFollowups: cancelled};
  });

  app.post('/api/v1/messages/:id/state', body({state: {type: 'string', enum: ['copied', 'sent', 'bounced']}}, ['state']), async req => {
    const m = db.prepare('SELECT * FROM messages WHERE id=?').get((req.params as any).id) as any || fail('Message not found.', 404);
    const to = (req.body as any).state;
    if (m.direction !== 'out') fail('Only outgoing messages change state.', 409);
    const allowed: Record<string, string[]> = {draft: ['copied', 'sent'], copied: ['copied', 'sent'], sent: ['bounced']};
    if (!allowed[m.state]?.includes(to)) fail(`A ${m.state} message can't become ${to}.`, 409);
    if (db.prepare("SELECT 1 FROM sends WHERE message_id=? AND state IN ('queued','held','sending','unknown')").get(m.id)) fail('Resolve the email delivery first.', 409);
    const evidence = m.outreach_evidence && JSON.parse(m.outreach_evidence);
    db.transaction(() => {
      // "copied" only records the clipboard; it never sets sent_at or schedules a follow-up.
      db.prepare('UPDATE messages SET state=?, sent_at=? WHERE id=?').run(to, to === 'sent' ? now() : m.sent_at, m.id);
      if (to === 'sent') {
        if (m.job_id) store.event(m.job_id, 'message_sent', {messageId: m.id, channel: m.channel});
        // Your answer to their reply: Today's "answer it" task is done.
        if (evidence?.intent === 'reply') db.prepare("UPDATE followups SET state='done',closed_reason='answered',closed_at=? WHERE contact_id=? AND kind='reply' AND state='pending'").run(now(), m.contact_id);
        else if (evidence?.priorMessageId) db.prepare("UPDATE followups SET state='done',closed_reason='followed_up',closed_at=? WHERE message_id=? AND state='pending'").run(now(), evidence.priorMessageId);
        else if ((m.job_id || m.contact_id) && !db.prepare("SELECT 1 FROM messages WHERE contact_id=? AND direction='in'").get(m.contact_id))
          followup(m.job_id, 'message', `Check for a reply to your ${m.channel} message, then follow up once`, addBusinessDays(now(), 5), m.contact_id, m.id);
      }
      if (to === 'bounced' && m.job_id) inbound(m.job_id, m.contact_id, 'bounced');
    })();
    return {ok: true};
  });

  app.post('/api/v1/jobs/:id/outreach/import', body({file: {type: 'string', pattern: '^[\\w.-]+_outreach\\.md$', maxLength: 200}}, ['file']), async req => {
    const jobId = (req.params as any).id, file = (req.body as any).file; const j = job(jobId) as any;
    const path = join(OUTREACH, file), o = parseOutreach(readFileSync(path, 'utf8'));
    const check = await run(process.execPath, [join(CHECKS, 'outreach_check.js'), path], {cwd: ROOT, timeout: 60000})
      .then(r => ({ok: true, out: r.stdout}), (e: any) => ({ok: false, out: String(e.stdout || e.message)}));
    let contactId: string | null = null;
    if (o.to) {
      contactId = (db.prepare('SELECT id FROM contacts WHERE email=?').get(o.to) as any)?.id ?? null;
      if (!contactId) { contactId = id(); db.prepare("INSERT INTO contacts (id,job_id,company_id,name,email,relationship,source,created_at) VALUES (?,?,(SELECT company_id FROM jobs WHERE id=?),?,?,'public',?,?)").run(contactId, jobId, jobId, o.to, o.to, `outreach file ${file}`, now()); }
    }
    const ids = [];
    if (o.email) ids.push(addMessage({jobId, contactId, channel: 'email', direction: 'out', state: 'draft', subject: o.subject, body: o.email}));
    if (o.referral) ids.push(addMessage({jobId, channel: 'linkedin', direction: 'out', state: 'draft', body: o.referral}));
    if (!ids.length) fail(`No "## Hiring manager email" or "## Referral note" section in ${file}.`, 422);
    return {messages: ids, check: {ok: check.ok, fails: check.out.split('\n').filter(l => l.includes('✗')).map(l => l.trim())}, company: j.company};
  });

  app.post('/api/v1/jobs/:id/submitted', body({evidence: {type: 'string', enum: ['user_report', 'confirmation_page', 'email']}, attempt: str(100), url: str(2000), text: str(20000)}, ['evidence']), async req => {
    const jobId = (req.params as any).id, b = req.body as any; job(jobId);
    // The receipt names the PDF actually uploaded: the extension's last fill reports its hash; otherwise the linked one.
    const fill = b.attempt && db.prepare("SELECT details_json FROM job_events WHERE job_id=? AND kind='autofill' AND json_extract(details_json,'$.attempt')=?").get(jobId, b.attempt) as any;
    const run = fill && JSON.parse(fill.details_json);
    if (b.evidence === 'confirmation_page') {
      const dispatch = b.attempt && db.prepare('SELECT url FROM auto_dispatches WHERE job_id=? AND fill_attempt=?').get(jobId, b.attempt) as {url: string} | undefined;
      // A job from an ad (LinkedIn) is filled on the employer's form (applyUrl), not on the ad's own address.
      const posted = dispatch?.url || applyUrl(store, jobId) || '';
      // Your own Fill (no Auto-apply dispatch): the confirmation is that Fill's own form turned into its thank-you page,
      // tied by the Fill's attempt id. A job from LinkedIn saves the ad as its link, so the job's link never matched the
      // employer's form (39 in a week needed "I submitted"). An Auto-apply run keeps the job's own link too.
      const ownForm = !!run && sameForm(run.url, b.url || '');
      if (!run || !(dispatch ? samePosting(posted, run.url) && (samePosting(posted, b.url) || ownForm) : ownForm || samePosting(posted, run.url) && samePosting(posted, b.url))
        || !CONFIRMATION.test((b.text || '').trim()))
        fail('Could not verify this confirmation. Use the dashboard to record a manual submission.', 422);
    }
    return recordSubmission(store, jobId, {evidence: b.evidence, url: b.url, text: b.text, run}, now,root);
  });

  // LinkedIn shows you applied to the job you have open (linkedin.js, Easy Apply or LinkedIn's own "Applied"): the Studio
  // job with that LinkedIn job id is recorded submitted, with LinkedIn's words as the evidence. Unknown ids are ignored.
  app.post('/api/v1/extension/linkedin-applied', body({linkedinJobId: {type: 'string', pattern: '^\\d{5,15}$'}, text: str(300)}, ['linkedinJobId', 'text']), async req => {
    const b = req.body as any, idOf = (u?: string | null) => /linkedin\.com\/jobs\/view\/(?:[^/?]*-)?(\d+)/.exec(u || '')?.[1];
    const j = store.jobs().find(x => idOf(x.url) === b.linkedinJobId); if (!j) return {recorded: false};
    if (db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(j.id)) return {recorded: false, already: true};
    recordSubmission(store, j.id, {evidence: 'confirmation_page', via: 'linkedin', url: j.url, text: `LinkedIn: ${b.text}`}, now, root);
    return {recorded: true, company: j.company, title: j.title};
  });

  // Apply again to the same job (a new opening of the same role, or a resubmission the employer asked for). The
  // earlier submission stays in the history as "submitted earlier", with its packet exactly as sent; the job starts a
  // new attempt (Preparing), and its pending application follow-up stops. It's a draft for you: Auto-apply runs it only
  // if you choose that afterwards (needsChoice, auto.ts). Before that, a message sent later put it back in the queue.
  app.post('/api/v1/jobs/:id/reapply', body({}), async req => {
    const jobId = (req.params as any).id; job(jobId);
    if (unresolvedDispatch(store, jobId)) fail('Check the employer receipt before starting another attempt.', 409);
    if (!db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId)) fail('There is no submission to apply again after.', 409);
    db.transaction(() => {
      const n = db.prepare("UPDATE job_events SET kind='submitted_earlier' WHERE job_id=? AND kind='submitted'").run(jobId).changes;
      db.prepare("UPDATE followups SET state='cancelled', closed_reason='reapplying', closed_at=? WHERE job_id=? AND kind='application' AND state='pending'").run(now(), jobId);
      db.prepare("UPDATE auto_apply SET state='left_for_you', due_at=NULL, lease_until=NULL, reason=?, attempts=0, updated_at=? WHERE job_id=?").run(AGAIN, now(), jobId);
      db.prepare('DELETE FROM auto_packet_reviews WHERE job_id=?').run(jobId);
      store.event(jobId, 'reapply', {earlier: n});
    })();
    return {ok: true};
  });

  app.post('/api/v1/jobs/:id/status', body({status: {type: 'string', enum: ['interviewing', 'offer', 'rejected', 'withdrawn', 'archived']}}, ['status']), async req => {
    const jobId = (req.params as any).id, s = (req.body as any).status; job(jobId);
    store.event(jobId, 'status', {status: s});
    const cancelled = ['rejected', 'withdrawn', 'archived', 'offer'].includes(s) ? cancelPending(jobId, s) : 0;
    return {ok: true, cancelledFollowups: cancelled};
  });

  app.post('/api/v1/followups/:id', body({action: {type: 'string', enum: ['done', 'snooze']}, days: {type: 'integer', minimum: 1, maximum: 60}}, ['action']), async req => {
    const f = db.prepare("SELECT * FROM followups WHERE id=? AND state='pending'").get((req.params as any).id) as any || fail('Follow-up not pending.', 409);
    const b = req.body as any;
    if (b.action === 'done') db.prepare("UPDATE followups SET state='done', closed_reason='user', closed_at=? WHERE id=?").run(now(), f.id);
    else db.prepare('UPDATE followups SET due_at=? WHERE id=?').run(addBusinessDays(now(), b.days || 2), f.id);
    return {ok: true};
  });

  // ---- Today: one queue of what needs you
  app.get('/api/v1/applications', async () => ({applications: pipelineRows(store)}));
  // The numbers every screen shows (counts.ts).
  // "Looked over": the status checks due today or earlier are done; new ones come as other applications age.
  app.post('/api/v1/followups/looked-over', body({}, []), async () => {
    const end = new Date(now()); end.setHours(23, 59, 59, 999);
    return {closed: db.prepare("UPDATE followups SET state='done', closed_reason='weekly_look', closed_at=? WHERE state='pending' AND kind='application' AND due_at<=?").run(now(), end.getTime()).changes};
  });
  app.get('/api/v1/counts', async () => { const c = studioCounts(store, now()); return {...c, state: studioState(store, c, now())}; });

  app.get('/api/v1/today', async () => {
    // Your applications are Pipeline's own rows, sorted by their stage, so the two can't disagree (five queries
    // of its own had listed roles already sent, and jobs Studio can't submit under Ready to submit).
    const all = store.jobs(), jobs = new Map(all.map(j => [j.id, j])), rows = pipelineRows(store), tab = new Map<string, string>(rows.map(r => [r.id, r.tab]));
    const working = (id: string) => tab.get(id) === 'ready' || tab.get(id) === 'preparing';
    const endOfDay = new Date(now()); endOfDay.setHours(23, 59, 59, 999);
    const v = '(SELECT normalized_json FROM job_versions WHERE job_id=j.id ORDER BY version_number DESC LIMIT 1)';
    const named = `j.id AS job_id, json_extract(${v},'$.title') AS title, json_extract(${v},'$.company') AS company, json_extract(${v},'$.url') AS url`;
    const hidden = new Set((db.prepare('SELECT item_key FROM today_hidden WHERE until IS NULL OR until>?').all(now()) as any[]).map(r => r.item_key));
    // Each job once, under the first list it belongs to; snoozed in one, it can still show in a later one.
    const taken = new Set<string>(), once = (section: string, ids: string[], more: (id: string) => object = () => ({})) => ids
      .filter(id => !taken.has(id) && !hidden.has(`${section}:${id}`) && (taken.add(id), true))
      .map(id => { const j = jobs.get(id)!; return {job_id: id, title: j.title, company: j.company, url: j.url, ...more(id)}; });
    // The newest posting first in every list, so its application goes in early.
    const newest = (ids: string[]) => ids.sort((a, b) => postedOf(jobs.get(b)!) - postedOf(jobs.get(a)!));
    const at = (t: string) => newest(rows.filter(r => r.tab === t && jobs.has(r.id)).map(r => r.id));
    // What Auto-apply says about each: a Submit nobody confirmed first (never snoozed), then the newest stop.
    const checking = new Map((db.prepare("SELECT * FROM auto_dispatches WHERE state IN ('pending','unknown') ORDER BY armed_at DESC").all() as Dispatch[]).map(d => [d.job_id, d]));
    const stops = new Map((db.prepare(`SELECT a.job_id, a.state, a.reason, a.due_at, p.id IS NOT NULL AS packet_review FROM auto_apply a LEFT JOIN auto_packet_reviews p ON p.job_id=a.job_id
      WHERE a.state IN ('waiting_outreach','left_for_you','would_submit') ORDER BY a.updated_at DESC`).all() as {job_id: string; state: string}[]).map(r => [r.job_id, r]));
    const unsure = [...checking.keys()].filter(id => tab.get(id) === 'needs').map(id => { const j = jobs.get(id)!, d = checking.get(id)!; taken.add(id);
      return {job_id: id, title: j.title, company: j.company, id: d.id, ...dispatchStatus(d), url: d.url}; });
    // To start: jobs to decide the fit check says to apply to, and started ones whose resume isn't written.
    const latest = new Map((db.prepare("SELECT job_id, json_extract(details_json,'$.verdict') v FROM job_events WHERE kind='triage' ORDER BY created_at, rowid").all() as {job_id: string; v: string | null}[]).map(r => [r.job_id, r.v]));
    const toStart = newest([...at('preparing'), ...toDecide(store, all).filter(j => !takenDown(j) && !heldForFit(careerOf(j).status, null, false)).map(j => j.id)].filter(id => /^APPLY/.test(latest.get(id) || '')));
    const started = (db.prepare(`SELECT job_id, max(created_at) AS last_fill FROM job_events WHERE kind='autofill' AND created_at>=? GROUP BY job_id HAVING max(created_at)<? ORDER BY last_fill DESC`)
      .all(now() - 14 * DAY, now() - DAY) as {job_id: string; last_fill: number}[]).filter(r => working(r.job_id));
    const lastFill = new Map(started.map(r => [r.job_id, r.last_fill]));
    const running = new Set((db.prepare("SELECT job_id FROM auto_apply WHERE state IN ('scheduled','running')").all() as {job_id: string}[]).map(r => r.job_id));
    const out: any = {
      auto: [...unsure, ...once('auto', newest([...stops.keys()].filter(id => tab.get(id) === 'needs' || stops.get(id)!.state === 'waiting_outreach' && working(id))), id => stops.get(id)!)],
      // Applications you started (a Fill in the last 14 days, more than a day ago) and didn't finish.
      unfinished: once('unfinished', [...lastFill.keys()].filter(id => !running.has(id)), id => ({last_fill: lastFill.get(id)})),
      followups: db.prepare(`SELECT f.*, ${named}, c.name AS contact_name, coalesce(g.company, c.company_key) AS contact_company
        FROM followups f LEFT JOIN jobs j ON j.id=f.job_id LEFT JOIN contacts c ON c.id=f.contact_id LEFT JOIN targets g ON g.company_key=c.company_key
        WHERE f.state='pending' AND f.kind!='application' AND f.due_at<=? ORDER BY f.due_at`).all(endOfDay.getTime()),
      // Status checks on applications with no answer: one weekly line, not a card each (phase 5).
      quietChecks: (db.prepare("SELECT count(*) n FROM followups WHERE state='pending' AND kind='application' AND due_at<=?").get(endOfDay.getTime()) as {n: number}).n,
      upcoming: (db.prepare("SELECT count(*) n FROM followups WHERE state='pending' AND kind!='application' AND due_at>?").get(endOfDay.getTime()) as any).n,
      unsent: db.prepare(`SELECT m.id, m.state, m.channel, m.subject, ${named}, c.name AS contact_name, coalesce(g.company, c.company_key) AS contact_company
        FROM messages m LEFT JOIN jobs j ON j.id=m.job_id LEFT JOIN contacts c ON c.id=m.contact_id LEFT JOIN targets g ON g.company_key=c.company_key
        WHERE m.direction='out' AND m.state IN ('draft','copied') AND (j.id IS NOT NULL OR c.id IS NOT NULL) ORDER BY m.created_at`).all(),
      readyToSubmit: once('readyToSubmit', at('ready')),
      yourself: once('yourself', at('yourself')), // only a LinkedIn or job-board link: you apply on the employer's site
      toReview: once('toReview', at('resume')),
      needsResume: once('needsResume', toStart),
    };
    const lists = [out.auto, out.unfinished, out.readyToSubmit, out.yourself, out.toReview, out.needsResume];
    const byId = new Map<string, {next: object; tab: string; stageLabel: string}>(rows.map(r => [r.id, r]));
    const fresh = applicationStates(store, out.needsResume.flatMap((r: {job_id: string}) => byId.has(r.job_id) ? [] : jobs.get(r.job_id)!));
    for (const list of lists) for (const row of list) {
      const r = byId.get(row.job_id), s = fresh.get(row.job_id);
      Object.assign(row, r ? {next: r.next, tab: r.tab, stageLabel: r.stageLabel} : {next: s!.next, tab: s!.tab, stageLabel: s!.label});
    }
    // Snoozed jobs, for the rows Today adds from other answers (questions, the weekly review): they repeat the same need.
    out.snoozed = [...new Set([...hidden].map(k => k.slice(k.indexOf(':') + 1)))];
    out.plan = dailyPlan(out, jobs);
    out.modelNotice = modelNotice(store);
    out.healthNotice = healthNotice(store);
    out.apifyNotice = apifyStopped(store);
    out.releaseNotice = releaseNotice(store);
    // A site that has earned trust (3 clean submissions) is named here too, not only in Settings (backlog).
    // Trusting it stays a decision in Settings → Auto-apply, with its own confirmation.
    const trust = await app.inject('/api/v1/auto/trust').then(r => r.statusCode === 200 ? r.json() : null).catch(() => null);
    out.trustSuggest = (trust?.sites || []).filter((s: any) => s.suggest).map((s: any) => ({site: s.site, clean: s.clean.length}));
    return out;
  });
  // ---- Today's plan: a short list from the sections above. Follow-ups due; up to 5 jobs to move forward (newest
  // posting first, new ones marked, closed postings and companies at their limit left out); up to 3 companies to reach out
  // to (referral jobs with no message sent there yet, within 3 new people a company a week). Postings that are no
  // longer listed are excluded; the background worker reconciles the queue.
  // How many it lists; the goals the rings fill to are yours (deckSettings).
  const APPLY_A_DAY = 5, OUTREACH_A_DAY = 3;
  function dailyPlan(t: any, jobs: Map<string, ReturnType<Store['jobs']>[number]>) {
    const t0 = now();
    const fit = (id: string) => Number((/\((\d+)\/100\)/.exec((db.prepare("SELECT json_extract(details_json,'$.priority') p FROM job_events WHERE job_id=? AND kind='triage' ORDER BY created_at DESC LIMIT 1").get(id) as any)?.p || '') || [])[1]) || 0;
    // Applications per company in 30 days (sent, or about to be), as auto-apply counts them.
    const load = companyLoads(store, id => jobs.get(id)?.company, t0);
    const over = (id: string) => { const k = companyKey(jobs.get(id)?.company || ''), cap = capFor(store, jobs.get(id)?.company); return cap > 0 && (load.get(k) || 0) >= cap && !db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='company_limit_override'").get(id) && !db.prepare("SELECT 1 FROM auto_apply WHERE job_id=? AND state IN ('scheduled','running','would_submit')").get(id); };
    const startups = new Set((db.prepare("SELECT company_key FROM targets WHERE status!='skip'").all() as any[]).map(r => r.company_key));
    const step: [string, string][] = [['readyToSubmit', 'Open the application and submit'], ['yourself', 'Apply on the employer\'s site'], ['toReview', 'Review and approve the resume'], ['needsResume', 'Prepare the resume']];
    const cand = [...t.auto.filter((r: any) => r.state === 'would_submit').map((r: any) => ({...r, next: r.next || (r.packet_review ? 'Review the submission packet' : 'Check the filled employer form')})),
      ...step.flatMap(([k, next]) => (t[k] || []).map((r: any) => ({...r, next: r.next || next})))]
      .filter((r: any) => jobs.has(r.job_id) && !over(r.job_id))
      .map((r: any) => ({jobId: r.job_id, company: r.company, title: r.title, next: typeof r.next === 'string' ? r.next : r.next.say, fit: fit(r.job_id), isNew: (jobs.get(r.job_id)?.firstSeenAt || 0) >= t0 - 3 * DAY,
        startup: startups.has(companyKey(r.company || ''))}))
      // Between two posted at once, the better fit. A startup you're targeting (HN, hiring posts, YC) counts 15 points more: small teams hire now
      // and a founder reads the email. ponytail: flat bonus, a fit-model input if it ever needs tuning.
      .sort((a: any, b: any) => postedOf(jobs.get(b.jobId)!) - postedOf(jobs.get(a.jobId)!) || (b.fit + (b.startup ? 15 : 0)) - (a.fit + (a.startup ? 15 : 0)));
    const seen = new Set<string>(), apply = cand.filter((c: any) => !seen.has(c.jobId) && (seen.add(c.jobId), true)).slice(0, APPLY_A_DAY);
    // Reach out: referral jobs waiting for you, at companies with nobody written to this week beyond the suggestion.
    const sentThisWeek = (k: string) => (db.prepare("SELECT count(DISTINCT m.contact_id) n FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.direction='out' AND m.state='sent' AND m.sent_at>=? AND c.company_key=?").get(t0 - 7 * DAY, k) as any).n as number;
    const companies = new Set<string>(), reach = t.auto.filter((r: any) => r.state === 'waiting_outreach' && jobs.has(r.job_id))
      .map((r: any) => ({jobId: r.job_id, company: r.company, title: r.title, fit: fit(r.job_id), sent: sentThisWeek(companyKey(r.company || ''))}))
      .filter((r: any) => r.sent < 3 && !companies.has(companyKey(r.company || '')) && (companies.add(companyKey(r.company || '')), true))
      .sort((a: any, b: any) => b.fit - a.fit).slice(0, OUTREACH_A_DAY)
      .map((r: any) => ({...r, next: r.sent ? `Message ${3 - r.sent} more ${3 - r.sent === 1 ? 'person' : 'people'} at ${r.company}` : `Message 2–3 people at ${r.company}`}));
    const goals = deckSettings(store), total = cand.length, heldByLimit = [...step.flatMap(([k]) => t[k] || [])].filter((r: any) => jobs.has(r.job_id) && over(r.job_id)).length;
    // Done since midnight, so the day has an end: applications recorded as submitted and messages you sent.
    const midnight = new Date(t0); midnight.setHours(0, 0, 0, 0); const m0 = midnight.getTime();
    const done = {submitted: (db.prepare("SELECT count(DISTINCT job_id) n FROM job_events WHERE kind='submitted' AND created_at>=?").get(m0) as any).n as number,
      sent: (db.prepare("SELECT count(*) n FROM messages WHERE direction='out' AND state='sent' AND sent_at>=?").get(m0) as any).n as number};
    return {apply, reach, sourced: sourcedOutreach(store, OUTREACH_A_DAY), followups: t.followups.length, moreToApply: Math.max(0, total - apply.length), heldByLimit, applyADay: goals.apply, outreachADay: goals.reach, done};
  }
  // Snooze (days) or dismiss (no days) one Today item: "<section>:<jobId>".
  app.post('/api/v1/today/hide', body({key: {type: 'string', pattern: '^[a-zA-Z]+:[\\w-]{1,64}$', maxLength: 100}, days: {type: 'integer', minimum: 1, maximum: 60}}, ['key']), async req => {
    const b = req.body as any;
    db.prepare('INSERT INTO today_hidden (item_key,until,created_at) VALUES (?,?,?) ON CONFLICT(item_key) DO UPDATE SET until=excluded.until, created_at=excluded.created_at').run(b.key, b.days ? now() + b.days * DAY : null, now());
    return {ok: true};
  });
}
