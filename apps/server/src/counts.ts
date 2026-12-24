// One set of numbers (whole-Studio plan phase 2). Each number Studio shows in more than one place is worked out
// here once, with one name, and every screen shows it from here: before, Applied read 157, 198 and 131, Needs you 86,
// 63 and 31, and "this week" was since Monday on Today and the last 7 days in Insights.
//   Applied        every job you applied to, whatever came after (Pipeline's Submitted, Interviews and Closed, minus
//                  the Closed ones whose posting went before you applied, plus the old ledger's, sent before Studio). "Sent" counts submissions, so a job sent twice counts twice.
//   Pipeline       the stage counts (Needs you, Resume to approve, Ready to fill, …): Pipeline's own rows.
//   To decide      jobs that fit, not applied to or started: the Inbox's list.
//   Follow-ups due pending messages to follow up and replies to answer, due by the end of today; an application's
//                  status check is apart (quietChecks), one weekly line on Today.
//   Replies        applications the employer answered after you applied; a job counts once, at its first reply. Someone
//                  you wrote to answering your message is apart (peopleAnswered; owner).
//   This week      since Monday 00:00, everywhere.
import type {Store} from './store.ts';
import {relevantJob, titleKey, placeShown} from './store.ts';
import {careerOf} from './classify.ts';
import {employerKey, inboxSections} from './stage.ts';
import {applicationStates} from './application-state.ts';
import {groupStages} from '../../../packages/contracts/src/pipeline-groups.ts';
import {proofOf, startedJobs, STARTED_KINDS, type Tab} from './pipeline.ts';
import {dispatchStatus, type Dispatch} from './auto-dispatch.ts';
import {resumesToApprove} from './studio.ts';
import {submissionAttempts} from './submission-history.ts';
import {autoMode, pausedSites, submitPause} from './auto.ts';

export const weekStart = (now = Date.now()) => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
// The Monday that starts the week `back` weeks before this one (0: this week); a day's slack keeps it right across DST.
export const weekAgo = (back: number, now = Date.now()) => weekStart(weekStart(now) - back * 7 * 86400000 + 86400000);
const endOfDay = (now: number) => { const d = new Date(now); d.setHours(23, 59, 59, 999); return d.getTime(); };

// One role at one employer, whatever the posting (Pipeline shows its postings together, phase 7).
const roleOf = (j: {company: string; title: string}) => `${employerKey(j.company)}|${titleKey(j.title)}`;
// One listing: the same role at the same employer in the same place. Boards often carry one opening twice (a 2027 New
// Grad role listed twice), so a list keeps the first of each; the same role in another city is its own listing.
export const listingOf = (j: {company: string; title: string; location?: string | null}) => `${roleOf(j)}|${(j.location || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;
export function firstListings<T extends {company: string; title: string; location?: string | null}>(jobs: T[]) {
  const seen = new Set<string>(); return jobs.filter(j => { const k = listingOf(j); if (seen.has(k)) return false; seen.add(k); return true; });
}
// Pipeline's rows: every application started, queued or awaiting a submission check, one row each, with its stage.
export function pipelineRows(store: Store) {
  const db = store.db;
  const activity = db.prepare(`SELECT job_id, max(created_at) AS at FROM job_events
    WHERE kind IN (${STARTED_KINDS.map(() => '?').join(',')}) GROUP BY job_id`).all(...STARTED_KINDS) as {job_id: string; at: number}[];
  const dates = new Map(activity.map(({job_id, at}) => [job_id, at]));
  const dispatches = db.prepare("SELECT * FROM auto_dispatches WHERE state IN ('pending','unknown')").all() as Dispatch[];
  const unresolved = new Map(dispatches.map(d => [d.job_id, d])), toApprove = resumesToApprove(store);
  const queued = new Map((db.prepare("SELECT job_id, updated_at FROM auto_apply WHERE state NOT IN ('submitted','removed')")
    .all() as {job_id: string; updated_at: number}[]).map(r => [r.job_id, r.updated_at]));
  const jobs = store.jobs([...new Set([...dates.keys(), ...unresolved.keys(), ...queued.keys()])]);
  const states = applicationStates(store, jobs, toApprove);
  const rows = jobs.flatMap(j => {
    const workflow = states.get(j.id)!, stage = workflow.stage, dispatch = unresolved.get(j.id);
    const activityAt = Math.max(dates.get(j.id) || 0, dispatch?.armed_at || 0) || queued.get(j.id) || 0;
    if (!activityAt) return [];
    if (!dispatch && (j.userState === 'dismissed' || !placeShown(j))
      && ['discovered', 'saved', 'preparing', 'ready'].includes(stage.stage)) return [];
    const proof = ['submitted', 'interviewing', 'offer', 'rejected'].includes(stage.stage) || dispatch ? proofOf(store, j.id) : null;
    return [{id: j.id, title: j.title, company: j.company, url:j.url, location: j.location, role: roleOf(j), earlyCareer: careerOf(j), ...stage, activityAt,
      toApprove: toApprove.has(j.id), dispatch: dispatch ? dispatchStatus(dispatch) : null, proof, tab: workflow.tab as Tab, stageLabel: workflow.label, next: workflow.next}];
  });
  // Applications from the old ledger (sent before Studio) are Pipeline's too, under Submitted (phase 6: they
  // were only in the Inbox's Applied tab, so Pipeline said 131 where the Inbox said 198).
  const listed = new Set(rows.map(r => r.id));
  const ledger = [...inboxSections(store)].filter(([id, x]) => x.label === 'Applied (old ledger)' && !listed.has(id)).map(([id]) => id);
  const ledgerAt = db.prepare("SELECT max(created_at) at FROM job_events WHERE job_id=? AND kind='legacy_ledger'");
  for (const j of store.jobs(ledger)) rows.push({id: j.id, title: j.title, company: j.company, location: j.location, role: roleOf(j), earlyCareer: careerOf(j), stage: 'submitted', label: 'Applied (old ledger)', since: null,
    activityAt: (ledgerAt.get(j.id) as {at: number}).at, toApprove: false, dispatch: null, proof: null, tab: 'submitted' as Tab, stageLabel: 'Applied (old ledger)',
    next: {section: 'tracking', say: 'Applied before Studio (old ledger). Log a reply if one came.'}} as any);
  return rows.sort((a, b) => Number(!!b.dispatch) - Number(!!a.dispatch) || b.activityAt - a.activityAt);
}

// The Inbox's "To decide": jobs that fit, neither applied to nor started.
// Jobs the fit check's latest verdict skipped. Before that, they stayed in To decide: half of its 1,008 were these.
export function fitSkipped(store: Store) {
  const last = new Map((store.db.prepare("SELECT job_id, json_extract(details_json,'$.verdict') v FROM job_events WHERE kind='triage' ORDER BY created_at").all() as {job_id: string; v: string}[]).map(r => [r.job_id, r.v]));
  return new Set([...last].filter(([, v]) => v === 'SKIP').map(([id]) => id));
}
// To decide: relevant, not applied to or started, not skipped by the fit check, one per listing. The Inbox's list is
// this (its "Fit-check skips" chip shows the rest).
export function toDecide(store: Store, jobs = store.jobs(), sections = inboxSections(store), started = startedJobs(store), skipped = fitSkipped(store)) {
  return firstListings(jobs.filter(j => relevantJob(j) && !sections.has(j.id) && !started.has(j.id) && !skipped.has(j.id)));
}

// Every answer recorded about a job, and whose it is. Someone you wrote to answering you is not the employer
// answering your application: counted as one, outreach read 33% replies against 1% without, comparing nothing.
export type Answer = {jobId: string; at: number; seq: number | null; who: 'employer' | 'person'};
export function answersTo(store: Store): Answer[] {
  const wrote = (contact: string, at: string) => `EXISTS(SELECT 1 FROM messages o WHERE o.contact_id=${contact} AND o.direction='out' AND o.state='sent' AND coalesce(o.sent_at,o.created_at)<=${at})`;
  return store.db.prepare(`SELECT e.job_id jobId, e.created_at at, e.rowid seq, CASE WHEN ${wrote("json_extract(e.details_json,'$.contactId')", 'e.created_at')}
      OR EXISTS(SELECT 1 FROM mail_receipts r JOIN contacts c ON c.email<>'' AND instr(lower(r.from_addr), lower(c.email))>0
        WHERE r.message_id=json_extract(e.details_json,'$.mailId') AND ${wrote('c.id', 'r.received_at')}) THEN 'person' ELSE 'employer' END who
      FROM job_events e WHERE e.kind='reply_received'
    UNION ALL SELECT i.job_id, i.created_at, NULL, CASE WHEN ${wrote('i.contact_id', 'i.created_at')} THEN 'person' ELSE 'employer' END
      FROM messages i WHERE i.direction='in' AND i.job_id IS NOT NULL
    UNION ALL SELECT o.job_id, i.created_at, NULL, 'person' FROM messages o JOIN messages i ON i.contact_id=o.contact_id AND i.direction='in' AND i.created_at>=coalesce(o.sent_at,o.created_at)
      WHERE o.direction='out' AND o.state='sent' AND o.job_id IS NOT NULL`).all() as Answer[];
}
// When each application was first answered by the employer.
export function repliedAt(store: Store) {
  const db = store.db, out = new Map<string, number>();
  for (const a of answersTo(store)) if (a.who === 'employer' && !(out.get(a.jobId)! <= a.at)) out.set(a.jobId, a.at);
  // Only after you applied: a reply before that answered something else, not an application.
  const sent = new Map((db.prepare("SELECT job_id, min(created_at) at FROM job_events WHERE kind IN ('submitted','submitted_earlier','legacy_ledger') GROUP BY job_id").all() as {job_id: string; at: number}[]).map(r => [r.job_id, r.at]));
  for (const [job, at] of out) if (!sent.has(job) || at < sent.get(job)!) out.delete(job);
  return out;
}
// How many people you wrote to have answered since then, each once, whatever the message was about.
export const peopleAnswered = (store: Store, since = 0) => (store.db.prepare(`SELECT count(DISTINCT i.contact_id) n FROM messages i WHERE i.direction='in' AND i.created_at>=?
  AND EXISTS(SELECT 1 FROM messages o WHERE o.contact_id=i.contact_id AND o.direction='out' AND o.state='sent' AND coalesce(o.sent_at,o.created_at)<=i.created_at)`).get(since) as {n: number}).n;

export function studioCounts(store: Store, now = Date.now()) {
  const db = store.db, sections = inboxSections(store), week = weekStart(now), sent = submissionAttempts(store, now);
  const stages: Partial<Record<Tab, number>> = {};
  for (const [tab,rows] of groupStages(pipelineRows(store))) stages[tab as Tab] = rows.length;
  const replies = [...repliedAt(store).values()];
  return {
    weekStart: week,
    applied: sections.size, appliedLedger: [...sections.values()].filter(x => x.label === 'Applied (old ledger)').length,
    sent: sent.length, sentThisWeek: sent.filter(s => s.at >= week).length,
    stages, needsYou: stages.needs || 0, resumes: stages.resume || 0,
    toDecide: toDecide(store, undefined, sections).length,
    followupsDue: (db.prepare("SELECT count(*) n FROM followups WHERE state='pending' AND kind!='application' AND due_at<=?").get(endOfDay(now)) as {n: number}).n,
    followupsUpcoming: (db.prepare("SELECT count(*) n FROM followups WHERE state='pending' AND kind!='application' AND due_at>?").get(endOfDay(now)) as {n: number}).n,
    quietChecks: (db.prepare("SELECT count(*) n FROM followups WHERE state='pending' AND kind='application' AND due_at<=?").get(endOfDay(now)) as {n: number}).n,
    replies: replies.length, repliesThisWeek: replies.filter(at => at >= week).length,
  };
}

// Studio's state and your one next action, first on Today (phase 3): is Studio applying, and what is the one thing to
// do now. Auto-apply's mode is yours to change (Settings → Auto-apply); this only says where things stand.
export function studioState(store: Store, c = studioCounts(store), now = Date.now()) {
  const db = store.db, mode = autoMode(store);
  const scheduled = (db.prepare("SELECT count(*) n FROM auto_apply WHERE state='scheduled'").get() as {n: number}).n;
  const overdue = (db.prepare("SELECT count(*) n FROM auto_apply WHERE state='scheduled' AND due_at<?").get(now) as {n: number}).n;
  const paused = pausedSites(store), pause = mode === 'on' ? submitPause(store, now) : null;
  const waiting = `${scheduled} application${scheduled === 1 ? ' is' : 's are'} scheduled`;
  const state = mode === 'off'
    ? {tone: 'stopped', say: `Auto-apply is Off. ${scheduled ? `${waiting} and wait${scheduled === 1 ? 's' : ''}: nothing` : 'Nothing'} is filled or sent until you choose Trial or On.`}
    : {tone: pause || paused.length ? 'paused' : 'running',
      say: `${mode === 'trial' ? 'Studio fills applications and leaves each for your Submit (Trial).' : 'Studio fills applications and submits on Tested sites (On).'}${scheduled ? ` ${waiting}${overdue ? `, ${overdue} overdue` : ''}.` : ''}${pause ? ` ${pause}` : ''}${paused.length ? ` Paused: ${paused.map(p => p.site).join(', ')}.` : ''}`};
  const dispatch = db.prepare("SELECT job_id FROM auto_dispatches WHERE state IN ('pending','unknown') ORDER BY armed_at LIMIT 1").get() as {job_id: string} | undefined;
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const next = dispatch ? {say: `Check whether ${store.job(dispatch.job_id)?.company || 'an application'} was sent`, href: `#application/${dispatch.job_id}/tracking`}
    : mode === 'off' && scheduled ? {say: 'Choose Trial or On', href: '#rules'}
    : c.resumes ? {say: `Approve ${plural(c.resumes, 'resume')}`, href: '#applications/resume'}
    : c.needsYou ? {say: `Answer what ${plural(c.needsYou, 'application')} need${c.needsYou === 1 ? 's' : ''}`, href: '#applications/needs'}
    : c.followupsDue ? {say: `Go through ${plural(c.followupsDue, 'follow-up')} due`, href: '#today/followups'}
    : c.toDecide ? {say: `Pick jobs to apply to (${c.toDecide} to decide)`, href: '#deck'}
    : {say: 'Nothing waits on you. Studio keeps collecting jobs.', href: '#inbox'};
  return {mode, ...state, scheduled, overdue, paused, next};
}
