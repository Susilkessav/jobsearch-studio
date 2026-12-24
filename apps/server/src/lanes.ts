import {approveChecked} from './checked-approval.ts';
// Lanes (docs/archive/STEADY-APPLYING.md phase 7; the owner's decisions 1–2 in AGENTS.md). Lane A is the jobs you saved
// (a full look, as today), lane B every other application you started (the flip card). Lane C is picked by rule and
// sent by rule unless you remove it from the list: a fresh posting (48 hours or less) the fit check says APPLY to with a
// fit of 60 or more, on a site that submits by itself. Its resume is drafted Truthful (only bullets you approved, picked
// and ordered for the posting), approved by rule when every bullet is in its approved wording and every check passes,
// its letter comes from your approved bank, and Auto-apply schedules it for the next send time (6 PM), where every
// readiness check runs as for any other job. The morning sample (samples.ts) keeps checking what went out.
import type {FastifyInstance} from 'fastify';
import {existsSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {BOARDS, type Store} from './store.ts';
import {careerOf} from './classify.ts';
import {ROOT, aiBan, resumesToApprove} from './studio.ts';
import {autoCap, autoMode, dueSay, enroll, laneSend, siteOf, testedSite} from './auto.ts';
import {sameOpenings} from './resolve.ts';
import {startedJobs} from './pipeline.ts';
import {approvalsSince, autoTarget} from './target.ts';
import {alreadyApplied, inboxSections} from './stage.ts';
import {openPool} from './forms.ts';
import {reworded} from './flip.ts';

const HOUR = 3600000, FRESH = 48 * HOUR, FIT = 60, SEND_HOUR = 18; // SEND_HOUR: what laneSend (auto.ts) uses, for the list
const setting = (store: Store, key: string) => { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(key) as {v: string} | undefined; return r ? JSON.parse(r.v) : null; };
export const laneOn = (store: Store) => setting(store, 'lane_c') !== false; // on unless you turn it off
const fitOf = (t: any) => Number((/\((\d+)\/100\)/.exec(t?.priority || '') || [])[1]) || 0;
const latest = (store: Store, jobId: string, kind: string) => { const r = store.db.prepare('SELECT details_json d, created_at at FROM job_events WHERE job_id=? AND kind=? ORDER BY rowid DESC LIMIT 1').get(jobId, kind) as {d: string; at: number} | undefined; return r ? {...JSON.parse(r.d), at: r.at} : null; };

// Lane C's rule over the open pool; a job you saved is lane A, one already started is lane B, one you removed stays out.
// A board job with no posting date that the board already had when it was first followed (yield.ts's "initial"): it
// was posted long before Studio saw it, so its first sighting says nothing about how fresh it is (B7).
const firstPickUp = (store: Store, jobId: string) => !!store.db.prepare(`SELECT 1 FROM job_listings jl JOIN listings l ON l.id=jl.listing_id
  JOIN source_documents d ON d.id=l.document_id JOIN sources s ON s.id=d.source_id WHERE jl.job_id=? AND s.connector IN (${BOARDS.map(() => '?').join(',')})
  AND l.first_seen_at <= (SELECT min(l2.first_seen_at) FROM source_documents d2 JOIN listings l2 ON l2.document_id=d2.id WHERE d2.source_id=s.id) + 3600000`).get(jobId, ...BOARDS);

// Why the rule doesn't pick a job; null picks it. "started" comes last, so it means nothing else is in the way.
export type LaneWhy = 'scope' | 'old' | 'referral' | 'fit' | 'no_ai' | 'saved' | 'applied' | 'no_form' | 'site' | 'choice' | 'started';
export const laneCandidates = (store: Store, now = Date.now()) => laneReasons(store, now).filter(r => !r.why).map(r => r.id);
export function laneReasons(store: Store, now = Date.now(), pool = openPool(store)): {id: string; why: LaneWhy | null}[] {
  const sections = inboxSections(store);
  // Read only once a job passes everything else. An ad that may be the same opening, which you saved, picked or started,
  // is yours to decide: you choose one of the two, not the rule.
  let openings: Map<string, string[]> | undefined, started: Set<string> | undefined;
  const yours = (id: string) => ((openings ??= sameOpenings(store)).get(id) || []).some(o => (started ??= startedJobs(store)).has(o)
    || (store.job(o) as any)?.userState === 'saved' || pickCounts(store, o, 'deck_pick'));
  const why = (id: string): LaneWhy | null => {
    const j = store.job(id) as any, t = latest(store, id, 'triage');
    if (!j || careerOf(j).status !== 'target') return 'scope';
    if (now - (j.publishedAt ?? j.firstSeenAt) > FRESH || (j.publishedAt == null && firstPickUp(store, id))) return 'old';
    if (t?.verdict !== 'APPLY') return 'referral';
    if (fitOf(t) < FIT) return 'fit';
    if (aiBan(j.description)) return 'no_ai';
    if (j.userState === 'saved') return 'saved';
    // Already applied to under another listing, or the same role (B6): readiness would stop it later, after a draft.
    if (alreadyApplied(store, id, sections)) return 'applied';
    // Only a job whose own posting is known: never an ad, or a link found by name, title and place.
    const url = autoTarget(store, id).url; if (!url) return 'no_form';
    if (siteOf(url).block || !testedSite(url)) return 'site';
    if (yours(id)) return 'choice';
    return store.db.prepare('SELECT 1 FROM auto_apply WHERE job_id=?').get(id) ? 'started' : null;
  };
  return pool.map(id => ({id, why: why(id)}));
}

// A pick counts only for the posting it was made for: one from before the job's posting changed doesn't.
export const pickCounts = (store: Store, jobId: string, pick: 'lane_c' | 'deck_pick') =>
  !!store.db.prepare('SELECT 1 FROM job_events WHERE job_id=? AND kind=? AND rowid>?').get(jobId, pick, approvalsSince(store, jobId).row);

// Approve by rule (lane C's picks, and your Deck picks): a Truthful draft whose bullets are all in your
// approved wording and that passes every check gets linked as the approved resume, and the form's bank letter. Any
// other draft waits for you on the flip card.
export async function approveByRule(app: FastifyInstance, store: Store, pick: 'lane_c' | 'deck_pick') {
  const db = store.db, held = pick === 'lane_c' ? 'lane_c_held' : 'deck_held', done = pick === 'lane_c' ? 'lane_c_approved' : 'deck_approved';
  let approved = 0;
  const toApprove = resumesToApprove(store);
  for (const {job_id: id} of db.prepare("SELECT a.job_id FROM auto_apply a WHERE a.state='waiting_resume' AND EXISTS (SELECT 1 FROM job_events e WHERE e.job_id=a.job_id AND e.kind=?)").all(pick) as {job_id: string}[]) {
    const d = latest(store, id, 'resume_drafted'), file = d?.dir ? join(ROOT, d.dir, 'main.tex') : '';
    // A draft written before the posting changed is for the old one, even when the new one has been picked.
    if (!pickCounts(store, id, pick) || (d && d.at <= approvalsSince(store, id).at) || !toApprove.has(id) || d?.mode !== 'truthful' || d.ok === false || d.fails?.length || !existsSync(file)) continue;
    const tex = readFileSync(file);
    if (reworded(tex.toString('utf8')).length) { store.event(id, held, {why: 'a bullet is not in your approved wording: it waits for your look (flip card)'}); continue; }
    const job = store.job(id);
    if (!job || careerOf(job).status !== 'target') continue;
    const r = await approveChecked(app, id, createHash('sha256').update(tex).digest('hex'), {verify: () => {
      const current = latest(store, id, 'resume_drafted'), job = store.job(id);
      if (!job || careerOf(job).status !== 'target' || !pickCounts(store, id, pick)
        || current?.mode !== 'truthful' || current.at !== d.at || current.at <= approvalsSince(store, id).at
        || reworded(tex.toString('utf8')).length) throw new Error('This draft needs your review.');
    }}).catch(e => { store.event(id, held, {why: e.message}); return null; });
    if (!r) continue;
    if (r.statusCode !== 200) { store.event(id, held, {why: (r.json().error || r.json().message || 'the link was refused').slice(0, 300)}); continue; }
    await app.inject({method: 'POST', url: `/api/v1/jobs/${id}/cover/bank`, payload: {}}); // your bank letter, if the form takes one
    store.event(id, done, {by: 'rule'}); approved++;
  }
  return approved;
}

export async function laneTick(app: FastifyInstance, store: Store, now = Date.now()) {
  // Your Deck picks are approved by rule whatever lane C and Auto-apply are set to: approving sends nothing.
  const picks = await approveByRule(app, store, 'deck_pick');
  if (!laneOn(store) || autoMode(store) !== 'on') return {picked: 0, approved: picks};
  const db = store.db, today = new Date(now); today.setHours(0, 0, 0, 0);
  // At most the daily cap picked a day, so Studio never prepares more than it may send.
  const pickedToday = (db.prepare("SELECT count(*) n FROM job_events WHERE kind='lane_c' AND created_at>=?").get(today.getTime()) as {n: number}).n;
  let picked = 0, approved = 0;
  for (const id of laneCandidates(store, now).slice(0, Math.max(0, autoCap(store) - pickedToday))) {
    store.event(id, 'lane_c', {fit: fitOf(latest(store, id, 'triage')), sendAt: laneSend(now)});
    enroll(store, id, 'APPLY', now);
    store.event(id, 'resume_mode', {mode: 'truthful', by: 'lane C'}); store.enqueue('tailor', id, `lane-c:${now}`);
    picked++;
  }
  approved = picks + await approveByRule(app, store, 'lane_c');
  return {picked, approved};
}

// The list you veto from: lane C jobs not yet sent, with when they go and where each stands.
export function laneList(store: Store) {
  const rows = store.db.prepare(`SELECT a.job_id, a.state, a.due_at, a.reason FROM auto_apply a WHERE a.state NOT IN ('removed','submitted')
    AND EXISTS (SELECT 1 FROM job_events e WHERE e.job_id=a.job_id AND e.kind='lane_c') ORDER BY a.due_at`).all() as {job_id: string; state: string; due_at: number | null; reason: string | null}[];
  return rows.filter(r => pickCounts(store, r.job_id, 'lane_c')).map(r => { const j = store.job(r.job_id) as any, held = latest(store, r.job_id, 'lane_c_held');
    const say = r.state === 'scheduled' ? dueSay(store, r.due_at) : r.state === 'waiting_resume' ? (held ? `waits for you: ${held.why}` : 'resume being written')
      : r.state === 'running' ? 'being sent now' : r.reason || r.state.replace(/_/g, ' ');
    return {jobId: r.job_id, company: j?.company, title: j?.title, state: r.state, at: r.due_at, say}; });
}

export function laneRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/lanes', async () => ({on: laneOn(store), sendHour: SEND_HOUR, fit: FIT, jobs: laneList(store)}));
  app.put('/api/v1/lanes', {schema: {body: {type: 'object', additionalProperties: false, required: ['on'], properties: {on: {type: 'boolean'}}}}}, async req => {
    if (String(req.headers.origin || '').startsWith('chrome-extension://')) throw Object.assign(new Error('Decide this in the dashboard.'), {statusCode: 403});
    store.db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('lane_c', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify((req.body as any).on));
    return {on: laneOn(store)};
  });
}
