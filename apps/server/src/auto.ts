import {announce} from './live.ts';
import {beta, NOT_YET} from './beta.ts';
import {ordered} from './rules.ts';
import {proofOf} from './pipeline.ts';
import {runControls, packetControls} from '../../../packages/contracts/src/application-actions.ts';
// F13: apply automatically. A job triaged APPLY / APPLY-WITH-REFERRAL joins the queue; once its resume is approved
// (linked) it is scheduled (a referral is a suggestion, never a wait), and the extension opens it and fills it. In trial mode it stops before
// Submit and records "would submit". In on mode it may press Submit only with a one-time grant, after the readiness
// check below passes on the server. Anything less leaves the application filled, with the reason.
import {createHmac, randomBytes} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {careerOf} from './classify.ts';
import {relevantJob, inYourPlaces, type Store} from './store.ts';
import {FIELD_ID_MAX, FIELD_LABEL_MAX, norm, approvalKey, approvalProblem, approvalsFor, approvalsToReview, approvedFor, heldReason, jobAnswers, sameQuestion, sensitiveQuestion, APPROVAL_NAMES} from './answers.ts';
import {companyKey} from './briefs.ts';
import {saveStructure} from './form-samples.ts';
import {profile as answerProfile} from './answers.ts';
import {id} from './db.ts';
import {formPosting} from './importers.ts';
import {safeFetch} from './fetch.ts';
import {claimKey, comparePosting, postingId, postingPage, samePosting} from './posting-match.ts';
import {approvalsSince} from './posting-change.ts';
import {pickCounts} from './lanes.ts';
import {approvedCover} from './cover.ts';
import {aiBan, unlabeledVolunteer} from './studio.ts';
import {resumeTex} from './profile.ts';
import {extensionToken} from './extension.ts';
import {AGGREGATOR} from './apify.ts';
import {applyUrl, formUrl, isAd, sameOpenings} from './resolve.ts';
import {autoTarget, compareOwn, proofFor, unproven} from './target.ts';
import {FIELDS_MAX, OPTIONS_MAX, STAGES, type Detail, type Stage} from '../../../packages/contracts/src/run-codes.ts';
import {dispatchStatus, endRun, getRun, heldRun, lastStage, latestRun, markStage, reopenHeld, TWICE, LEASE, runRecorded, RUN_CODES, settleRuns, unresolvedDispatch, type Dispatch, type DispatchPacket, type Pressed, type RunCode} from './auto-dispatch.ts';
import {alreadyApplied, appliedSay, applyYourself, inboxSections} from './stage.ts';

const H = 3600000, SITE_GAP = 5 * 60000; // SITE_GAP: one new run per site this often (phase 8)
const CONFIRMATION_WAIT = 2 * 60000;
export type Mode = 'off' | 'trial' | 'on';
// Compare with the release this server started with, even if a checkout changes on disk while it runs.
export const managedExtensionVersion: string = JSON.parse(readFileSync(resolve('extension/manifest.json'), 'utf8')).version;
const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
const setting = (store: Store, key: string) => { const r = store.db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(key) as {value_json: string} | undefined; return r ? JSON.parse(r.value_json) : null; };
// Counts every change to a setting here, so one changed and changed back between the two checks still needs a new check.
const settingsVersion = (store: Store): number => setting(store, 'auto_settings_version') ?? 0;
const setSetting = (store: Store, key: string, v: unknown) => { save(store, key, v); save(store, 'auto_settings_version', settingsVersion(store) + 1); };
const save = (store: Store, key: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key, JSON.stringify(v));
// The early version never submits by itself, even over a database where On was once chosen (beta.ts).
export const autoMode = (store: Store): Mode => { const m: Mode = setting(store, 'auto_mode') || 'trial'; return m === 'on' && beta() ? 'trial' : m; };
export const autoCap = (store: Store): number => setting(store, 'auto_cap') ?? 10;
// When a scheduled job goes, said one way everywhere (31 jobs read "at 11:53 PM", a time, with
// Auto-apply Off). With Off nothing goes; a time passed is said with its date, as overdue.
export function dueSay(store: Store, dueAt: number | null, now = Date.now()) {
  if (autoMode(store) === 'off') return 'waiting: Auto-apply is Off';
  if (!dueAt) return 'scheduled';
  const at = new Date(dueAt).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
  return dueAt < now ? `overdue since ${at}: goes at the next run` : `goes ${at}`;
}
// Standing approval (owner's decision AGENTS.md): on a Tested site, a filled application whose every readiness
// check passes is submitted without approving its packet first. Off unless you turn it on (Settings → Auto-apply).
export const autoStanding = (store: Store): boolean => !!setting(store, 'auto_standing');
// Where an unattended run happens: the extension in your Chrome ('chrome', as always), or Studio's own background
// browser ('studio', runner.ts). Jobs are handed only to the one you chose. window: show that browser's window.
export const autoRunner = (store: Store): 'chrome' | 'studio' => setting(store, 'auto_runner') === 'studio' ? 'studio' : 'chrome';
export const autoRunnerWindow = (store: Store): boolean => !!setting(store, 'auto_runner_window');
// The screenshot of a job's last run in Studio's own browser.
export const shotFile = (jobId: string) => resolve('data/runner/shots', `${jobId.replace(/[^\w-]/g, '')}.png`);
// Fill it again now (you answered what it was waiting on, or pressed Run Fill again). False, and nothing changes, for a
// job that needs your own choice first (needsChoice: answering a question isn't that choice), or no posting of its own.
export function retryAuto(store: Store, jobId: string, now = Date.now()) {
  if (targetOf(store, jobId).block || needsChoice(store, jobId)) return false;
  return store.db.transaction(() => {
    store.db.prepare('UPDATE auto_packet_reviews SET queued_at=NULL WHERE job_id=?').run(jobId);
    store.db.prepare('UPDATE auto_apply SET attempts=0 WHERE job_id=?').run(jobId);
    set(store, jobId, 'scheduled', {due: now, reason: null}, now);
    return true;
  })();
}
// ---- Once armed (Submit may have been pressed), or after Apply again, nothing runs by itself (1.8, 1.14): only your own
// choice after that, for this job, queues it: Run now, Schedule, Run again, or queuing its approved packet. Every copy
// of the posting counts. A copy recorded as submitted isn't looked at here: alreadyApplied stops those.
export const AGAIN = 'This application was sent or cleared to send before, so it never runs again by itself. To run it, press Run Auto-apply again.';
const rootOf = (store: Store, jobId: string) => {
  for (let i = 0, next: string | null = jobId; i < 5 && next; i++) {
    jobId = next; next = (store.db.prepare('SELECT merged_into_id AS m FROM jobs WHERE id=?').get(jobId) as {m: string | null} | undefined)?.m ?? null;
  }
  return jobId;
};
// A job's posting links: the saved one, its own (and its Greenhouse board's), and where it was sent. Read here, since store.job() leaves out a job merged into another.
const linksOf = (store: Store, jobId: string) => (store.db.prepare(`SELECT * FROM (SELECT json_extract(details_json,'$.url') AS url FROM job_events WHERE job_id=? AND kind='employer_link' ORDER BY rowid DESC LIMIT 1)
  UNION SELECT * FROM (SELECT json_extract(normalized_json,'$.url') AS url FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1)
  UNION SELECT * FROM (SELECT 'https://job-boards.greenhouse.io/'||json_extract(normalized_json,'$.provider.board')||'/jobs/'||json_extract(normalized_json,'$.provider.id') AS url
    FROM job_versions WHERE job_id=? AND coalesce(json_extract(normalized_json,'$.provider.ats'),'greenhouse')='greenhouse' ORDER BY version_number DESC LIMIT 1)
  UNION SELECT url FROM auto_dispatches WHERE job_id=? AND state<>'aborted'`).all(jobId, jobId, jobId, jobId) as {url: string | null}[]).flatMap(r => r.url || []);
// as: the posting each link names without whose it is, so that only links which could be one posting are compared.
type Link = {url: string; as: string};
type Posting = {id: string; root: string; links: Link[]};
const linkOf = (url: string): Link => { const p = postingId(url); return {url, as: p ? `${p.system}:${p.id}` : claimKey(url) || url}; };
const postingOf = (store: Store, jobId: string, pages: string[] = []): Posting =>
  ({id: jobId, root: rootOf(store, jobId), links: [...new Set([...linksOf(store, jobId), ...pages])].map(linkOf)});
// Two jobs for one posting, or for what may be one opening (an ad, and the employer's posting found for it). This only
// ever holds one back, so a page with a bare gh_jid counts with the board's posting of that id: "unknown" as proof.
type Openings = Map<string, string[]>;
const isCopy = (a: Posting, b: Posting, openings?: Openings) => a.root === b.root || !!openings?.get(a.root)?.includes(b.root)
  || a.links.some(x => b.links.some(y => { if (x.as !== y.as) return false; const c = comparePosting(x.url, y.url); return c === 'same' || (c === 'unknown' && samePosting(x.url, y.url)); }));
// An older version's submission left no event, so it counts from the job's last event before it.
const choiceMarks = (store: Store) => (store.db.prepare(`SELECT m.id, max(m.at) AS at FROM (
    SELECT job_id AS id, rowid AS at FROM job_events WHERE kind IN ('reapply','auto_armed')
    UNION ALL SELECT d.job_id, coalesce((SELECT max(e.rowid) FROM job_events e WHERE e.job_id=d.job_id AND e.created_at<=d.armed_at),1) FROM auto_dispatches d) m
  WHERE NOT EXISTS (SELECT 1 FROM job_events s WHERE s.job_id=m.id AND s.kind='submitted') GROUP BY m.id`).all() as {id: string; at: number}[])
  .map(m => ({...postingOf(store, m.id), at: m.at}));
// sameOpenings reads every job, so autoTick leaves it out of its own pass: set() and /auto/next ask with it.
export function needsChoice(store: Store, jobId: string, marks = choiceMarks(store), openings: Openings | undefined = marks.length ? sameOpenings(store) : undefined) {
  if (!marks.length) return false;
  const me = postingOf(store, jobId), since = approvalsSince(store, jobId).row, at = Math.max(0, ...marks.filter(m => isCopy(m, me, openings)).map(m => m.at));
  return at > 0 && !store.db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind IN ('auto_scheduled','packet_queued') AND rowid>?").get(jobId, Math.max(at, since));
}
// Review lists share one snapshot; rebuilding every posting's index for each card blocks the server on a large pool.
export function choiceCheck(store: Store) {
  const marks = choiceMarks(store);
  let openings: Openings | undefined;
  return (jobId: string) => needsChoice(store, jobId, marks, marks.length ? (openings ??= sameOpenings(store)) : undefined);
}
// ---- One claim per posting (1.7): an automatic run or a Fill you pressed, never both, under any of its listings.
const FILL_CLAIM = 3 * 60000;
type Claim = {key: string; job_id: string; holder: string; kind: 'run' | 'fill'; until: number};
// Who may have sent it: an armed run keeps its claim past its time, until its submission is resolved.
const ARMED = "EXISTS (SELECT 1 FROM auto_runs r JOIN auto_dispatches d ON d.id=r.dispatch_id WHERE r.id=posting_claims.holder AND d.state IN ('pending','unknown'))";
const heldClaims = (store: Store, now: number) => store.db.prepare(`SELECT * FROM posting_claims WHERE until>? OR ${ARMED}`).all(now) as Claim[];
const releaseClaim = (store: Store, holder: string) => {
  store.db.prepare(`DELETE FROM posting_claims WHERE holder=? AND NOT ${ARMED}`).run(holder);
  return !store.db.prepare('SELECT 1 FROM posting_claims WHERE holder=?').get(holder);
};
// Call it inside an immediate transaction, after formPosting. pages: where a Fill or run is. They can be another job's.
function takeClaim(store: Store, c: {jobId: string; pages?: string[]; holder: string; kind: Claim['kind']; until: number}, now: number, openings: Openings = sameOpenings(store)) {
  const held = heldClaims(store, now), pages = c.pages || [], me = postingOf(store, c.jobId, pages), t = autoTarget(store, c.jobId);
  // The job's own posting, and each page's when it is one: a sign-in page is shared by every job there. A company page
  // for a Greenhouse job and the form in it have different keys, so both are kept.
  const keys = [...new Set([(t.url !== null ? t.key : claimKeyFor(store.job(c.jobId)?.url)) || `job:${c.jobId}`, ...pages.filter(postingPage).flatMap(p => claimKeyFor(p) || [])])];
  const other = held.find(x => x.holder !== c.holder && (keys.includes(x.key) || isCopy(postingOf(store, x.job_id), me, openings)));
  if (other) return {ok: false as const, code: 'already_claimed' as const, why: unresolvedDispatch(store, other.job_id)
    ? 'Auto-apply may have submitted this application: check the employer page or confirmation email first.'
    : other.kind === 'run' ? 'Auto-apply is working on this posting now. Try again when it finishes.' : 'A Fill in another tab has this posting. Try again in a few minutes.'};
  store.db.prepare(`DELETE FROM posting_claims WHERE until<=? AND NOT ${ARMED}`).run(now);
  for (const key of keys) store.db.prepare(`INSERT INTO posting_claims (key,job_id,holder,kind,until) VALUES (?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET job_id=excluded.job_id,until=excluded.until WHERE holder=excluded.holder`).run(key, c.jobId, c.holder, c.kind, c.until);
  return {ok: true as const, until: c.until};
}
// Whether a run still has its claim (it can't take it back once lost), and can add the pages its form is on: asked
// before arming and before the press.
const holdsPosting = (store: Store, run: {id: string; started_at: number}, jobId: string, pages: string[], now: number, openings: Openings) =>
  heldClaims(store, now).some(x => x.holder === run.id && x.job_id === jobId)
  && takeClaim(store, {jobId, pages, holder: run.id, kind: 'run', until: run.started_at + LEASE}, now, openings).ok;
// Every job with an application sent (open: false) or unresolved (open: true), one merged into another included, which
// alreadyApplied (stage.ts) doesn't see. sentCopy: another job among them that is the same posting.
const sentPostings = (store: Store) => (store.db.prepare(`SELECT job_id AS id, 1 AS open FROM auto_dispatches WHERE state IN ('pending','unknown')
  UNION SELECT job_id, 0 FROM job_events WHERE kind='submitted' ORDER BY open DESC`).all() as {id: string; open: number}[])
  .map(s => ({...postingOf(store, s.id), open: !!s.open}));
const sentCopy = (me: Posting, sent: ReturnType<typeof sentPostings>, openings: Openings) => sent.find(s => s.id !== me.id && isCopy(s, me, openings));
const copySay = (c: {open: boolean}) => c.open ? 'another listing of this posting is still awaiting confirmation' : 'another listing of this posting was already submitted';
// Prepare a job (resume draft, form read, Auto-apply queue, company brief) after every APPLY triage ('auto'), or only
// when you ask for that job ('ask': what a fresh start switches to, so drafts stop piling up).
// A new person's Studio reads hundreds of public postings on its first day: a résumé is drafted when they ask for one.
export const autoPrepare = (store: Store): boolean => (setting(store, 'prepare') || (beta() ? 'ask' : 'auto')) === 'auto';
// Applications per company: at most this many in 30 days (submitted, or scheduled/running/trial-filled), 0 = no limit.
// More looks unfocused to a recruiter; "Apply anyway" on a job lets it through.
export const companyCap = (store: Store): number => setting(store, 'company_cap') ?? 2;
// An agency that posts for many employers and never names them isn't one company, so the limit doesn't count it (owner's
// decision). Only Clera: Weekday stays limited, as its jobs are mostly hourly AI-training contracts. Applying to
// the same role twice is still stopped (alreadyApplied).
const NO_LIMIT = new Set(['clera']);
export const capFor = (store: Store, company = ''): number => NO_LIMIT.has(companyKey(company)) ? 0 : companyCap(store);
export const LIMIT_REASON = 'Company limit:';
// The one place a posting's key is worked out, for its claim and its run record.
const claimKeyFor = (url: string | null | undefined) => url ? claimKey(url) : null;
// An approval or choice kept as an event counts only for the posting the job has now (1.13).
const stillCounts = (store: Store, jobId: string, kind: string) =>
  !!store.db.prepare('SELECT 1 FROM job_events WHERE job_id=? AND kind=? AND rowid>?').get(jobId, kind, approvalsSince(store, jobId).row);
const fitOf = (store: Store, jobId: string) => { const p = (store.db.prepare("SELECT json_extract(details_json,'$.priority') p FROM job_events WHERE job_id=? AND kind='triage' ORDER BY created_at DESC LIMIT 1").get(jobId) as any)?.p;
  return Number((/\((\d+)\/100\)/.exec(p || '') || [])[1]) || null; };
export function companyLoad(store: Store, jobId: string, now = Date.now()) {
  const db = store.db, j = store.job(jobId), key = companyKey(j?.company || ''), limit = capFor(store, j?.company);
  const others = store.jobs().filter(o => o.id !== jobId && key && companyKey(o.company) === key).map(o => {
    const sub = db.prepare("SELECT max(created_at) at FROM job_events WHERE job_id=? AND kind='submitted'").get(o.id) as any;
    const q = db.prepare('SELECT state, updated_at FROM auto_apply WHERE job_id=?').get(o.id) as any;
    const state = unresolvedDispatch(store, o.id) ? 'checking receipt' : sub?.at && sub.at >= now - 30 * DAY ? 'submitted' : q && ['scheduled', 'running', 'would_submit'].includes(q.state) ? q.state : null;
    return state ? {jobId: o.id, title: o.title, state, at: sub?.at || q?.updated_at, fit: fitOf(store, o.id)} : null;
  }).filter(Boolean) as {jobId: string; title: string; state: string; at: number; fit: number | null}[];
  const override = stillCounts(store, jobId, 'company_limit_override');
  const fit = fitOf(store, jobId), weaker = others.filter(o => !['submitted', 'checking receipt'].includes(o.state) && fit !== null && o.fit !== null && o.fit < fit);
  return {company: j?.company, limit, others, fit, override, over: limit > 0 && others.length >= limit && !override, betterThan: weaker.map(o => o.jobId)};
}
// Applications per company in 30 days, sent or about to be, for a whole list at once (Today's plan, flow.ts).
export function companyLoads(store: Store, companyOf: (id: string) => string | undefined, now = Date.now()) {
  const load = new Map<string, number>();
  for (const r of store.db.prepare(`SELECT DISTINCT job_id FROM (SELECT job_id FROM job_events WHERE kind='submitted' AND created_at>=? UNION SELECT job_id FROM auto_apply WHERE state IN ('scheduled','running','would_submit'))`).all(now - 30 * DAY) as {job_id: string}[]) {
    const k = companyKey(companyOf(r.job_id) || ''); if (k) load.set(k, (load.get(k) || 0) + 1); }
  return load;
}
const limitReason = (l: ReturnType<typeof companyLoad>) => `${LIMIT_REASON} you have ${l.others.length} ${l.company} application${l.others.length === 1 ? '' : 's'} already (${l.others.map(o => o.title).join('; ')}). Press Apply anyway on this job to send it too.`;
const DAY = 86400000;
// 10–12 hours after you reached out, at a random minute, so applications don't all land at once.
export const dueAfterOutreach = (at: number, rnd = Math.random) => at + 10 * H + Math.floor(rnd() * 2 * H);
const TRIAGE_SKIP = 'The fit check says SKIP: review the job before running it.';
const latestVerdict = (store: Store, jobId: string) => (store.db.prepare(
  "SELECT json_extract(details_json,'$.verdict') verdict FROM job_events WHERE job_id=? AND kind='triage' ORDER BY rowid DESC LIMIT 1"
).get(jobId) as {verdict: string} | undefined)?.verdict;
// Run now and Schedule are explicit choices; an older choice does not override a newer fit check, or a newer posting.
function explicitRun(store: Store, jobId: string) {
  return !!store.db.prepare(`SELECT 1 FROM job_events WHERE job_id=? AND kind='auto_scheduled'
    AND rowid>max(?,coalesce((SELECT max(rowid) FROM job_events WHERE job_id=? AND kind='triage'),0))`).get(jobId, approvalsSince(store, jobId).row, jobId);
}
function outreachAt(store: Store, jobId: string) {
  const key = companyKey(store.job(jobId)?.company || ''), db = store.db;
  const sent = db.prepare(`SELECT max(m.sent_at) at FROM messages m LEFT JOIN contacts c ON c.id=m.contact_id
    WHERE m.direction='out' AND m.state='sent' AND (m.job_id=? OR c.company_key=?)`).get(jobId, key) as {at: number | null};
  const event = (kind: string) => (db.prepare('SELECT max(created_at) at FROM job_events WHERE job_id=? AND kind=?').get(jobId, kind) as {at: number | null}).at || 0;
  const at = Math.max(sent.at || 0, event('reached_out'));
  return at > event('reapply') ? at : 0;
}
function careerHold(job: NonNullable<ReturnType<Store['job']>>, explicit = false) {
  if (explicit) return null; // The owner can still choose an application already in progress.
  const career = careerOf(job);
  if (career.status === 'out') return `Outside your experience range: ${career.evidence}`;
  if (career.status === 'stretch') return `Stretch — review it yourself: ${career.evidence}`;
  return null;
}
function triageHold(store: Store, jobId: string, now: number) {
  const j = store.job(jobId), explicit = explicitRun(store, jobId);
  if (j) { const reason = careerHold(j, explicit); if (reason) return reason; }
  if (explicit) return null;
  const verdict = latestVerdict(store, jobId);
  if (verdict === 'SKIP') return TRIAGE_SKIP;
  // APPLY-WITH-REFERRAL no longer waits for outreach: reaching out is a suggestion.
  return null;
}

// Joins the queue on triage (studio.ts).
// Lane C's send time: today at 6 PM, or tomorrow's once it has passed (the owner's choice).
export function laneSend(now = Date.now()) { const d = new Date(now); d.setHours(18, 0, 0, 0); if (d.getTime() <= now) d.setDate(d.getDate() + 1); return d.getTime(); }
export function enroll(store: Store, jobId: string, verdict: string, now = Date.now(), explicit = false) {
  const j = store.job(jobId); if (!j || !inYourPlaces(j) || careerHold(j, explicit)) return;
  const db = store.db;
  db.transaction(() => {
    const before = db.prepare('SELECT verdict,state,reason FROM auto_apply WHERE job_id=?').get(jobId) as {verdict: string; state: string; reason: string | null} | undefined;
    if (!before) {
      if (/^APPLY/.test(verdict)) db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,?,'waiting_resume',?,?)").run(jobId, verdict, now, now);
      return;
    }
    if (['removed', 'submitted'].includes(before.state) || unresolvedDispatch(store, jobId)) return;
    const changed = before.verdict !== verdict, manual = explicitRun(store, jobId);
    if (changed) db.prepare('UPDATE auto_apply SET verdict=?,updated_at=? WHERE job_id=?').run(verdict, now, jobId);
    let state = before.state, reason = before.reason;
    if (state !== 'running') {
      if (verdict === 'SKIP' && !manual && state !== 'left_for_you') { state = 'left_for_you'; reason = TRIAGE_SKIP; }
      else if (/^APPLY/.test(verdict) && (reason === TRIAGE_SKIP || (verdict === 'APPLY' && state === 'waiting_outreach'))) {
        state = 'waiting_resume'; reason = null;
      }
    }
    if (state !== before.state || reason !== before.reason) set(store, jobId, state, {reason}, now);
    if (changed || state !== before.state) {
      if (!manual && verdict !== 'APPLY') db.prepare('UPDATE auto_packet_reviews SET queued_at=NULL WHERE job_id=?').run(jobId);
      store.event(jobId, 'auto_rule_changed', {from: before.verdict, verdict, state, reason});
    }
  })();
}
// Every path to the queue comes through here, so this is where a job that needs your own choice is kept out of it.
const set = (store: Store, jobId: string, state: string, extra: {due?: number | null; reason?: string | null; lease?: number | null} = {}, now = Date.now()) => {
  if (state === 'scheduled' && needsChoice(store, jobId)) { state = 'left_for_you'; extra = {reason: AGAIN}; }
  return store.db.prepare('UPDATE auto_apply SET state=?, due_at=coalesce(?, due_at), reason=?, lease_until=?, updated_at=? WHERE job_id=?').run(state, extra.due ?? null, extra.reason ?? null, extra.lease ?? null, now, jobId);
};

// A run in Studio's own browser that was cut off before it was armed (its tab went, the browser closed, Studio restarted)
// goes again by itself, twice at most: after 30 seconds, then 2 minutes, from a fresh page with every check anew (7.5,
// 7.7). Nothing else is tried again: a page that didn't load may be a site's refusal, which is respected, and in your
// Chrome a closed tab may be you. An answer from the check before Submit (codes_json) isn't a cut-off either.
const TRY_AGAIN = [30_000, 120_000];
function tryAgain(store: Store, jobId: string, t: number) {
  const run = latestRun(store, jobId), row = store.db.prepare('SELECT attempts FROM auto_apply WHERE job_id=?').get(jobId) as {attempts: number} | undefined;
  if (!run?.ended_at || run.browser !== 'studio' || run.dispatch_id || run.submit !== 'no' || run.codes_json || !row || row.attempts >= TRY_AGAIN.length) return false;
  if (run.detail ? run.detail !== 'tab_lost' : run.code !== 'interrupted') return false;
  releaseClaim(store, run.id);
  store.db.prepare('UPDATE auto_apply SET attempts=attempts+1 WHERE job_id=?').run(jobId);
  set(store, jobId, 'scheduled', {due: t + TRY_AGAIN[row.attempts], reason: `The last run was cut off before Submit, so it runs again by itself (try ${row.attempts + 2} of ${TRY_AGAIN.length + 1}).`}, t);
  return true;
}
// Everything passed except that nothing may be sent right now (an earlier one unconfirmed, today's cap): it waits in the
// queue, where /auto/next holds it until that ends, and no try is used (7.6). The company limit is yours to lift.
function waitsForHold(store: Store, jobId: string, t: number) {
  const run = latestRun(store, jobId);
  if (autoMode(store) !== 'on' || run?.dispatch_id || run?.code !== 'limit_reached' || !['global_hold', 'cap_reached'].includes(run.detail || '')
    || run.codes_json !== '["limit_reached"]' || companyLoad(store, jobId, t).over) return false;
  // Only where /auto/next would hold it, or it would be filled again and again until the pause ends.
  const url = targetOf(store, jobId).url; if (!url || !couldSubmit(url) || inChrome(store, jobId)) return false;
  set(store, jobId, 'scheduled', {due: t, reason: submitPause(store, t)}, t);
  return true;
}

// Moves jobs forward from what is true now (called every worker tick, and before answering the extension).
// A resume dropped because the posting or your facts changed while it was being written is written again, once, for what
// is there now; if that fails too, its row says why (4 jobs waited for a resume nobody was writing, with no reason).
const NOT_WRITTEN = "Its resume wasn't written:";
function writeAgain(store: Store, jobId: string) {
  const t = store.db.prepare("SELECT id, state, input_key, json_extract(last_error_json,'$.message') error FROM tasks WHERE kind='tailor' AND entity_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(jobId) as {id: string; state: string; input_key: string; error: string | null} | undefined;
  if (t?.state !== 'failed') return;
  if (/changed during generation/.test(t.error || '') && !t.input_key.startsWith('again:')) { store.enqueue('tailor', jobId, `again:${t.id}`); return; }
  store.db.prepare('UPDATE auto_apply SET reason=? WHERE job_id=?').run(`${NOT_WRITTEN} ${t.error || 'the writer stopped'} Open the job to write it again.`, jobId);
}
// Held by the company limit, and there is room again (an application passed 30 days or left the queue; or the limit went):
// back in line, the best fit first and only as many as there is room for. Before that, nothing looked again, and 16 jobs
// said "you have 2 applications" with 0 or 1 there.
function roomAgain(store: Store, now: number) {
  const held = (store.db.prepare("SELECT job_id FROM auto_apply WHERE state='left_for_you' AND reason LIKE ?").all(`${LIMIT_REASON}%`) as {job_id: string}[])
    .map(r => ({id: r.job_id, company: store.job(r.job_id)?.company || '', fit: fitOf(store, r.job_id) ?? 0})).sort((a, b) => b.fit - a.fit);
  const load = held.length ? companyLoads(store, id => store.job(id)?.company, now) : new Map<string, number>();
  for (const h of held) {
    const key = companyKey(h.company), cap = capFor(store, h.company), used = load.get(key) || 0;
    // companyLoad also counts an application still waiting for its receipt, however old.
    if (cap && (used >= cap || companyLoad(store, h.id, now).over)) continue;
    set(store, h.id, 'waiting_resume', {reason: null}, now); load.set(key, used + 1);
  }
}
export function autoTick(store: Store, now = Date.now(), rnd = Math.random) {
  const db = store.db, ev = (jobId: string, kind: string) => db.prepare('SELECT created_at FROM job_events WHERE job_id=? AND kind=? ORDER BY created_at DESC LIMIT 1').get(jobId, kind) as {created_at: number} | undefined;
  db.prepare("UPDATE auto_dispatches SET state='unknown',reason='Confirmation did not arrive. Check the employer page or confirmation email.' WHERE state='pending' AND armed_at<=?").run(now - CONFIRMATION_WAIT);
  settleRuns(store, now);
  roomAgain(store, now);
  // Reuse job and packet lookups within this synchronous reconciliation.
  const jobs = new Map<string, ReturnType<Store['job']>>();
  const getJob = (id: string) => {
    if (!jobs.has(id)) jobs.set(id, store.job(id));
    return jobs.get(id);
  };
  const unresolved = new Set((db.prepare("SELECT job_id FROM auto_dispatches WHERE state IN ('pending','unknown')").all() as {job_id: string}[]).map(r => r.job_id));
  const approved = new Set((db.prepare('SELECT DISTINCT job_id FROM artifacts WHERE approved_at IS NOT NULL').all() as {job_id: string}[]).map(r => r.job_id));
  // Strictly your countries: anything else leaves the queue, whatever it waited on.
  for (const r of db.prepare("SELECT job_id FROM auto_apply WHERE state NOT IN ('removed','submitted','running')").all() as {job_id: string}[]) {
    const j = getJob(r.job_id); if (j && !inYourPlaces(j) && !unresolved.has(r.job_id)) set(store, r.job_id, 'removed', {reason: 'outside your countries'}, now);
  }
  // A job you dismissed leaves the queue (one employer's Core Admin waited, dismissed, in "Ready to submit").
  // Already applied (stage.ts): the same posting leaves the queue; the same role under another listing waits for you,
  // unless you ran it yourself after seeing why (twin_ok).
  const sections = inboxSections(store);
  for (const r of db.prepare("SELECT job_id, state FROM auto_apply WHERE state IN ('waiting_resume','waiting_outreach','scheduled','would_submit','left_for_you')").all() as {job_id: string; state: string}[]) {
    if (unresolved.has(r.job_id)) continue;
    if (['not_listed', 'closed_confirmed'].includes(getJob(r.job_id)?.availability || '')) {
      set(store, r.job_id, 'removed', {reason: 'the posting is no longer listed'}, now); continue;
    }
    if (getJob(r.job_id)?.userState === 'dismissed') { set(store, r.job_id, 'removed', {reason: 'you dismissed the job'}, now); continue; }
    // A job whose only link is a LinkedIn ad or a job board (no employer form found) can't be filled: it leaves the
    // queue for Pipeline's Apply yourself list instead of waiting in Ready to fill and failing into Needs you (owner,
    // 72 such jobs). A posting found for it becomes its own job, so only the job's own link puts it back.
    // (It's "left for you" with an "Apply yourself" reason: the convention the resolver already reads, applyYourself.)
    // Already applied, below, says more than this, so it goes first.
    const a = alreadyApplied(store, r.job_id, sections);
    if (!a) {
      const mine = applyYourself(db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(r.job_id) as any);
      const ad = isAd(getJob(r.job_id)?.url), block = ad || mine ? targetOf(store, r.job_id).block : null;
      if (block && ad && !mine && r.state !== 'would_submit') set(store, r.job_id, 'left_for_you', {reason: block}, now);
      else if (!block && mine) set(store, r.job_id, 'waiting_resume', {reason: null}, now);
      continue;
    }
    if (a.how === 'this job') { set(store, r.job_id, sections.get(r.job_id)!.section === 'closed' ? 'removed' : 'submitted', {reason: appliedSay(a)}, now); continue; }
    if (a.how === 'same posting') set(store, r.job_id, 'removed', {reason: appliedSay(a)}, now);
    else if (r.state !== 'left_for_you' && !stillCounts(store, r.job_id, 'twin_ok')) set(store, r.job_id, 'left_for_you', {reason: `${appliedSay(a)}: if this is a different opening, press Run Fill again`}, now);
  }
  const marks = choiceMarks(store);
  for (const r of db.prepare("SELECT * FROM auto_apply WHERE state IN ('waiting_resume','waiting_outreach','scheduled','running')").all() as any[]) {
    if (unresolved.has(r.job_id)) continue;
    if (ev(r.job_id, 'submitted')) { set(store, r.job_id, 'submitted', {reason: 'recorded as submitted'}, now); continue; }
    const status = (db.prepare("SELECT json_extract(details_json,'$.status') s FROM job_events WHERE job_id=? AND kind='status' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(r.job_id) as any)?.s;
    if (['rejected', 'withdrawn', 'archived'].includes(status)) { set(store, r.job_id, 'removed', {reason: `you marked it ${status}`}, now); continue; }
    if (r.state === 'running' && r.lease_until < now && db.prepare('SELECT 1 FROM auto_dispatches WHERE job_id=? AND armed_at>=?').get(r.job_id, r.lease_until - LEASE)) {
      // Armed, then stuck as running: never requeued, however its dispatch ended and whatever else it waits on.
      set(store, r.job_id, 'left_for_you', {reason: 'This run was cleared to press Submit and did not finish. Check the employer page or confirmation email.'}, now);
      continue;
    }
    // Its run already ended, but nobody told the queue (a restart).
    if (r.state === 'running' && r.lease_until >= now && latestRun(store, r.job_id)?.started_at === r.lease_until - LEASE && tryAgain(store, r.job_id, now)) continue;
    const j = getJob(r.job_id);
    const fitHold = j && careerHold(j, explicitRun(store, r.job_id));
    if (fitHold && r.state !== 'running') {
      set(store, r.job_id, 'left_for_you', {reason: fitHold}, now);
      continue;
    }
    if (r.state !== 'running' && needsChoice(store, r.job_id, marks, new Map())) { set(store, r.job_id, 'left_for_you', {reason: AGAIN}, now); continue; }
    if (['scheduled', 'waiting_outreach'].includes(r.state) && !approved.has(r.job_id)) {
      set(store, r.job_id, 'waiting_resume', {reason: 'approve the current resume first'}, now);
      continue;
    }
    if (r.state === 'scheduled') { const block = targetOf(store, r.job_id).block; if (block) { set(store, r.job_id, 'left_for_you', {reason: block}, now); continue; } }
    if (r.state === 'scheduled' && r.due_at <= now) {
      const hold = triageHold(store, r.job_id, now);
      if (hold) { set(store, r.job_id, hold === TRIAGE_SKIP ? 'left_for_you' : 'waiting_outreach', {reason: hold}, now); continue; }
    }
    if (r.state === 'running' && r.lease_until < now) {
      if (!approved.has(r.job_id)) {
        set(store, r.job_id, 'waiting_resume', {reason: 'approve the current resume first'}, now);
        continue;
      }
      db.prepare('UPDATE auto_apply SET attempts=attempts+1 WHERE job_id=?').run(r.job_id);
      if (r.attempts + 1 >= 3) set(store, r.job_id, 'left_for_you', {reason: 'three runs did not finish (Chrome closed or the page stalled)'}, now); else set(store, r.job_id, 'scheduled', {}, now);
      continue;
    }
    // Waiting on its resume with nothing said (124 jobs): the posting restricts AI help, so no draft ever comes and
    // it is yours; or a draft is there for you to approve.
    if (r.state === 'waiting_resume' && (!r.reason || r.reason.startsWith(NOT_WRITTEN)) && !approved.has(r.job_id)) {
      const j = getJob(r.job_id) as {description?: string} | undefined;
      if (j && aiBan(j.description || '')) { set(store, r.job_id, 'left_for_you', {reason: "The posting restricts AI-assisted applications, so Studio won't prepare or send it. Apply yourself if you want it."}, now); continue; }
      if (db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='resume_drafted' LIMIT 1").get(r.job_id))
        db.prepare("UPDATE auto_apply SET reason=? WHERE job_id=? AND state='waiting_resume'").run('Approve its resume draft (Pipeline → Review resumes): Auto-apply waits on it.', r.job_id);
      else writeAgain(store, r.job_id);
    }
    if (r.state === 'waiting_resume' && approved.has(r.job_id)) {
      const manual = explicitRun(store, r.job_id);
      // A lane C job (lanes.ts) goes at the next send time, so it is on the list you veto from until then.
      {
        const load = companyLoad(store, r.job_id, now);
        const due = manual && r.due_at != null ? Math.max(now, r.due_at) : pickCounts(store, r.job_id, 'lane_c') ? laneSend(now) : now;
        if (load.over) set(store, r.job_id, 'left_for_you', {reason: limitReason(load)}, now);
        else set(store, r.job_id, 'scheduled', {due}, now);
      }
      continue;
    }
    if (r.state === 'waiting_outreach') {
      const at = outreachAt(store, r.job_id);
      // Held before that for outreach that is now only a suggestion: back to the queue's normal path.
      if (!at) { set(store, r.job_id, 'waiting_resume', {reason: null}, now); continue; }
      { const l = companyLoad(store, r.job_id, now); set(store, r.job_id, l.over ? 'left_for_you' : 'scheduled', l.over ? {reason: limitReason(l)} : {due: dueAfterOutreach(at, rnd), reason: null}, now); }
    }
  }
  checkSiteHealth(store, now);
}

export const SUPPORT = () => { try { return JSON.parse(readFileSync(resolve('extension/support.json'), 'utf8')); } catch { return {platforms: []}; } };
// A site, for trust: its platform's name in the support table (Ashby, Lever …), else the page's own host.
// One employer's application system, for spacing runs: a hosted board is its host and board name
// (job-boards.greenhouse.io/acme), any other site its host. Different employers on Greenhouse may run at once.
export function runKey(url: string) {
  let u: URL; try { u = new URL(url); } catch { return ''; }
  const board = /(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|smartrecruiters\.com|workable\.com)$/.test(u.hostname) ? u.pathname.split('/')[1] || '' : '';
  return `${u.hostname.replace(/^www\./, '')}${board ? `/${board.toLowerCase()}` : ''}`;
}
export function siteKey(url: string) {
  let host = ''; try { host = new URL(url).hostname; } catch { return ''; }
  return SUPPORT().platforms.find((x: any) => new RegExp(x.host).test(host))?.platform || host;
}
// Sites you trusted for automatic submission after clean submissions (phase 7), kept in app_settings; loaded when the
// routes start and on every change, so testedSite needs no store.
const TRUST = 'trusted_sites', TRUST_AFTER = 3;
let trusted: Record<string, {at: number; clean: number}> = {};
// Sites whose automatic submission you paused (a morning sample you marked wrong, phase 6): nothing submits
// by itself there, built-in Tested sites included, until you resume it under Settings → Auto-apply.
const PAUSED = 'paused_sites';
let paused: Record<string, {at: number; why: string}> = {};
const loadTrust = (store: Store) => { trusted = setting(store, TRUST) || {}; paused = setting(store, PAUSED) || {}; };
export const pausedSites = (store: Store) => Object.entries((setting(store, PAUSED) || {}) as typeof paused).map(([site, p]) => ({site, ...p}));
export function pauseSite(store: Store, site: string, why: string) {
  setSetting(store, PAUSED, {...(setting(store, PAUSED) || {}), [site]: {at: Date.now(), why}}); loadTrust(store);
}
// ---- Site health (reliability plan step 4). Per site and extension version: runs that reached the form, those
// that broke on Studio's side (no form, a changed page, the resume not shown, the wrong form, a field that failed to
// fill) and the rest, clean. An open question you haven't answered is your queue, not a fault, so it counts as clean.
const NOT_A_FILL = new Set(['limit_reached', 'already_applied', 'already_claimed', 'site_paused']);
const BROKE = new Set(['form_not_found', 'page_invalid', 'file_mismatch', 'identity_unknown', 'identity_conflict']);
const HEALTH_FROM = 'health_from', MIN_RUNS = 5;
// By its codes; a run from before every code was kept (048) is told by its words.
const broke = (r: {code: string; reason: string | null; codes_json?: string | null}) => BROKE.has(r.code)
  || (r.codes_json ? (JSON.parse(r.codes_json) as string[]).includes('page_invalid') : /field\(s\) failed to fill/.test(r.reason || ''));
// The site of a run, from its posting key ("greenhouse:acme:123"), named as the support table names it.
export const runSite = (key: string | null, platforms: any[]) => { const p = String(key || '').split(':')[0];
  return platforms.find((x: any) => x.platform.toLowerCase() === p)?.platform || (p === 'url' ? 'Company sites' : p || 'unknown'); };
type Tally = {runs: number; clean: number; broken: number};
const tally = (rs: {code: string; reason: string | null}[]): Tally => { const counted = rs.filter(r => !NOT_A_FILL.has(r.code)), bad = counted.filter(broke).length;
  return {runs: counted.length, clean: counted.length - bad, broken: bad}; };
export function siteHealth(store: Store, now = Date.now()) {
  const from: Record<string, number> = setting(store, HEALTH_FROM) || {};
  const rows = store.db.prepare('SELECT posting_key, ext_version, code, reason, codes_json, started_at FROM auto_runs WHERE code IS NOT NULL AND started_at>=?').all(now - 14 * DAY) as
    {posting_key: string | null; ext_version: string | null; code: string; reason: string | null; started_at: number}[];
  const by = new Map<string, typeof rows>(); const platforms = SUPPORT().platforms; for (const r of rows) { const s = runSite(r.posting_key, platforms); by.set(s, [...(by.get(s) || []), r]); }
  return [...by].map(([site, rs]) => {
    const since = from[site] || 0, week = rs.filter(r => r.started_at >= Math.max(now - 7 * DAY, since)), before = rs.filter(r => r.started_at < now - 7 * DAY && r.started_at >= since);
    const versions = [...new Set(week.map(r => r.ext_version || '?'))].sort().map(v => ({version: v, ...tally(week.filter(r => (r.ext_version || '?') === v))}));
    const codes = Object.entries(week.reduce((c, r) => ({...c, [r.code]: (c[r.code] || 0) + 1}), {} as Record<string, number>)).sort((a, b) => b[1] - a[1]).slice(0, 3);
    return {site, week: tally(week), before: tally(before), versions, submitted: week.filter(r => r.code === 'confirmed' || r.code === 'submit_unknown').length,
      confirmed: week.filter(r => r.code === 'confirmed').length, codes: codes.map(([code, n]) => ({code, n})),
      // What broke most (a field that failed to fill shows as that, whatever the run's code).
      worst: Object.entries(week.filter(r => !NOT_A_FILL.has(r.code) && broke(r)).map(r => BROKE.has(r.code) ? r.code : 'field failed to fill')
        .reduce((c, k) => ({...c, [k]: (c[k] || 0) + 1}), {} as Record<string, number>)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null};
  }).sort((a, b) => b.week.runs - a.week.runs);
}
const share = (t: Tally) => t.runs ? t.clean / t.runs : 1;
// A site that may submit by itself is paused when its clean share this week is half last week's or less (or under half,
// with no week before), over 5+ runs. Resuming it starts the count again from then, so it isn't paused again at once.
export function checkSiteHealth(store: Store, now = Date.now()) {
  for (const h of siteHealth(store, now)) {
    if (!submitsNow().includes(h.site) || h.week.runs < MIN_RUNS) continue;
    const was = h.before.runs >= MIN_RUNS ? share(h.before) : null, is = share(h.week);
    if (was === null ? is < 0.5 : is <= was / 2) pauseSite(store, h.site, `clean fills fell to ${Math.round(100 * is)}% of ${h.week.runs} runs this week`
      + (was === null ? '' : ` (${Math.round(100 * was)}% the week before)`) + `; most often: ${(h.worst || 'none').replace(/_/g, ' ')}`);
  }
}
// ---- Release gate (reliability plan step 3). A new extension version (one that hasn't run on a site where another
// version has) submits nowhere there until it has filled a form on that site cleanly: its first run fills without
// submitting, as Trial does, and waits for you. A version that fills a site worse than the version before it there (broke
// twice or more, and a lower clean share) doesn't submit there. A site's first version ever has nothing to prove against.
// ponytail: compares per site, not per form layout; runs don't record their layout yet.
const GATE_DAYS = 30;
export function versionGate(store: Store, site: string, version: string | null, now = Date.now()): string | null {
  const v = (x: string | null) => x || '?', platforms = SUPPORT().platforms;
  const rows = (store.db.prepare('SELECT posting_key, ext_version, code, reason, codes_json FROM auto_runs WHERE code IS NOT NULL AND started_at>=? ORDER BY started_at')
    .all(now - GATE_DAYS * DAY) as {posting_key: string | null; ext_version: string | null; code: string; reason: string | null}[])
    .filter(r => runSite(r.posting_key, platforms) === site && !NOT_A_FILL.has(r.code));
  const prev = rows.filter(r => v(r.ext_version) !== v(version)).at(-1)?.ext_version;
  if (prev === undefined) return null;
  const mine = tally(rows.filter(r => v(r.ext_version) === v(version))), was = tally(rows.filter(r => v(r.ext_version) === v(prev)));
  if (!mine.clean) return `extension ${v(version)} hasn't filled a ${site} form cleanly yet, so this run fills without submitting and waits for you`;
  return mine.broken >= 2 && share(mine) < share(was)
    ? `extension ${v(version)} fills ${site} worse than ${v(prev)} (${mine.clean} of ${mine.runs} clean, against ${was.clean} of ${was.runs}), so it doesn't submit there` : null;
}
// For Today: each site that may submit by itself where the current extension is held back for filling worse.
export const releaseNotice = (store: Store, now = Date.now()) => submitsNow().map(site => versionGate(store, site, managedExtensionVersion, now))
  .filter(w => w?.includes(' worse than ')).join(' ') || null;
// The paused platform an address falls under, or null. A company page naming a Greenhouse job falls under Greenhouse too.
const pausedSite = (url: string) => [siteKey(url), ...(namesGreenhouse(url) ? ['Greenhouse'] : [])].find(site => paused[site]) ?? null;
const plainHttps = (url: string) => { try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u : null; } catch { return null; } };
// At least one step, and every step there is to do, Tested: a site whose only step is Unsupported (Ashby) is not Tested.
const everyStepTested = (p: any) => { const steps = p ? p.steps.filter((s: any) => s.level !== 'unsupported') : []; return steps.length > 0 && steps.every((s: any) => s.level === 'tested'); };
// Real submission only where the support table says every step of the site is Tested, or you trusted the site.
const builtIn = (url: string) => { const host = plainHttps(url)?.hostname; return !!host && everyStepTested(SUPPORT().platforms.find((x: any) => new RegExp(x.host).test(host))); };
export function testedSite(url: string) {
  const target = plainHttps(url); if (!target || pausedSite(url)) return false;
  if (builtIn(url)) return true;
  // Workday stops at its Review page for you by design, so it is never trusted to submit.
  return !/(^|\.)myworkday(jobs|site)?\.com$/.test(target.hostname) && !!trusted[siteKey(url)];
}
// A company page naming a Greenhouse job (…?gh_jid=<id>) shows Greenhouse's Tested form only if the page says so: the
// link alone proves nothing (1.9). couldSubmit is where Studio's own browser fills and a run gets a clearance to earn
// (as before for these pages: one employer); testedSite, on the form's own address, is what may submit.
const namesGreenhouse = (url: string) => /^\d+$/.test(plainHttps(url)?.searchParams.get('gh_jid') || '');
const couldSubmit = (url: string) => testedSite(url) || (namesGreenhouse(url) && !pausedSite(url));
// The form's own address. With none sent it's never proven (proofFor); the page is only for the words said about it.
const formAddress = (r: {url: string; formUrl?: string}) => r.formUrl || r.url;
// What may submit by itself now (not paused): the platforms Settings offers a Pause button for.
const submitsNow = () => [...new Set([...SUPPORT().platforms.filter(everyStepTested).map((p: any) => p.platform as string), ...Object.keys(trusted)])].filter(s => !paused[s]);

// Clean submissions per site (phase 7, owner's decision 3 earn a suggestion). One counts when you approved what
// Studio would send (its packet), then submitted it yourself (not an automatic dispatch) with the same resume, and no
// answer for that job was saved between the approval and the submission. The approval is read from the submission
// itself (recordSubmission keeps it as `review`), since the packet review is deleted once the job is submitted.
export function siteEvidence(store: Store) {
  type Clean = {jobId: string; company: string; title: string; at: number; url: string};
  const db = store.db, out = new Map<string, {site: string; clean: Clean[]}>();
  for (const r of db.prepare("SELECT job_id, details_json d, created_at at FROM job_events WHERE kind='submitted' AND json_extract(details_json,'$.review') IS NOT NULL ORDER BY created_at").all() as any[]) {
    const d = JSON.parse(r.d), rv = d.review;
    if (d.dispatchId || d.via || (d.pdfSha256 && d.pdfSha256 !== rv.resumeSha256)) continue;
    if (db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='answers_saved' AND created_at BETWEEN ? AND ?").get(r.job_id, rv.approvedAt, r.at)) continue;
    const site = siteKey(rv.url); if (!site) continue;
    const j = store.job(r.job_id), e = out.get(site) || {site, clean: [] as Clean[]};
    e.clean.push({jobId: r.job_id, company: j?.company || '?', title: j?.title || '?', at: r.at, url: rv.url}); out.set(site, e);
  }
  // Also clean: a submission an email or the confirmation page recorded, of a form Studio
  // filled, as filled. Its last Fill before it left nothing required open, no answer for the job was saved or learned
  // from your edits between that Fill and the submission (a day at most), the approved resume went out, and you sent
  // it (not an automatic dispatch, not LinkedIn). 52 of 68 submissions were recorded this way and none counted.
  const counted = new Set([...out.values()].flatMap(e => e.clean.map(c => c.jobId)));
  const lastFill = db.prepare("SELECT details_json d, created_at at FROM job_events WHERE job_id=? AND kind='autofill' AND created_at<=? AND json_extract(details_json,'$.summary.recipe') IS NULL ORDER BY created_at DESC LIMIT 1");
  const changed = db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='answers_saved' AND created_at BETWEEN ? AND ? UNION ALL SELECT 1 FROM learned_edits WHERE job_id=? AND undone_at IS NULL AND created_at BETWEEN ? AND ?");
  for (const r of db.prepare("SELECT job_id, details_json d, created_at at FROM job_events WHERE kind='submitted' AND json_extract(details_json,'$.review') IS NULL AND json_extract(details_json,'$.evidence') IN ('email','confirmation_page') ORDER BY created_at").all() as any[]) {
    const d = JSON.parse(r.d); if (counted.has(r.job_id) || d.dispatchId || d.via || !d.pdfSha256) continue;
    const fill = lastFill.get(r.job_id, r.at) as {d: string; at: number} | undefined; if (!fill || r.at - fill.at > 86400000) continue;
    const f = JSON.parse(fill.d); if (f.summary?.requiredOpen !== 0 || changed.get(r.job_id, fill.at, r.at, r.job_id, fill.at, r.at)) continue;
    const site = siteKey(f.url || ''); if (!site) continue;
    const j = store.job(r.job_id), e = out.get(site) || {site, clean: [] as Clean[]};
    e.clean.push({jobId: r.job_id, company: j?.company || '?', title: j?.title || '?', at: r.at, url: f.url}); out.set(site, e); counted.add(r.job_id);
  }
  return [...out.values()];
}
// What a run can do on a job's site, said before it runs (docs/archive/AUTO-APPLY-AGENTS.md phase 1). A LinkedIn page
// or a board that lists other employers' jobs has no employer form (and Studio never fills LinkedIn), so such a job
// is left for you instead of queued for a run that can only fail. block: why it can't run, or null.
export function siteOf(url: string | null | undefined): {kind: 'tested' | 'workday' | 'partial' | 'unknown' | 'blocked'; say: string; block: string | null} {
  let host = ''; try { host = url ? new URL(url).hostname : ''; } catch {}
  const no = (block: string) => ({kind: 'blocked' as const, say: block, block});
  if (!host) return no('Apply yourself: this job has no link to an application page.');
  if (/(^|\.)linkedin\.com$/i.test(host)) return no("Apply yourself: this is a LinkedIn job page, and Studio never fills LinkedIn. Use the employer's own link if the posting has one.");
  if (AGGREGATOR.test(host)) return no(`Apply yourself: ${host} lists other employers' jobs and has no employer form. Open the employer's own posting from it.`);
  if (testedSite(url!)) return {kind: 'tested', say: 'Tested site: it submits only after you approve what will be sent and every check passes; otherwise it stops and says why.', block: null};
  if (namesGreenhouse(url!)) return {kind: 'partial', say: "This page names a Greenhouse job: it submits by itself only if the page shows Greenhouse's own form for that job and every check passes; otherwise it stops before Submit for you.", block: null};
  if (/(^|\.)myworkday(jobs|site)?\.com$/.test(host)) return {kind: 'workday', say: 'Workday: it signs in (or creates your account, with the emailed code from Gmail), fills each page and stops at Review for you.', block: null};
  if (SUPPORT().platforms.some((x: any) => new RegExp(x.host).test(host))) return {kind: 'partial', say: "This site isn't Tested yet: it signs in or creates your account if the site asks, fills the form and stops before Submit for you.", block: null};
  return {kind: 'unknown', say: `${host} is a site Studio hasn't filled before: it finds the way to the application form (signing in or creating your account if asked), fills it and stops before Submit; if it can't, it says why.`, block: null};
}
// Where an automatic run may go for a job: only its own posting (autoTarget), never a link found by name, title and
// place. Everything that picks, schedules, opens or describes a run asks this. applyUrl is only for showing the saved
// page. With no posting to open, block says why in Pipeline's Apply yourself wording, as for an ad.
export function targetOf(store: Store, jobId: string) {
  const t = autoTarget(store, jobId); if (t.url !== null) return {...siteOf(t.url), url: t.url as string | null, key: t.key as string | null};
  const block = siteOf(store.job(jobId)?.url).block || `Apply yourself: ${t.why}.`;
  return {kind: 'blocked' as const, say: block, block, url: null, key: null};
}
// You moved this job to your own Chrome when a run in Studio's browser stopped (§4.6). It holds until you schedule it again.
const inChrome = (store: Store, jobId: string) => !!(store.db.prepare("SELECT json_extract(details_json,'$.chrome') c FROM job_events WHERE job_id=? AND kind='auto_scheduled' ORDER BY rowid DESC LIMIT 1").get(jobId) as {c: number | null} | undefined)?.c;
const latestStart = (store: Store, jobId: string) => (store.db.prepare("SELECT rowid r FROM job_events WHERE job_id=? AND kind='auto_step' AND json_extract(details_json,'$.start') IS NOT NULL ORDER BY rowid DESC LIMIT 1").get(jobId) as {r: number} | undefined)?.r ?? 0;
// The steps of a job's latest run, and how it ended, in order (phase 2).
export function runSteps(store: Store, jobId: string) {
  return (store.db.prepare("SELECT kind, details_json d, created_at at FROM job_events WHERE job_id=? AND kind IN ('auto_step','auto_apply') AND rowid>=? ORDER BY rowid").all(jobId, latestStart(store, jobId)) as {kind: string; d: string; at: number}[])
    .map(r => { const d = JSON.parse(r.d); return r.kind === 'auto_step' ? {at: r.at, text: d.text as string} : {at: r.at, text: `Ended: ${String(d.outcome).replace(/_/g, ' ')}${d.reason ? `: ${d.reason}` : ''}`, end: d.outcome as string}; });
}
const DAYS_AHEAD = 30;
const dispatchesToday = (store: Store, now: number, confirmedOnly = false) => {
  const d = new Date(now); d.setHours(0, 0, 0, 0);
  return (store.db.prepare(`SELECT count(*) n FROM auto_dispatches WHERE armed_at>=? AND state ${confirmedOnly ? "='confirmed'" : "<>'aborted'"}`).get(d.getTime()) as {n: number}).n;
};
const unresolved = (store: Store, but = '') => store.db.prepare("SELECT 1 FROM auto_dispatches WHERE state IN ('pending','unknown') AND job_id<>? LIMIT 1").get(but);
// Why nothing may be submitted by itself right now, in words for you, or null (audit: this pause was silent, so
// jobs looked scheduled for a time long past and Settings said On while nothing could go out).
export function submitPause(store: Store, now = Date.now()): string | null {
  const d = store.db.prepare("SELECT job_id FROM auto_dispatches WHERE state IN ('pending','unknown') ORDER BY armed_at LIMIT 1").get() as {job_id: string} | undefined;
  if (d) { const j = store.job(d.job_id);
    return `Automatic submission is paused until you check whether ${j ? `${j.company} – ${j.title}` : 'an earlier application'} was sent: open it and use Review & submit.`; }
  return dispatchesToday(store, now) >= autoCap(store) ? `Today's cap of ${autoCap(store)} automatic submissions is reached; it starts again tomorrow.` : null;
}
const jobVersion = (store: Store, jobId: string) =>
  store.db.prepare('SELECT id,version_number AS number FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(jobId) as DispatchPacket['jobVersion'] | undefined;
export const resumeHash = (store: Store, jobId: string) =>
  (store.db.prepare('SELECT pdf_sha256 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL ORDER BY approved_at DESC,rowid DESC LIMIT 1').get(jobId) as {pdf_sha256: string} | undefined)?.pdf_sha256;
type Review = {id: string; url: string; fingerprint: string; packet_json: string; observed_at: number; approved_at: number | null; queued_at: number | null};
const packetReview = (store: Store, jobId: string) =>
  store.db.prepare('SELECT * FROM auto_packet_reviews WHERE job_id=?').get(jobId) as Review | undefined;
const packetStale = (store: Store, jobId: string, packet: DispatchPacket) =>
  jobVersion(store, jobId)?.id !== packet.jobVersion.id || resumeHash(store, jobId) !== packet.resumeSha256 ||
  (!!packet.coverPdfSha256 && approvedCover(store, jobId)?.pdfSha !== packet.coverPdfSha256);

export function packetReviewStatus(store: Store, jobId: string) {
  const review = packetReview(store, jobId);
  return review ? {approved: review.approved_at !== null, stale: packetStale(store, jobId, JSON.parse(review.packet_json))} : null;
}

// The readiness check, on the server, right before Submit. Every reason it refuses is shown to you, and each has its
// code from where it is found (no code is worked out from the words). armed: the same checks again just before the press
// (/press), on what was cleared, whose grant is used and whose own dispatch is pending.
const CLEARED = 15_000, CODE_STEP = 5 * 60_000;
type Ready = {runId?: string; contract?: number; formUrl?: string; frameUrl?: string; fresh?: boolean;
  grant?: string; attempt: string; formKey: string; requiredOpen: number; needsYou: number; failed: number; captcha: boolean;
  invalid?: string[]; // names of filled fields the page marks invalid
  fields: {id: string; label: string; value: string; options?: string[]}[]; url: string; uploadsVerified: boolean};
function readiness(store: Store, jobId: string, r: Ready, now: number, reviewKey: () => string, armed?: Dispatch) {
  // page is the tab's own address. From here on, url is the document holding the form, which is what proves the job: what gets checked, reviewed and recorded.
  const page = r.url, pages = [...new Set([page, formAddress(r)])]; r = {...r, url: formAddress(r)};
  const db = store.db, why: string[] = [], j = store.job(jobId), codes = new Map<string, RunCode>(), details = new Map<string, Detail>();
  const mode = autoMode(store), delivery: string[] = [];
  const no = (list: string[], code: RunCode, text: string, detail?: Detail) => { codes.set(text, code); if (detail) details.set(text, detail); list.push(text); };
  // The main code is the first that isn't "other". The run keeps it, for a report that names none.
  const refuse = <T extends object>(reasons: string[], more: T = {} as T) => {
    const all: RunCode[] = reasons.map(x => codes.get(x) || 'other'), code: RunCode = all.find(c => c !== 'other') || 'other';
    // The run's code keeps the checks' own order (pause and Trial come first there); what you read lists the reason to
    // act on first, trial mode and the like after (rules.ts).
    const said = ordered(reasons);
    const detail = reasons.filter(x => codes.get(x) === code).map(x => details.get(x)).find(Boolean) ?? null;
    if (record) db.prepare('UPDATE auto_runs SET code=?,detail=?,codes_json=?,reason=? WHERE id=? AND ended_at IS NULL')
      .run(code, detail, JSON.stringify([...new Set(said.map(x => codes.get(x) || 'other'))]), said.join('; ').slice(0, 500), record.id);
    return {ok: false, why: said, code, detail, codes: said.map(x => codes.get(x) || 'other'), ...more};
  };
  const last = latestRun(store, jobId), record = last && !last.ended_at && (!r.runId || r.runId === last.id) ? last : undefined;
  markStage(store, record, 'checked', now);
  if (heldRun(store, jobId)) no(why, 'already_applied', TWICE);
  if (mode !== 'on') no(delivery, mode === 'off' ? 'interrupted' : 'trial', mode === 'off' ? 'auto-apply is paused' : 'auto-apply is in trial mode');
  const hold = triageHold(store, jobId, now); if (hold) no(delivery, 'other', hold);
  const g = r.grant ? db.prepare('SELECT * FROM auto_grants WHERE token=? AND job_id=?').get(r.grant, jobId) as any : null;
  const run = db.prepare("SELECT lease_until FROM auto_apply WHERE job_id=? AND state='running' AND lease_until>?").get(jobId, now) as {lease_until: number} | undefined;
  if (!inChrome(store, jobId) && (!run || !g || g.used_at !== (armed ? armed.armed_at : null) || g.expires_at !== run.lease_until)) no(delivery, 'other', "this run wasn't cleared to press Submit");
  // An older extension presses without the second check (/press), so it is never armed. It can still fill and be reviewed.
  if (r.contract !== 2 || !r.runId) no(delivery, 'other', "reload the extension: this version can't make the last check before Submit");
  if (r.runId && !record) no(delivery, 'interrupted', 'this run has already ended (its time ran out, or Studio restarted): run it again');
  if (inChrome(store, jobId)) no(delivery, 'site_untrusted', 'you moved this one to your Chrome, so you press Submit there');
  // Not Tested: what it would send is still shown for your approval (phase 7); you then submit it yourself on the
  // page, and three such clean submissions let you trust the site.
  const stopped = pausedSite(r.url), because = stopped ? `automatic submission on ${stopped} is paused, so ` : '';
  // A new extension version proves itself on each site first (versionGate).
  const gate = record && versionGate(store, runSite(record.posting_key, SUPPORT().platforms), record.ext_version, now); if (gate) no(delivery, 'trial', gate);
  if (!testedSite(r.url)) no(delivery, stopped ? 'site_paused' : 'site_untrusted', `${because}this site isn't Tested for automatic submission: approve what will be sent, then open the employer page in your Chrome, press Fill and submit it yourself (it counts toward trusting the site)`);
  // The document holding the form must be this posting's own form page, freshly loaded; the page around it must not be
  // another posting's; and a run stays with the posting it started on. Anything missing isn't proven.
  const target = targetOf(store, jobId), proof = proofFor(store, {jobId, url: page, formUrl: r.formUrl, frameUrl: r.frameUrl, fresh: r.fresh});
  const otherForm = [page, r.url].some(x => compareOwn(j, x) === 'different') || comparePosting(page, r.url) === 'different';
  if (otherForm) { const u = [page, r.url].map(url => unproven(store, {jobId, url})).find(x => x.code === 'identity_conflict');
    no(why, 'identity_conflict', u?.why || "the form on this page is for a different posting from this job's own"); }
  else if (!proof) { const u = unproven(store, {jobId, url: r.url}); no(why, u.code, u.why); }
  else if (record && record.posting_key !== target.key) no(why, 'identity_conflict', "this job's posting changed during the run: run it again");
  const version = jobVersion(store, jobId);
  const entry = db.prepare("SELECT details_json,created_at FROM job_events WHERE job_id=? AND kind='autofill' AND json_extract(details_json,'$.attempt')=?").get(jobId, r.attempt) as {details_json: string; created_at: number} | undefined;
  const fill = entry && JSON.parse(entry.details_json);
  const currentFill = run && entry && entry.created_at >= run.lease_until - LEASE && fill?.url && samePosting(r.url, fill.url);
  if (!currentFill || !version || fill.jobVersionId !== version.id)
    no(why, run ? 'page_invalid' : 'interrupted', 'the posting or form changed since Fill. Scan it again');
  // Exactly the fields that Fill saw when it finished (fill-log summary.scan): none missing, added or reworded, and never
  // an empty form. Only a contract 2 extension is asked for the list, and without one it's never armed.
  if (r.contract === 2) {
    const named = (list: {id?: unknown; label?: unknown}[]) => JSON.stringify(list.map(x => JSON.stringify([String(x?.id), String(x?.label)])).sort());
    const scan = fill?.summary?.scan;
    if (!Array.isArray(scan)) no(delivery, 'other', "reload the extension: its Fill doesn't record which fields the form has");
    else if (!r.fields.length || named(scan) !== named(r.fields)) no(why, 'page_invalid', "the form's fields aren't the ones this Fill recorded. Fill it again");
  }
  if (j && (j.availability === 'closed_confirmed' || j.availability === 'not_listed' || j.userState === 'dismissed' || aiBan(j.description))) no(why, 'other', 'the posting is closed, dismissed, or restricts AI use', ['closed_confirmed', 'not_listed'].includes(j.availability) ? 'posting_closed' : undefined);
  const already = alreadyApplied(store, jobId);
  if (already && already.how !== 'same role') no(why, 'already_applied', appliedSay(already));
  const openings = sameOpenings(store), copy = sentCopy(postingOf(store, jobId, pages), sentPostings(store), openings);
  if (copy && !(already && already.how !== 'same role')) no(why, 'already_applied', copySay(copy));
  if (record && !holdsPosting(store, record, jobId, pages, now, openings)) no(delivery, 'already_claimed', 'this run no longer has the posting to itself');
  const status = (db.prepare("SELECT json_extract(details_json,'$.status') status FROM job_events WHERE job_id=? AND kind='status' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(jobId) as any)?.status;
  if (['rejected', 'withdrawn', 'archived', 'offer', 'interviewing'].includes(status)) no(why, 'other', 'the job already has a hiring outcome or is closed');
  const pending = unresolvedDispatch(store, jobId);
  if (armed ? pending?.id !== armed.id || pending.state !== 'pending' : pending) no(why, 'already_applied', 'this application is still awaiting confirmation');
  else if (unresolved(store, jobId)) no(delivery, 'limit_reached', 'an automatic submission is still awaiting confirmation', 'global_hold');
  if (dispatchesToday(store, now) - (armed ? 1 : 0) >= autoCap(store)) no(delivery, 'limit_reached', `today's cap of ${autoCap(store)} automatic submissions is reached`, 'cap_reached');
  const resume = resumeHash(store, jobId);
  if (!r.uploadsVerified || !resume || resume !== fill?.uploadedSha) no(why, 'file_mismatch', "the form doesn't show your approved resume attached", 'upload_unverified');
  // A resume approved before that may list volunteer work without saying so: it never goes out by itself.
  const unlabeled = unlabeledVolunteer(resumeTex(store, jobId) || '');
  if (unlabeled) no(why, 'approval_missing', `the approved resume doesn't say ${unlabeled} is volunteer work: write a new draft and approve it`);
  if (fill?.summary?.coverAttached && (!fill.coverPdfSha256 || approvedCover(store, jobId)?.pdfSha !== fill.coverPdfSha256)) no(why, 'file_mismatch', 'the attached cover letter is not the currently approved version');
  if (r.requiredOpen) no(why, 'question_open', `${r.requiredOpen} required question${r.requiredOpen === 1 ? ' is' : 's are'} still empty`);
  if (r.needsYou) no(why, 'question_open', `${r.needsYou} question${r.needsYou === 1 ? ' needs' : 's need'} your answer`);
  if (r.failed) no(why, 'page_invalid', `${r.failed} field(s) failed to fill${r.invalid?.length ? ` (the page marks ${r.invalid.map(x => `"${x}"`).join(', ')} invalid)` : ''}`);
  if (r.captcha) no(why, 'wall', 'the page shows a CAPTCHA', 'captcha');
  // A sensitive answer counts as approved when you saved exactly it for this job's form, or allowed it for auto-apply.
  const answers = r.fields.map(({options, ...s}) => {
    const held = heldReason(store, jobId, {...s, options}); if (held) no(why, held.code, held.text);
    return sensitiveQuestion({...s, options}) && s.value ? {...s, value: null} : s;
  });
  if (new Set(r.fields.map(f => f.id)).size !== r.fields.length) no(why, 'page_invalid', 'the form has ambiguous field identifiers');
  if (db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId)) no(why, 'already_applied', 'already recorded as submitted');
  const load = companyLoad(store, jobId, now); if (load.over) no(delivery, 'limit_reached', limitReason(load));
  if (why.length || !version || !resume || mode === 'off') {
    if (why.length && currentFill && !pending && proof && !otherForm)
      db.prepare('DELETE FROM auto_packet_reviews WHERE job_id=?').run(jobId);
    return refuse([...why, ...delivery]);
  }
  const packet: DispatchPacket = {jobVersion: version, resumeSha256: resume, coverPdfSha256: fill.coverPdfSha256 ?? null, attempt: r.attempt,
    answers: answers.map(({id, label, value}) => ({id, label, value})), // not the options the page sent for the check
    resumeFile: typeof fill.summary?.resumeFile === 'string' ? fill.summary.resumeFile.slice(0, 255) : null,
    coverFile: typeof fill.summary?.coverFile === 'string' ? fill.summary.coverFile.slice(0, 255) : null};
  // Not for a lane C job whose posting changed and no longer fits: the rule picked it, so it needs your OK.
  const unfit = !!j && !relevantJob(j) && pickCounts(store, jobId, 'lane_c');
  const standing = !g?.review_id && autoStanding(store) && testedSite(r.url) && !unfit;
  if (armed) {
    const cleared = JSON.parse(armed.packet_json!) as DispatchPacket & {standing?: boolean};
    if (packetStale(store, jobId, cleared)) no(delivery, 'page_invalid', 'the posting, resume or cover letter changed after the check');
    if (cleared.standing && !standing) no(delivery, 'approval_missing', 'your standing approval no longer covers it');
    if (!record || record.settings_version !== settingsVersion(store)) no(delivery, 'interrupted', 'an Auto-apply setting changed after the check: it needs a new one');
    return delivery.length ? refuse(delivery) : {ok: true, why};
  }
  // Key the digest so masked values cannot be guessed from a database export.
  const fingerprint = createHmac('sha256', reviewKey()).update(JSON.stringify([
    r.url, r.formKey, version.id, packet.resumeSha256, packet.coverPdfSha256, packet.resumeFile, packet.coverFile,
    r.fields.map(f => [f.id, f.label, f.value])
  ])).digest('hex');
  const previous = packetReview(store, jobId);
  const matches = previous?.fingerprint === fingerprint;
  const reviewed = matches && previous.approved_at !== null && (!g?.review_id ||
    (g.review_id === previous.id && previous.queued_at !== null));
  if (!matches) {
    db.prepare(`INSERT INTO auto_packet_reviews (job_id,id,url,fingerprint,packet_json,observed_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(job_id) DO UPDATE SET id=excluded.id,url=excluded.url,fingerprint=excluded.fingerprint,
      packet_json=excluded.packet_json,observed_at=excluded.observed_at,approved_at=NULL,queued_at=NULL`)
      .run(jobId, id(), r.url, fingerprint, JSON.stringify(packet), now);
  }
  // Your standing approval stands in for approving and queuing this packet, on a Tested site only; every check above ran.
  const approved = standing || reviewed;
  if (!approved && unfit) no(delivery, 'approval_missing', 'it was picked by rule and no longer fits your filter');
  if (!approved) no(delivery, 'approval_missing', previous ? 'the packet changed or needs approval. Review it in Studio' : 'review and approve this packet in Studio');
  const queued = standing || (approved && previous!.queued_at !== null);
  if (approved && !queued) no(delivery, 'approval_missing', 'queue this approved packet in Studio to submit it');
  if (delivery.length || (!previous && !standing)) return refuse(delivery, {reviewAvailable: true, approved, queued});
  const dispatchId = id(), current = packetReview(store, jobId)!;
  const approvedPacket = {...packet, reviewId: current.id, approvedAt: standing ? now : current.approved_at, queuedAt: standing ? now : current.queued_at, ...(standing ? {standing: true} : {})};
  db.prepare("INSERT INTO auto_dispatches (id,job_id,fill_attempt,url,packet_json,state,armed_at) VALUES (?,?,?,?,?,'pending',?)")
    .run(dispatchId, jobId, r.attempt, r.url, JSON.stringify(approvedPacket), now);
  if (record) db.prepare('UPDATE auto_runs SET dispatch_id=?,settings_version=?,code=NULL,detail=NULL,codes_json=NULL,reason=NULL WHERE id=?').run(dispatchId, settingsVersion(store), record.id);
  markStage(store, record, 'cleared', now);
  db.prepare('UPDATE auto_grants SET used_at=? WHERE token=?').run(now, r.grant!);
  db.prepare('UPDATE auto_packet_reviews SET approved_at=NULL,queued_at=NULL WHERE job_id=?').run(jobId);
  store.event(jobId, 'auto_armed', {dispatchId}); // from here only your own choice queues this job again (needsChoice)
  return {ok: true, why, dispatchId, expiresAt: now + CLEARED};
}

// Every route that records your own choice. The extension runs applications and never chooses, so a call with its origin
// is refused here for the whole server. It isn't for what the panel really sends: answers you type in it (PUT
// …/answers, /extension/answers), a confirmation page (below), and its own run, claim and path routes.
export const OWNER_ONLY = ['/jobs/:id/auto', '/jobs/:id/auto/packet', '/jobs/:id/auto/not-submitted', '/jobs/:id/company-limit', '/jobs/:id/reapply',
  '/jobs/:id/status', '/jobs/:id/submitted/undo', '/jobs/:id/user-state', '/jobs/:id/answers/conflict-ok', '/jobs/:id/resume/link', '/jobs/:id/cover/approve',
  '/auto/settings', '/auto/trust/:site', '/auto/answers', '/answers', '/answers/:key', '/needs/answer', '/flip/:id/approve', '/flip/:id/forget/:approvalId', '/resumes/batch', '/resumes/batch/:id/retry', '/samples/:id', '/lanes',
  '/deck/:jobId', '/prepare', '/letter-bank', '/letter-bank/approve', '/messages/:id/approve-send', '/sending', '/navigate/memory/:host',
  '/mail-receipts/:id/answer', '/mail-receipts/:id/suggestion', '/mail-receipts/mode', '/followups/looked-over', '/mail-receipts/:id/settle', '/imports/failed'].map(r => `/api/v1${r}`);
const ownerOnly = new Set(OWNER_ONLY);
export function autoRoutes(app: FastifyInstance, store: Store, now = () => Date.now(), reviewKey = extensionToken, get: Parameters<typeof formPosting>[1] = u => safeFetch(u)) {
  const db = store.db;
  app.addHook('preValidation', async req => {
    if (['GET', 'HEAD'].includes(req.method) || !/^chrome-extension:/i.test(String(req.headers.origin || ''))) return;
    const route = req.routeOptions.url || '';
    if (ownerOnly.has(route)) fail('Only you can choose this, in the dashboard.', 403);
    if (route === '/api/v1/jobs/:id/submitted' && (req.body as any)?.evidence !== 'confirmation_page') fail('The extension records only a confirmation page it read.', 403);
  });
  // A SmartRecruiters one-click form is compared and claimed as its posting, so it is looked up before anything that
  // can't wait (only that form is fetched, and once). A lookup that failed or was refused isn't tried again for an hour.
  const failed = new Map<string, number>();
  const lookUp = async (...urls: (string | null | undefined)[]) => { for (const u of urls) if (u && !(Date.now() - (failed.get(u) ?? 0) < H))
    await formPosting(u, get).catch(() => failed.set(u, Date.now())); };
  const fromExtension = (req: any) => { if (!String(req.headers.origin || '').startsWith('chrome-extension://')) fail('Only the paired extension runs auto-apply.', 403); };
  const job = (jobId: string) => store.job(jobId) || fail('Job not found.', 404);

  loadTrust(store);
  // Trust per site (phase 7): clean submissions so far, and whether automatic Submit may happen there.
  app.get('/api/v1/auto/trust', async () => {
    const ev = siteEvidence(store);
    const sites = ev.map(e => { const builtInTested = builtIn(e.clean[0].url);
      return {site: e.site, clean: e.clean, builtIn: builtInTested, trusted: trusted[e.site] || null,
        suggest: !builtInTested && !trusted[e.site] && e.clean.length >= TRUST_AFTER && e.site !== 'Workday'}; });
    for (const [site, t] of Object.entries(trusted)) if (!ev.some(e => e.site === site)) sites.push({site, clean: [], builtIn: false, trusted: t, suggest: false});
    return {need: TRUST_AFTER, sites, submits: submitsNow(), paused: Object.entries(paused).map(([site, p]) => ({site, ...p})), health: siteHealth(store, now())};
  });
  app.post('/api/v1/auto/trust/:site', {schema: {body: {type: 'object', additionalProperties: false, required: ['action'], properties: {action: {enum: ['trust', 'untrust', 'resume', 'pause']}}}}}, async req => {
    if (String(req.headers.origin || '').startsWith('chrome-extension://')) fail('Decide this in the dashboard.', 403);
    const site = decodeURIComponent((req.params as any).site), all = {...(setting(store, TRUST) || {})};
    if ((req.body as any).action === 'resume') { const p = {...(setting(store, PAUSED) || {})}; delete p[site]; setSetting(store, PAUSED, p);
      setSetting(store, HEALTH_FROM, {...(setting(store, HEALTH_FROM) || {}), [site]: now()}); loadTrust(store); return {ok: true}; } // health counts afresh
    // Any platform, built-in ones too. It stops a Submit that was cleared but not pressed yet; nothing sent changes.
    if ((req.body as any).action === 'pause') { pauseSite(store, site, 'you paused it'); return {ok: true}; }
    if ((req.body as any).action === 'trust') {
      const e = siteEvidence(store).find(x => x.site === site);
      if (site === 'Workday') fail('Workday stops at its Review page for you by design.', 409);
      if (!e || e.clean.length < TRUST_AFTER) fail(`${site} has ${e?.clean.length || 0} clean submission(s); ${TRUST_AFTER} are needed.`, 409);
      all[site] = {at: now(), clean: e!.clean.length};
    } else delete all[site];
    setSetting(store, TRUST, all); loadTrust(store);
    return {ok: true};
  });
  app.get('/api/v1/auto', async () => { autoTick(store, now());
    const mode = autoMode(store);
    const approved = new Set((db.prepare('SELECT DISTINCT job_id FROM artifacts WHERE approved_at IS NOT NULL').all() as {job_id: string}[]).map(x => x.job_id));
    return {mode, submitPaused: mode === 'on' ? submitPause(store, now()) : null, cap: autoCap(store), standing: autoStanding(store), companyCap: companyCap(store), prepare: autoPrepare(store) ? 'auto' : 'ask', runner: autoRunner(store), runnerWindow: autoRunnerWindow(store), today: dispatchesToday(store, now(), true),
      queue: (db.prepare("SELECT * FROM auto_apply a WHERE state<>'removed' OR EXISTS (SELECT 1 FROM auto_dispatches d WHERE d.job_id=a.job_id AND d.state IN ('pending','unknown')) ORDER BY coalesce(due_at, updated_at)").all() as any[]).map(r => {
        const j = store.job(r.job_id), pending = unresolvedDispatch(store, r.job_id), target = targetOf(store, r.job_id);
        const review = pending ? null : packetReview(store, r.job_id);
        const packet = review && ['would_submit', 'left_for_you'].includes(r.state) ? {
          approved: review.approved_at !== null, stale: packetStale(store, r.job_id, JSON.parse(review.packet_json)),
        } : null;
        const state = pending ? dispatchStatus(pending).state : r.state;
        return {...r, ...(pending ? dispatchStatus(pending) : {}), packetQueued: review?.queued_at != null, packetReview: packet,
          actions: runControls({state, mode, blocked: target.block, resumeApproved: approved.has(r.job_id), packet}),
          company: j?.company, title: j?.title, dismissed: j?.userState === 'dismissed',
          // url is the page to look at; tested and blocked are about what a run may open.
          url: pending?.url || applyUrl(store, r.job_id), tested: target.kind === 'tested', blocked: target.block, shot: existsSync(shotFile(r.job_id))}; }),
      answers: db.prepare('SELECT * FROM auto_answers ORDER BY question_text').all()};
  });
  // off = the stop switch (nothing runs); trial = everything but Submit; on = Submit when every check passes.
  app.put('/api/v1/auto/settings', {schema: {body: {type: 'object', additionalProperties: false, properties: {mode: {enum: ['off', 'trial', 'on']}, prepare: {enum: ['auto', 'ask']}, runner: {enum: ['chrome', 'studio']}, runnerWindow: {type: 'boolean'}, standing: {type: 'boolean'}, cap: {type: 'integer', minimum: 0, maximum: 60}, companyCap: {type: 'integer', minimum: 0, maximum: 10}}}}}, async req => {
    const b = req.body as any;
    if (beta() && (b.mode === 'on' || b.standing)) fail(NOT_YET, 403);
    db.transaction(() => {
      if (b.mode && b.mode !== autoMode(store)) {
        setSetting(store, 'auto_mode', b.mode);
        db.prepare('DELETE FROM auto_grants WHERE used_at IS NULL').run();
        if (b.mode !== 'on') {
          db.prepare(`UPDATE auto_apply SET state='would_submit',due_at=NULL,reason=NULL,updated_at=? WHERE state='scheduled'
            AND job_id IN (SELECT job_id FROM auto_packet_reviews WHERE queued_at IS NOT NULL)`).run(now());
          db.prepare('UPDATE auto_packet_reviews SET queued_at=NULL WHERE queued_at IS NOT NULL').run();
        }
      }
      if (b.prepare) setSetting(store, 'prepare', b.prepare);
      if (b.runner) setSetting(store, 'auto_runner', b.runner);
      if (b.runnerWindow !== undefined) setSetting(store, 'auto_runner_window', b.runnerWindow);
      if (b.cap !== undefined) setSetting(store, 'auto_cap', b.cap);
      if (b.standing !== undefined) setSetting(store, 'auto_standing', b.standing);
      if (b.companyCap !== undefined) setSetting(store, 'company_cap', b.companyCap);
    })();
    return {mode: autoMode(store), cap: autoCap(store), companyCap: companyCap(store)};
  });
  // The company limit for one job: what counts, whether it's over, and the choices (Apply anyway, or swap for a
  // weaker-fitting one that hasn't been sent yet).
  app.get('/api/v1/jobs/:id/company-limit', async req => { job((req.params as any).id); return companyLoad(store, (req.params as any).id, now()); });
  app.post('/api/v1/jobs/:id/company-limit', {schema: {body: {type: 'object', additionalProperties: false, required: ['action'], properties: {action: {enum: ['override', 'swap']}, otherId: {type: 'string', maxLength: 64}}}}}, async req => {
    const jobId = (req.params as any).id, b = req.body as any, j = job(jobId), t = now();
    if (b.action === 'swap') { const l = companyLoad(store, jobId, t);
      if (!b.otherId || !l.betterThan.includes(b.otherId)) fail('Only a weaker-fitting job that has not been sent can be swapped out.', 409);
      set(store, b.otherId, 'removed', {reason: `swapped for ${j.title} (a better fit at ${j.company})`}, t); }
    else store.event(jobId, 'company_limit_override', {});
    const r = db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(jobId) as any;
    if (r?.state === 'left_for_you' && String(r.reason || '').startsWith(LIMIT_REASON)) set(store, jobId, 'waiting_resume', {reason: null}, t);
    autoTick(store, t);
    return companyLoad(store, jobId, t);
  });
  app.post('/api/v1/jobs/:id/auto', {schema: {body: {type: 'object', additionalProperties: false, required: ['action'], properties: {action: {enum: ['add', 'reached_out', 'remove', 'retry', 'schedule']}, approvalId: {type: 'string', pattern: '^[0-9a-f]{64}$'}, at: {type: 'integer', minimum: 0}, chrome: {type: 'boolean'}}}}}, async req => {
    const jobId = (req.params as any).id, a = (req.body as any).action; job(jobId);
    const chrome = a === 'retry' && (req.body as {chrome?: boolean}).chrome === true;
    const approvalId = a === 'schedule' ? (req.body as {approvalId?: string}).approvalId : undefined;
    if (approvalId && db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='auto_scheduled' AND json_extract(details_json,'$.approvalId')=?").get(jobId, approvalId))
      return db.prepare('SELECT * FROM auto_apply WHERE job_id=?').get(jobId) || {};
    if (['retry', 'schedule'].includes(a)) { const block = targetOf(store, jobId).block; if (block) fail(block, 409); }
    if (['retry','remove'].includes(a) && unresolvedDispatch(store, jobId)) fail('Check the employer receipt before running this application again or removing it.', 409);
    if (a === 'add') enroll(store, jobId, 'APPLY-WITH-REFERRAL', now());
    else if (a === 'reached_out') { store.event(jobId, 'reached_out', {}); enroll(store, jobId, 'APPLY-WITH-REFERRAL', now()); }
    else if (a === 'remove') db.transaction(() => {
      set(store, jobId, 'removed', {reason: 'you took it out'}, now());
      db.prepare('DELETE FROM auto_packet_reviews WHERE job_id=?').run(jobId);
    })();
    else if (a === 'retry') { const already = alreadyApplied(store, jobId);
      if (already && already.how !== 'same role') fail(`Not again: ${appliedSay(already)}.`, 409);
      if (already) store.event(jobId, 'twin_ok', {twin: already.id}); // you chose it, knowing
      store.event(jobId, 'auto_scheduled', {at: now(), ...(chrome ? {chrome: true} : {})}); retryAuto(store, jobId, now()); } // your choice first: the queue checks for it
    // Schedule (or Run now, with no time): you chose this job and this time, so it doesn't wait for outreach or the
    // 10–12 hours; every rule before Submit is the same. Your approved packet stays approved.
    else if (a === 'schedule') {
      const t = now(), at = Math.max(t, (req.body as any).at ?? t);
      if (autoMode(store) === 'off') fail('Auto-apply is Off: turn it on under Settings → Auto-apply first.', 409);
      if (!resumeHash(store, jobId)) fail('Approve the resume first: Auto-apply attaches the approved one.', 409);
      const already = alreadyApplied(store, jobId);
      if (already && already.how !== 'same role') fail(`Not again: ${appliedSay(already)}.`, 409);
      if (already) store.event(jobId, 'twin_ok', {twin: already.id}); // you chose it, knowing
      if (unresolvedDispatch(store, jobId)) fail('Check the employer receipt before running this application again.', 409);
      if (at > t + DAYS_AHEAD * DAY) fail(`Pick a time within ${DAYS_AHEAD} days.`);
      db.transaction(() => {
        enroll(store, jobId, 'APPLY', t, true);
        db.prepare('UPDATE auto_apply SET attempts=0 WHERE job_id=?').run(jobId);
        store.event(jobId, 'auto_scheduled', {at, ...(approvalId ? {approvalId} : {})});
        set(store, jobId, 'scheduled', {due: at, reason: null}, t);
      })();
    }
    autoTick(store, now());
    return db.prepare('SELECT * FROM auto_apply WHERE job_id=?').get(jobId) || {};
  });
  // The run panel on the job page: what a run can do here, the latest run's steps, and whether Schedule is possible.
  app.get('/api/v1/jobs/:id/auto/run', async req => {
    const jobId = (req.params as any).id, j = job(jobId), q = db.prepare('SELECT state, due_at, reason FROM auto_apply WHERE job_id=?').get(jobId) as any;
    const {kind, say, block} = targetOf(store, jobId), saved = applyUrl(store, jobId); // employer: the saved page, only shown
    const pending = unresolvedDispatch(store, jobId), state = pending ? dispatchStatus(pending).state : q?.state ?? null;
    const packet = !pending && ['would_submit', 'left_for_you'].includes(state) ? packetReviewStatus(store, jobId) : null;
    const resumeApproved = !!resumeHash(store, jobId), mode = autoMode(store);
    const actions = runControls({state, mode, blocked: block, resumeApproved, packet});
    return {actions, site: {kind, say, block}, employer: saved !== j.url ? saved : null, standing: autoStanding(store), ad: isAd(j.url), state, due: q?.state === 'scheduled' ? q.due_at : null, mode, runner: autoRunner(store),
      resumeApproved, steps: runSteps(store, jobId), last: (l => l ? {...l, stage: lastStage(l)} : null)(latestRun(store, jobId)),
      warning: (heldRun(store, jobId) || unresolvedDispatch(store, jobId)) && db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='double_submit_risk'").get(jobId) ? TWICE : null};
  });
  // A run says what it is doing (the extension's side panel, while it runs this job): one line per step, shown live.
  app.post('/api/v1/auto/:id/step', {schema: {body: {type: 'object', additionalProperties: false, properties: {text: {type: 'string', minLength: 1, maxLength: 300},
    stage: {enum: [...STAGES]}, runId: {type: 'string', maxLength: 64}}}}}, async req => {
    fromExtension(req); const b = req.body as {text?: string; stage?: Stage; runId?: string}, jobId = (req.params as any).id, text = b.text?.trim();
    const run = b.stage && b.runId ? getRun(store, b.runId) : undefined;
    if (run?.job_id === jobId) markStage(store, run, b.stage!, now());
    if (!text) return {ok: true};
    if ((db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(jobId) as any)?.state !== 'running') return {ok: false};
    const last = db.prepare("SELECT json_extract(details_json,'$.text') t FROM job_events WHERE job_id=? AND kind='auto_step' ORDER BY rowid DESC LIMIT 1").get(jobId) as {t: string} | undefined;
    if (last?.t !== text) store.event(jobId, 'auto_step', {text});
    return {ok: true};
  });
  // The structure of the page a run stopped on (form-samples.ts): nothing a field held, and only from an open run.
  app.post('/api/v1/auto/:id/page', {bodyLimit: 4 * 1024 * 1024, schema: {body: {type: 'object', additionalProperties: false, required: ['runId', 'pages'], properties: {runId: {type: 'string', maxLength: 64},
    pages: {type: 'array', minItems: 1, maxItems: 10, items: {type: 'object', additionalProperties: false, required: ['host', 'lines'], properties: {host: {type: 'string', maxLength: 255},
      lines: {type: 'array', maxItems: 3100, items: {type: 'string', maxLength: 1000}}}}}}}}}, async req => {
    fromExtension(req); const b = req.body as {runId: string; pages: {host: string; lines: string[]}[]}, run = getRun(store, b.runId);
    if (!run || run.job_id !== (req.params as any).id || run.ended_at) return {file: '', skipped: true};
    return saveStructure(b.pages, answerProfile());
  });
  app.get('/api/v1/jobs/:id/auto/packet', async (req, reply) => {
    const jobId = (req.params as {id: string}).id; job(jobId);
    const queue = db.prepare('SELECT state,reason FROM auto_apply WHERE job_id=?').get(jobId) as {state: string; reason: string | null} | undefined;
    const dispatch = unresolvedDispatch(store, jobId);
    const review = packetReview(store, jobId);
    const packet0 = review ? JSON.parse(review.packet_json) as DispatchPacket : null;
    const sent = queue?.state === 'submitted' && db.prepare(`
      SELECT d.url,d.armed_at,d.packet_json,json_extract(e.details_json,'$.evidence') AS evidence
      FROM job_events e JOIN auto_dispatches d ON d.id=json_extract(e.details_json,'$.dispatchId')
      WHERE e.job_id=? AND e.kind='submitted' ORDER BY e.rowid DESC LIMIT 1
    `).get(jobId) as false | {url: string; armed_at: number; packet_json: string | null; evidence: string} | undefined;
    const sentPacket0 = sent && sent.packet_json ? JSON.parse(sent.packet_json) as DispatchPacket : null;
    // Show sensitive answers on request, in the dashboard only (never to the extension), and never stored in the
    // packet: a packet is ready only when each sensitive answer on the page equals the answer you saved for this job
    // or allowed (readiness above), so that answer is what the page holds.
    const reveal = (req.query as any)?.reveal === '1' && !String(req.headers.origin || '').startsWith('chrome-extension://');
    // Read as readiness reads them, never one for an old posting. If two different answers could have passed, the packet
    // can't say which the page holds, so it doesn't guess.
    const accepted = (label: string) => {
      const ok = [...jobAnswers(store, jobId).filter(x => !x.old && sameQuestion(x.label, label)).map(x => x.value), approvedFor(store, label, (store.job(jobId) as {company?: string} | undefined)?.company)?.answer_text]
        .filter((v): v is string => !!v);
      return new Set(ok).size > 1 ? 'Check this answer on the page: more than one you approved fits' : ok[0] ?? 'Not found: check this answer on the page';
    };
    const unmask = (p: DispatchPacket | null) => !p || !reveal ? p : {...p, answers: p.answers.map(a => a.value !== null ? a : {...a, revealed: true,
      value: accepted(a.label)})};
    const packet = unmask(packet0), sentPacket = unmask(sentPacket0);
    reply.header('cache-control', 'no-store');
    const mode = autoMode(store), state = dispatch ? dispatchStatus(dispatch).state : queue?.state ?? null;
    const tested = review ? testedSite(review.url) : null;
    const view = review && packet && !dispatch && state !== 'submitted' ? {
      id: review.id, url: review.url, packet, observedAt: review.observed_at, approvedAt: review.approved_at,
      queuedAt: review.queued_at, stale: packetStale(store, jobId, packet),
    } : null;
    return {
      mode, runner: autoRunner(store), state, actions: packetControls({mode, state, tested, review: view}), reason: dispatch?.reason || queue?.reason || null,
      // Whether this packet may be submitted automatically, and the site's progress toward trust (phase 7).
      tested, site: review ? siteKey(review.url) : null,
      clean: review ? (siteEvidence(store).find(e => e.site === siteKey(review.url))?.clean.length || 0) : 0, need: TRUST_AFTER,
      review: view,
      submission: state === 'submitted' ? proofOf(store, jobId) : null,
      sent: sent && sentPacket?.reviewId ? {
        packet: sentPacket, url: sent.url, observedAt: sent.armed_at, evidence: sent.evidence,
        coverAvailable: !!sentPacket.coverPdfSha256 && approvedCover(store, jobId)?.pdfSha === sentPacket.coverPdfSha256
      } : null
    };
  });
  app.post('/api/v1/jobs/:id/auto/packet', {schema: {body: {type: 'object', additionalProperties: false, required: ['id', 'action'], properties: {
    id: {type: 'string', minLength: 1, maxLength: 64}, action: {enum: ['approve', 'approve_queue', 'revoke', 'queue']}, at: {type: 'integer', minimum: 0}}}}}, async req => {
    if (req.headers.origin?.startsWith('chrome-extension://')) fail('Review the packet in the dashboard.', 403);
    const jobId = (req.params as {id: string}).id, b = req.body as {id: string; action: 'approve' | 'approve_queue' | 'revoke' | 'queue'; at?: number};
    job(jobId);
    return db.transaction(() => {
      const review = packetReview(store, jobId);
      if (!review || review.id !== b.id) return fail('The packet changed. Reload it before continuing.', 409);
      if (unresolvedDispatch(store, jobId) || db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId))
        fail('This attempt is awaiting confirmation or already recorded.', 409);
      if (b.action === 'revoke') {
        if (review.queued_at !== null) db.prepare(`UPDATE auto_apply SET state='would_submit',due_at=NULL,reason=NULL,updated_at=?
          WHERE job_id=? AND state='scheduled'`).run(now(), jobId);
        db.prepare('UPDATE auto_packet_reviews SET approved_at=NULL,queued_at=NULL WHERE job_id=?').run(jobId);
        return {ok: true};
      }
      const state = (db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(jobId) as {state: string} | undefined)?.state;
      if (state !== 'would_submit' && state !== 'left_for_you') fail('Wait for the current fill to finish before reviewing it.', 409);
      if (packetStale(store, jobId, JSON.parse(review.packet_json))) fail('The posting or documents changed. Run Fill again.', 409);
      const t = now();
      if (b.action === 'approve') db.prepare('UPDATE auto_packet_reviews SET approved_at=? WHERE job_id=?').run(t, jobId);
      else {
        if (autoMode(store) !== 'on') fail('Set Auto-apply to On before queuing a submission.', 409);
        const block = targetOf(store, jobId).block; if (block) fail(block, 409);
        if (!testedSite(review.url)) fail(`${siteKey(review.url)} isn't trusted for automatic submission yet: open the employer page in your Chrome, press Fill and submit this one yourself. After ${TRUST_AFTER} clean submissions Studio offers to trust it.`, 409);
        if (b.action === 'queue' && review.approved_at === null) fail('Approve this packet before queuing it.', 409);
        // at: submit at a time you chose ("Approve and schedule"); every check runs again then, as now.
        const at = Math.max(t, b.at ?? t); if (at > t + DAYS_AHEAD * DAY) fail(`Pick a time within ${DAYS_AHEAD} days.`);
        db.prepare('UPDATE auto_packet_reviews SET approved_at=?,queued_at=? WHERE job_id=?').run(
          b.action === 'approve_queue' ? t : review.approved_at, t, jobId);
        db.prepare('UPDATE auto_apply SET attempts=0 WHERE job_id=?').run(jobId);
        store.event(jobId, 'packet_queued', {at}); // your choice too (needsChoice), but it doesn't override a triage hold
        set(store, jobId, 'scheduled', {due: at, reason: null}, t);
      }
      return {ok: true};
    }).immediate();
  });
  app.post('/api/v1/jobs/:id/auto/not-submitted', {schema: {body: {type: 'object', additionalProperties: false, required: ['dispatchId'], properties: {dispatchId: {type: 'string', maxLength: 64}}}}}, async req => {
    if (req.headers.origin?.startsWith('chrome-extension://')) fail('Resolve the outcome in the dashboard.', 403);
    const jobId = (req.params as any).id, {dispatchId} = req.body as {dispatchId: string};
    job(jobId);
    db.transaction(() => {
      const pending = unresolvedDispatch(store, jobId);
      if (pending?.id !== dispatchId || pending.state !== 'unknown') fail('This attempt is no longer awaiting your decision.', 409);
      db.prepare("UPDATE auto_dispatches SET state='aborted',reason='You checked the employer portal and recorded that it was not submitted.' WHERE id=?").run(dispatchId);
      // Your word frees the job, but only its page can say Submit was never pressed, so the run stays Maybe.
      runRecorded(store, dispatchId, 'submit_unknown', 'You checked the employer portal and recorded that it was not submitted.', now());
      reopenHeld(store);
      set(store, jobId, 'left_for_you', {reason: 'You checked the employer portal and recorded that it was not submitted.'}, now());
    })();
    return {ok: true};
  });
  // Pre-approve a sensitive answer for auto-apply (only answers you already confirmed): it covers every wording with
  // the same meaning (approvalKey). It needs everyForm: true, your own choice: saving an answer is not one.
  app.put('/api/v1/auto/answers', {schema: {body: {type: 'object', additionalProperties: false, required: ['question', 'allow'], properties: {question: {type: 'string', maxLength: FIELD_LABEL_MAX}, allow: {type: 'boolean'}, everyForm: {type: 'boolean'}, expectedValue: {type: 'string', maxLength: 4000}}}}}, async req => {
    const b = req.body as any, key = approvalKey(b.question);
    if (!b.allow) { // whatever key it was saved under
      for (const a of [...approvalsFor(store, b.question).map(x => x.question_key), norm(b.question)]) db.prepare('DELETE FROM auto_answers WHERE question_key=?').run(a);
      return {ok: true};
    }
    if (b.everyForm !== true) fail('Approving an answer for every form is its own choice: tick it.', 400);
    const a = db.prepare('SELECT question_text, answer_text FROM profile_answers WHERE question_key=? AND confirmed=1').get(norm(b.question)) as any || fail('Confirm this answer first (Answers), then allow it for auto-apply.', 409);
    // Saved answers drop currency signs (€ and $ are one there), so the saved question must be this one.
    if (!sameQuestion(a.question_text, b.question)) fail('That saved answer is for another currency or wording. Save this one first.', 409);
    if (b.expectedValue !== undefined && a.answer_text !== b.expectedValue)
      fail('The saved answer changed. Review the exact answer in Settings before allowing it on forms.', 409);
    const problem = approvalProblem(a.question_text, a.answer_text); if (problem) fail(problem, 409);
    // An older approval under this key whose question means something else keeps its own wording, and isn't overwritten.
    const old = db.prepare('SELECT question_text FROM auto_answers WHERE question_key=?').get(key) as {question_text: string} | undefined;
    if (old && approvalKey(old.question_text) !== key) db.prepare('UPDATE OR IGNORE auto_answers SET question_key=? WHERE question_key=?').run(norm(old.question_text), key);
    db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,?) ON CONFLICT(question_key) DO UPDATE SET question_text=excluded.question_text, answer_text=excluded.answer_text, approved_at=excluded.approved_at').run(key, a.question_text, a.answer_text, now());
    return {ok: true};
  });
  // Sensitive answers you confirmed, the candidates for pre-approval.
  // One row per meaning: your latest answer, how many wordings you've answered, and whether it's allowed (and still
  // the answer you allowed).
  app.get('/api/v1/auto/answers/candidates', async () => {
    const by = new Map<string, any>();
    for (const a of (db.prepare('SELECT question_text, answer_text FROM profile_answers WHERE confirmed=1 ORDER BY updated_at').all() as any[]).filter(a => sensitiveQuestion({label: a.question_text}))) {
      const key = approvalKey(a.question_text), prev = by.get(key);
      by.set(key, {key, name: APPROVAL_NAMES[key] || a.question_text, question_text: a.question_text, answer_text: a.answer_text, wordings: (prev?.wordings || 0) + 1});
    }
    return {review: approvalsToReview(store), answers: [...by.values()].map(c => { const ok = approvedFor(store, c.question_text);
      return {...c, allowed: !!ok, allowedAnswer: ok?.answer_text ?? null, problem: approvalProblem(c.question_text, c.answer_text)}; }).sort((x, y) => x.name.localeCompare(y.name))};
  });

  // ---- The extension's side. The next due job (leased for 25 minutes), with a one-time grant when Submit is allowed.
  // Which of these jobs' applications have gone out (this job or the same posting): background.js closes their filled
  // tabs in Ready to submit, so none is submitted twice.
  app.post('/api/v1/auto/applied', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobIds'], properties: {jobIds: {type: 'array', maxItems: 50, items: {type: 'string', maxLength: 64}}}}}}, async req => {
    fromExtension(req); const sections = inboxSections(store);
    return {applied: (req.body as any).jobIds.filter((id: string) => store.job(id) && (a => a && a.how !== 'same role')(alreadyApplied(store, id, sections)))};
  });
  app.post('/api/v1/auto/next', {schema: {body: {type: 'object', additionalProperties: false, properties: {
    runner: {type: 'boolean'}, version: {type: 'string', maxLength: 32}, contract: {type: 'integer'},
  }}}}, async req => {
    fromExtension(req);
    const client = req.body as {runner?: boolean; version?: string; contract?: number};
    if (client.runner && (client.version !== managedExtensionVersion || client.contract !== 2))
      return {none: true, mode: autoMode(store), reason: 'Studio’s browser needs the current extension before it can take jobs.'};
    // Before anything is checked (Off and a restart's hold included), so nothing changes while it waits.
    for (const x of db.prepare(`SELECT a.job_id AS id FROM auto_apply a WHERE a.state='scheduled' AND a.due_at<=? AND EXISTS (SELECT 1 FROM job_versions v
      WHERE v.job_id=a.job_id AND v.canonical_url LIKE '%/oneclick-ui/%')`).all(now()) as {id: string}[]) await lookUp(targetOf(store, x.id).url);
    const t = now(); autoTick(store, t);
    const mode = autoMode(store); if (mode === 'off') return {none: true, mode};
    // A restart is waiting for what is running (ops/service.ts): nothing new starts. The hold ends by itself.
    if (t < (setting(store, 'auto_hold_until') ?? 0)) return {none: true, mode};
    // Which browser gets which job (owner's decision 4, docs/archive/STEADY-APPLYING.md): with Runs in set to your Chrome,
    // your Chrome gets everything, as before. With Studio's own browser, it gets the sites that may submit by themselves,
    // and your Chrome gets the rest, so the filled form waits in a tab you can submit instead of being filled twice. A job
    // your Chrome hasn't picked up in 12 hours (Chrome closed, extension not paired) goes to Studio's browser after all.
    const runner = !!client.runner, studio = autoRunner(store) === 'studio';
    if (!studio && runner) return {none: true, mode};
    return db.transaction(() => {
    const standing = mode === 'on' && autoStanding(store);
    const submitBlocked = mode === 'on' && (unresolved(store) || dispatchesToday(store, t) >= autoCap(store));
    // A backlog of held jobs must not hide work that can still be prepared.
    const due = db.prepare("SELECT * FROM auto_apply a WHERE state='scheduled' AND due_at<=? AND NOT EXISTS (SELECT 1 FROM auto_dispatches d WHERE d.job_id=a.job_id AND d.state IN ('pending','unknown')) ORDER BY due_at LIMIT ?").all(t, submitBlocked ? -1 : 100) as any[];
    // Volume (phase 8): Studio's browser runs up to 3 at once, so never two for one employer's board, and a board
    // sees a new run at most every 5 minutes: 60 jobs due at 6 PM go out spread over the evening, not as a burst to one employer
    // system (a bot check, or a site that slows a flood of applications).
    // The same job run again (Run again after it stopped) isn't another job on that board.
    const busy = [...(db.prepare("SELECT job_id FROM auto_apply WHERE state='running'").all() as {job_id: string}[]).map(x => x.job_id),
      ...(db.prepare("SELECT DISTINCT job_id FROM job_events WHERE kind='auto_step' AND json_extract(details_json,'$.start')=1 AND created_at>?").all(t - SITE_GAP) as {job_id: string}[]).map(x => x.job_id)]
      .map(id => ({id, key: runKey(targetOf(store, id).url || '')})).filter(b => b.key);
    const free = (jobId: string, url: string) => { const key = runKey(url); return !busy.some(b => b.key === key && b.id !== jobId); };
    // Its claim is taken with it, all in one step, so no Fill you press and no other run has any copy of the posting.
    if (!due.length) return {none: true, mode};
    const intendsSubmit = (jobId: string, url: string) => mode === 'on' && couldSubmit(url) && !inChrome(store, jobId) // moved to your Chrome: you press Submit
      && (standing || packetReview(store, jobId)?.queued_at != null);
    const sent = sentPostings(store), openings = sameOpenings(store), marks = choiceMarks(store), runId = id();
    const r = due.find(x => {
      const {url} = targetOf(store, x.job_id);
      // Moved to your Chrome ("Open in my Chrome"): it waits for that one, however long.
      const moved = !!url && inChrome(store, x.job_id); if (moved && runner) return false;
      if (!url || !free(x.job_id, url) || (studio && !moved && !(runner ? couldSubmit(url) || x.due_at < t - 12 * 3600000 : !couldSubmit(url)))) return false;
      if (needsChoice(store, x.job_id, marks, openings)) { set(store, x.job_id, 'left_for_you', {reason: AGAIN}, t); return false; }
      const copy = sentCopy(postingOf(store, x.job_id), sent, openings);
      if (copy && !copy.open) set(store, x.job_id, 'left_for_you', {reason: copySay(copy)}, t);
      // It waits, and says why, until the pause ends (it was skipped in silence before that).
      if (submitBlocked && intendsSubmit(x.job_id, url)) { db.prepare("UPDATE auto_apply SET reason=? WHERE job_id=? AND state='scheduled'").run(submitPause(store, t), x.job_id); return false; }
      // Over your company limit: it can't be sent, so no run is started for it (7.6).
      if (!copy && intendsSubmit(x.job_id, url)) { const l = companyLoad(store, x.job_id, t); if (l.over) { set(store, x.job_id, 'left_for_you', {reason: limitReason(l)}, t); return false; } }
      return !copy && takeClaim(store, {jobId: x.job_id, holder: runId, kind: 'run', until: t + LEASE}, t, openings).ok;
    });
    if (!r) return {none: true, mode};
    const j = job(r.job_id);
    set(store, r.job_id, 'running', {lease: t + LEASE, reason: null}, t);
    const target = targetOf(store, r.job_id), open = target.url;
    // On record before its page opens, so a crash at any point still leaves one.
    db.prepare('INSERT INTO auto_runs (id,job_id,posting_key,browser,ext_version,started_at,stages_json) VALUES (?,?,?,?,?,?,\'{}\')')
      .run(runId, r.job_id, target.key, runner ? 'studio' : 'chrome', client.version || null, t);
    store.event(r.job_id, 'auto_step', {text: `Started: opening ${(() => { try { return new URL(open!).hostname; } catch { return 'the posting'; } })()}`, start: true});
    let grant: string | null = null;
    if (open && intendsSubmit(r.job_id, open) && !submitBlocked && !versionGate(store, runSite(target.key, SUPPORT().platforms), client.version || null, t)) {
      grant = randomBytes(18).toString('base64url');
      const review = packetReview(store, r.job_id);
      db.prepare('INSERT INTO auto_grants (token,job_id,expires_at,review_id) VALUES (?,?,?,?)').run(
        grant, r.job_id, t + LEASE, review?.queued_at != null ? review.id : null);
    }
    return {jobId: r.job_id, url: formUrl(open), company: j.company, title: j.title, mode, grant, runId, contract: 2};
    }).immediate();
  });
  // A Fill you press claims its posting first, and again while it works (3 minutes at a time). ok: false means another
  // Fill or a run has it, so it must not start. holder is the caller's own id: only it can renew or release.
  app.post('/api/v1/extension/claim', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobId', 'url', 'holder'], properties: {
    jobId: {type: 'string', maxLength: 64}, url: {type: 'string', maxLength: 2000}, holder: {type: 'string', minLength: 8, maxLength: 64}}}}}, async req => {
    fromExtension(req); const b = req.body as {jobId: string; url: string; holder: string}; job(b.jobId);
    await lookUp(b.url, targetOf(store, b.jobId).url);
    return db.transaction(() => {
      const t = now(), no = (why: string) => ({ok: false, code: 'already_claimed', why});
      // A run's page: it has its claim from /auto/next for as long as it runs, and this never changes that.
      if (getRun(store, b.holder)) {
        const mine = heldClaims(store, t).find(x => x.holder === b.holder && x.job_id === b.jobId);
        return mine ? {ok: true, until: mine.until} : no('This run no longer has this posting.');
      }
      const openings = sameOpenings(store), open = sentPostings(store).filter(s => s.open);
      if (unresolvedDispatch(store, b.jobId) || sentCopy(postingOf(store, b.jobId, [b.url]), open, openings))
        return no('This application may already have been submitted: check the employer page or confirmation email first.');
      return takeClaim(store, {jobId: b.jobId, pages: [b.url], holder: b.holder, kind: 'fill', until: t + FILL_CLAIM}, t, openings);
    }).immediate();
  });
  app.post('/api/v1/extension/claim/release', {schema: {body: {type: 'object', additionalProperties: false, required: ['holder'], properties: {
    holder: {type: 'string', minLength: 8, maxLength: 64}}}}}, async req => {
    fromExtension(req); return {ok: releaseClaim(store, (req.body as {holder: string}).holder)};
  });
  app.post('/api/v1/auto/:id/ready', {bodyLimit: 8 * 1024 * 1024, schema: {body: {type: 'object', additionalProperties: false, required: ['url', 'attempt', 'formKey', 'requiredOpen', 'needsYou', 'failed', 'captcha', 'fields', 'uploadsVerified'], properties: {
    runId: {type: 'string', maxLength: 64}, contract: {type: 'integer'}, formUrl: {type: 'string', maxLength: 2000}, frameUrl: {type: 'string', maxLength: 2000}, fresh: {type: 'boolean'}, grant: {type: 'string', maxLength: 64}, url: {type: 'string', maxLength: 2000}, attempt: {type: 'string', minLength: 1, maxLength: 100},
    formKey: {type: 'string', pattern: '^[0-9a-f]{64}$'}, requiredOpen: {type: 'integer', minimum: 0}, needsYou: {type: 'integer', minimum: 0}, failed: {type: 'integer', minimum: 0}, captcha: {type: 'boolean'}, uploadsVerified: {type: 'boolean'},
    invalid: {type: 'array', maxItems: 20, items: {type: 'string', maxLength: 120}},
    fields: {type: 'array', maxItems: FIELDS_MAX, items: {type: 'object', additionalProperties: false, required: ['id', 'label', 'value'], properties: {
      id: {type: 'string', maxLength: FIELD_ID_MAX}, label: {type: 'string', maxLength: FIELD_LABEL_MAX}, value: {type: 'string', maxLength: 4000},
      options: {type: 'array', maxItems: OPTIONS_MAX, items: {type: 'string', maxLength: 300}}}}}}}}}, async req => {
    fromExtension(req); const jobId = (req.params as any).id; job(jobId);
    await lookUp((req.body as Ready).url, (req.body as Ready).frameUrl, targetOf(store, jobId).url);
    const r = db.transaction(() => readiness(store, jobId, req.body as any, now(), reviewKey)).immediate();
    const armed = 'dispatchId' in r && r.dispatchId;
    if (armed) { cleared.set(armed, req.body as Ready); setTimeout(() => cleared.delete(armed), CLEARED).unref(); }
    return r;
  });
  // What was just cleared, for the check before the press. Only in memory, since it holds the page's answers, and only
  // for the 15 seconds: one answer per clearance, and none after a restart.
  const cleared = new Map<string, Ready>();
  // The last server check, right before the page presses Submit. Anything but {ok: true} (an error or no reply too)
  // means the page must not press, and reports "aborted" with submit "no".
  app.post('/api/v1/auto/:id/press', {schema: {body: {type: 'object', additionalProperties: false, required: ['dispatchId', 'runId'], properties: {
    dispatchId: {type: 'string', maxLength: 64}, runId: {type: 'string', maxLength: 64}}}}}, async req => {
    fromExtension(req); const jobId = (req.params as any).id, b = req.body as {dispatchId: string; runId: string}; job(jobId);
    const was = cleared.get(b.dispatchId); if (was) await lookUp(was.url, was.frameUrl, targetOf(store, jobId).url);
    return db.transaction(() => {
      const t = now(), d = unresolvedDispatch(store, jobId), run = getRun(store, b.runId), body = cleared.get(b.dispatchId);
      const refuse = (why: string, code: RunCode = 'interrupted') => ({ok: false, why, code});
      if (d?.id !== b.dispatchId || run?.dispatch_id !== d.id) return refuse("this isn't the run that was cleared to press Submit");
      if (!cleared.delete(b.dispatchId) || run.ended_at) return refuse('this clearance was already used, or Studio restarted: it needs a new check');
      if (t < d.armed_at || t >= d.armed_at + CLEARED) return refuse('the 15-second clearance ran out');
      const r = readiness(store, jobId, body!, t, reviewKey, d);
      if (!r.ok) return refuse(r.why.join('; '), 'code' in r ? r.code : 'other');
      // Saved before the reply: whatever is lost after this, the page may have pressed.
      db.prepare('UPDATE auto_runs SET press_allowed_at=? WHERE id=?').run(t, run.id);
      return {ok: true};
    }).immediate();
  });
  // The one more press a submission may need, with the code the employer emailed. Its own check, once, within 5 minutes
  // of the first press, which the page must know it made. That it was asked is saved first, even when the answer is no,
  // so a lost reply can't be asked for again. Anything but {ok: true} means no second press; the first one stays "yes".
  app.post('/api/v1/auto/:id/press-code', {schema: {body: {type: 'object', additionalProperties: false, required: ['dispatchId', 'runId', 'firstPress'], properties: {
    dispatchId: {type: 'string', maxLength: 64}, runId: {type: 'string', maxLength: 64}, firstPress: {enum: ['yes']}}}}}, async req => {
    fromExtension(req); const jobId = (req.params as any).id, b = req.body as {dispatchId: string; runId: string}; job(jobId);
    return db.transaction(() => {
      const t = now(), d = unresolvedDispatch(store, jobId), run = getRun(store, b.runId);
      const refuse = (why: string, code: RunCode = 'interrupted') => ({ok: false, why, code});
      if (!run || run.job_id !== jobId || run.dispatch_id !== b.dispatchId) return refuse("this isn't the run that pressed Submit");
      if (run.code_used_at) return refuse('the code step was already checked once');
      db.prepare('UPDATE auto_runs SET code_used_at=? WHERE id=?').run(t, run.id);
      if (run.ended_at || d?.id !== b.dispatchId || d.state !== 'pending') return refuse('this submission is no longer waiting for its confirmation');
      if (!run.press_allowed_at || t < run.press_allowed_at || t >= run.press_allowed_at + CODE_STEP) return refuse('the 5 minutes for the emailed code ran out');
      const mode = autoMode(store);
      if (mode !== 'on') return refuse(mode === 'off' ? 'auto-apply is paused' : 'auto-apply is in trial mode', mode === 'off' ? 'interrupted' : 'trial');
      if (!testedSite(d.url)) return refuse("automatic submission isn't allowed on this site now", pausedSite(d.url) ? 'site_paused' : 'site_untrusted');
      if (heldRun(store, jobId) || run.settings_version !== settingsVersion(store)) return refuse('an Auto-apply setting changed after the check');
      if (!holdsPosting(store, run, jobId, [d.url], t, sameOpenings(store))) return refuse('this run no longer has the posting to itself', 'already_claimed');
      return {ok: true};
    }).immediate();
  });
  // How a run ended, as its page (or background.js) says. The server decides what is kept about Submit: once armed, "no"
  // needs "aborted" while the dispatch is still pending, "yes" needs the page to say it pressed, and all else is "maybe".
  // Once /press allowed it, "no" also needs this dispatch and stopped: 'before_press', the page's final check saying it
  // pressed nothing. A "yes" or "maybe" always counts, whenever it comes. The reply's submit is what was kept.
  app.post('/api/v1/auto/:id/report', {schema: {body: {type: 'object', additionalProperties: false, required: ['outcome'], properties: {
    outcome: {enum: ['would_submit', 'submitted', 'left_for_you', 'outcome_unknown', 'aborted']}, dispatchId: {type: 'string', maxLength: 64},
    runId: {type: 'string', maxLength: 64}, code: {enum: [...RUN_CODES]}, detail: {type: 'string', maxLength: 40}, submit: {enum: ['no', 'maybe', 'yes']}, stopped: {enum: ['before_press']},
    reason: {type: 'string', maxLength: 1000}, summary: {type: 'object'}}}}}, async req => {
    fromExtension(req); const jobId = (req.params as any).id; job(jobId);
    return db.transaction(() => {
      const b = req.body as Report;
      // The extension's own words: kept without an email address or a long number (a code, a phone), whatever it sends.
      if (b.reason) b.reason = b.reason.replace(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/gi, '[email]').replace(/\d[\d\s().-]{3,}\d/g, m => m.replace(/\D/g, '').length >= 4 ? '[number]' : m);
      const r = report(jobId, b, now());
      const run = b.runId ? getRun(store, b.runId) : latestRun(store, jobId);
      // Studio's own browser keeps what the page looked like after Submit (runner.ts).
      if (run?.ended_at && run.submit !== 'no') setImmediate(() => announce('auto_sent', jobId));
      if (run?.ended_at) releaseClaim(store, run.id); // its page is done with the posting; an unresolved submission keeps it
      return r;
    }).immediate();
  });
  type Report = {outcome: 'would_submit' | 'submitted' | 'left_for_you' | 'outcome_unknown' | 'aborted'; dispatchId?: string; runId?: string;
    code?: RunCode; detail?: Detail; submit?: Pressed; stopped?: 'before_press'; reason?: string; summary?: object};
  // Its page says it pressed, or may have: kept over any "no". What was closed on that "no" (or never armed) is unknown
  // again, and nothing else runs for the job. If another run was armed since, both records stay and it is flagged.
  const RANK = {no: 0, maybe: 1, yes: 2};
  function mayHavePressed(run: NonNullable<ReturnType<typeof getRun>>, d: Dispatch | undefined, said: 'maybe' | 'yes', reason: string | undefined, t: number, detail?: Detail) {
    const jobId = run.job_id, news = run.submit === null || RANK[said] > RANK[run.submit], submit = news ? said : run.submit!;
    const why = reason || 'The page said Submit may have been pressed. Check the employer page or confirmation email.';
    let conflict = false;
    if (!d && !db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId)) {
      d = {id: id(), job_id: jobId, fill_attempt: null, url: targetOf(store, jobId).url || store.job(jobId)?.url || '', packet_json: null, state: 'aborted', reason: null, armed_at: run.started_at};
      db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES (?,?,?,'aborted',?)").run(d.id, jobId, d.url, d.armed_at);
    }
    db.prepare("UPDATE auto_runs SET submit=?,dispatch_id=coalesce(dispatch_id,?),code='submit_unknown' WHERE id=?").run(submit, d?.id ?? null, run.id);
    if (d && ['pending', 'unknown'].includes(d.state)) db.prepare("UPDATE auto_dispatches SET state='unknown',reason=? WHERE id=?").run(why, d.id);
    else if (d?.state === 'aborted' && news) {
      const openings = sameOpenings(store), me = postingOf(store, jobId), other = unresolvedDispatch(store, jobId);
      conflict = !!other || !!sentCopy(me, sentPostings(store), openings)
        || !!db.prepare("SELECT 1 FROM auto_dispatches WHERE job_id=? AND id<>? AND armed_at>? AND state IN ('confirmed','reported')").get(jobId, d.id, d.armed_at);
      if (other) db.prepare('UPDATE auto_runs SET held_at=? WHERE id=?').run(t, run.id);
      else db.prepare("UPDATE auto_dispatches SET state='unknown',reason=? WHERE id=?").run(conflict ? TWICE : why, d.id);
      if (conflict) store.event(jobId, 'double_submit_risk', {runId: run.id, dispatchId: d.id, otherDispatchId: other?.id ?? null});
      // Anything queued or running since, and not armed, stops here. An armed one can't be pressed (readiness).
      for (const x of db.prepare('SELECT * FROM auto_runs WHERE job_id=? AND id<>? AND ended_at IS NULL AND dispatch_id IS NULL').all(jobId, run.id) as NonNullable<ReturnType<typeof getRun>>[])
        endRun(store, x, {code: 'already_applied', reason: 'An earlier run said Submit may have been pressed.', submit: 'no'}, t);
    }
    endRun(store, run, {code: 'submit_unknown', detail, reason: why, submit}, t);
    // Not a repeat of what you already judged ("It wasn't sent").
    if (d?.state !== 'aborted' || news) {
      store.event(jobId, 'auto_armed', {runId: run.id}); // only your own choice queues it again
      const row = db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(jobId) as {state: string} | undefined;
      if (row && !['submitted', 'removed'].includes(row.state)) set(store, jobId, 'left_for_you', {reason: conflict ? TWICE : why}, t);
    }
    return {ok: true, submit, ...(conflict ? {conflict: true} : {})};
  }
  function report(jobId: string, b: Report, t: number) {
    const last = latestRun(store, jobId), pending = unresolvedDispatch(store, jobId);
    // An older extension names no run: its report is about the job's open one, if any.
    const byDispatch = !b.runId && b.dispatchId ? db.prepare('SELECT id FROM auto_runs WHERE job_id=? AND dispatch_id=?').pluck().get(jobId, b.dispatchId) as string | undefined : undefined;
    const run = b.runId || byDispatch ? getRun(store, (b.runId || byDispatch)!) : last && !last.ended_at ? last : undefined;
    if (b.runId && run?.job_id !== jobId) fail('That run is not on record.', 404);
    // The submission this is about: the run's own, or one an older version armed without a record.
    const d = run?.dispatch_id ? db.prepare('SELECT * FROM auto_dispatches WHERE id=?').get(run.dispatch_id) as Dispatch
      : !run && pending && !db.prepare('SELECT 1 FROM auto_runs WHERE dispatch_id=?').get(pending.id) ? pending : undefined;
    const said = b.submit === 'yes' || b.submit === 'maybe' ? b.submit : null;
    // Once /press allowed it, anything short of the page's exact "stopped before the press" may have pressed.
    const certain = b.submit === 'no' && b.stopped === 'before_press' && b.dispatchId === d?.id;
    const doubt = !said && !!run?.press_allowed_at && d?.state === 'pending' && b.outcome === 'aborted' && b.submit === 'no' && (!b.dispatchId || b.dispatchId === d.id) && !certain;
    const settled = !!d && ['confirmed', 'reported'].includes(d.state);
    const recorded = !d && b.outcome === 'submitted' && !!db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId);
    if (run && !settled && !recorded && (said || doubt)) return mayHavePressed(run, d, said || 'maybe', b.reason, t, b.detail);
    // The check's reply was lost, so the page says it never pressed without knowing whether it was armed. It wasn't.
    const outcome = b.outcome === 'aborted' && b.runId && !d ? 'left_for_you' : b.outcome;
    const pressed: Pressed = outcome === 'aborted' ? 'no' : d ? (b.submit === 'yes' ? 'yes' : 'maybe') : b.submit || 'no';
    // Only Studio's own records say a submission is confirmed or unknown.
    const named = b.code && !['confirmed', 'submit_unknown'].includes(b.code) ? b.code : null;
    const own = !b.code && run?.code ? {code: run.code, reason: run.reason} : {code: named || 'other' as RunCode, detail: b.detail, reason: b.reason};

    if (d && ['pending', 'unknown'].includes(d.state)) {
      const sameOne = b.dispatchId ? b.dispatchId === d.id : !!b.runId && outcome === 'aborted';
      if (!sameOne || !['outcome_unknown', 'aborted'].includes(outcome)) fail('This application is awaiting confirmation.', 409);
      if (outcome === 'aborted' && (d.state !== 'pending' || b.submit !== 'no')) fail('Check the receipt before retrying this application.', 409);
      db.prepare('UPDATE auto_dispatches SET state=?,reason=? WHERE id=?').run(outcome === 'aborted' ? 'aborted' : 'unknown', b.reason || null, d.id);
      if (run) {
        const end = {code: outcome === 'aborted' ? named || 'other' : 'submit_unknown' as RunCode, detail: b.detail, reason: b.reason, submit: pressed};
        // Studio had ended it without hearing from the page (a restart): the page saying it never pressed corrects that.
        if (!endRun(store, run, end, t) && outcome === 'aborted')
          db.prepare("UPDATE auto_runs SET code=?,submit='no' WHERE id=?").run(end.code, run.id);
      }
      set(store, jobId, 'left_for_you', {reason: b.reason || null}, t);
    }
    // Already recorded as sent: its page's word still says whether it pressed.
    if (run && said === 'yes') db.prepare("UPDATE auto_runs SET submit='yes' WHERE id=? AND submit<>'yes'").run(run.id);
    const keptSubmit = () => run ? {submit: getRun(store, run.id)!.submit} : {};
    if (d && ['pending', 'unknown'].includes(d.state)) { reopenHeld(store); return {ok: true, ...keptSubmit()}; }

    if (!d && ['outcome_unknown', 'aborted'].includes(outcome)) fail('No dispatch is awaiting confirmation.', 409);
    const sent = db.prepare("SELECT json_extract(details_json,'$.evidence') AS evidence FROM job_events WHERE job_id=? AND kind='submitted' ORDER BY rowid DESC LIMIT 1").get(jobId) as {evidence: string} | undefined;
    if (outcome === 'submitted' && !sent && !run?.ended_at) fail('No recorded submission: record it from the confirmation page first.', 409);
    const row = db.prepare('SELECT state,lease_until FROM auto_apply WHERE job_id=?').get(jobId) as {state: string; lease_until: number | null} | undefined;
    if (run) endRun(store, run, d || outcome === 'submitted'
      ? {code: d?.state === 'confirmed' || (!d && sent?.evidence !== 'user_report') ? 'confirmed' : 'submit_unknown', reason: b.reason || 'Submission recorded.', submit: pressed}
      : {...own, submit: pressed}, t);
    // The queue moves only for the run that has the job now: not for a late or repeated report, or a job you took out.
    const current = row?.state === 'running' && !pending && (!run || (run.id === last!.id && row.lease_until === run.started_at + LEASE));
    if (!current || d) {
      if (run || (row?.state === 'submitted' && outcome === 'submitted')) return {ok: true, ...keptSubmit()};
      return fail('This job is not running.', 409);
    }
    // Its page may outlive a restart and say what really stopped it: then that is the reason, not the cut-off.
    const cut = !b.code || b.code === 'interrupted' || b.detail === 'tab_lost';
    if (outcome === 'submitted' || !run || !(cut && tryAgain(store, jobId, t) || waitsForHold(store, jobId, t)))
      set(store, jobId, outcome, {reason: outcome === 'submitted' ? 'submitted automatically' : b.reason || null}, t);
    store.event(jobId, 'auto_apply', {outcome, reason: b.reason || null, summary: b.summary || null, ...(run ? {runId: run.id} : {})});
    return {ok: true, ...keptSubmit()};
  }
}
