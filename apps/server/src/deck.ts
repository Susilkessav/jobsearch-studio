import {runControls} from '../../../packages/contracts/src/application-actions.ts';
// The job deck (docs/archive/JOB-DECK.md phases 1–2): five jobs at a time to decide, and where each one you chose is.
// Apply does exactly what Prepare does (prepareJobs: the fit check, the resume, the form read, the Auto-apply queue),
// so nothing is submitted without your approval. Skip dismisses the job; Later sends it to the back of the deck.
// The fit check's skip verdicts are never dealt.
import type {FastifyInstance} from 'fastify';
import {Store, relevantJob, inWhere, placeShown} from './store.ts';
import {alreadyApplied, inboxSections} from './stage.ts';
import {prepareJobs, statusOf} from './prepare.ts';
import {sponsorFor} from './sponsors.ts';
import {triage} from './studio.ts';
import {autoMode, capFor, companyLoads, siteOf} from './auto.ts';
import {unresolvedDispatch} from './auto-dispatch.ts';
import {isAd, sameOpenings} from './resolve.ts';
import {autoTarget} from './target.ts';
import {applicationStates} from './application-state.ts';
import {startedJobs} from './pipeline.ts';
import {listingOf, weekStart} from './counts.ts';
import {companyKey} from './briefs.ts';

// STALE: the deck dealt postings up to 1,578 days old (an evergreen board listing still "open");
// 87 of 170 deck jobs were over 60 days. Older than 30 days by the posting date (else when Studio found it) is out.
const DAY = 86400000, FRESH = 4 * DAY, STALE = 30 * DAY, LATER = 'deck_later';
const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
const day = (t = Date.now()) => `deck-${new Date(t).toLocaleDateString('en-CA')}`;
const fitOf = (f: any) => Number(/\((\d+)\/100\)/.exec(f?.priority || '')?.[1] || 0);
const laterOf = (store: Store): Record<string, number> => { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(LATER) as {v: string} | undefined; return r ? JSON.parse(r.v) : {}; };
const saveLater = (store: Store, l: Record<string, number>) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(LATER, JSON.stringify(l));
const verdicts = (store: Store) => new Map((store.db.prepare("SELECT job_id, details_json d FROM job_events WHERE kind='triage' ORDER BY created_at, rowid").all() as {job_id: string; d: string}[]).map(r => [r.job_id, JSON.parse(r.d)]));
// A salary range as the posting writes it ("$120,000 - $150,000", "$120K–$150K"), if it writes one.
const SALARY = /\$\s?\d{2,3}(?:,\d{3}|[kK])(?:\s?(?:-|–|to)\s?\$?\s?\d{2,3}(?:,\d{3}|[kK]))?/;

// The deck's order: the fit check's apply verdicts, then jobs not checked yet; within each, borderline levels ("Engineer
// II") after the rest, then posted in the last 4 days,
// then employers that sponsor (the posting says so, or visa filings), then fit score, then newest. Later goes last.
// Out: postings over 30 days old, anything you chose before (a prepare batch), a resume already approved, anything applied to, dismissed or not
// in the Inbox's To apply, and the fit check's skips.
export function deckOrder(store: Store, where = 'us', now = Date.now(), within = STALE, openings = sameOpenings(store), started = startedJobs(store), best = false) {
  const fit = verdicts(store), later = laterOf(store), sections = inboxSections(store);
  const chosen = best ? new Set<string>() : new Set((store.db.prepare("SELECT DISTINCT job_id FROM job_events WHERE kind='prepare_batch' UNION SELECT job_id FROM artifacts WHERE approved_at IS NOT NULL").all() as {job_id: string}[]).map(r => r.job_id));
  // An ad and the employer's posting found for it may be one opening: both are dealt, and you choose one. Once
  // you apply to one, the other is out. Choosing the posting takes the ad out; choosing the ad doesn't choose the
  // posting, so that one is still dealt.
  const done = (j: {id: string; url?: string | null}) => (openings.get(j.id) || []).some(o => sections.has(o) || (isAd(j.url) && (started.has(o) || chosen.has(o))));
  const jobs = store.jobs().filter(j => relevantJob(j) && inWhere(j, where)
    && !sections.has(j.id) && !started.has(j.id) && !chosen.has(j.id)
    && fit.get(j.id)?.verdict !== 'SKIP' && !done(j)
    && now - (j.publishedAt ?? j.firstSeenAt) <= Math.min(within, STALE));
  const key = (j: typeof jobs[number]) => { const f = fit.get(j.id), posted = j.publishedAt ?? j.firstSeenAt;
    return [later[j.id] ?? 0, f ? 0 : 1, j.seniority === 'borderline' ? 1 : 0, now - posted <= FRESH ? 0 : 1, j.sponsorship === 'explicit_yes' || f?.sponsorHistory?.points > 0 ? 0 : 1, -fitOf(f), -posted]; };
  const keys = new Map(jobs.map(j => [j.id, key(j)]));
  return jobs.sort((a, b) => { const x = keys.get(a.id)!, y = keys.get(b.id)!; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return a.id.localeCompare(b.id); });
}

// The best fits (docs/SEND-FEWER.md): a trial of sending fewer, better-matched applications. The same jobs the
// Deck deals, but only a high fit, a recent posting, one per company and none at a company already at its limit; best
// fit first. You pick each one: nothing here picks, sends or writes by itself.
export const BEST = {fit: 70, days: 14, week: 10};
// What you picked yourself, or is about to go out. Studio prepares good fits before you see them (54 of the 60 best on
//), so being started is no reason to leave a job out here, as it is in the Deck.
const taken = (store: Store) => new Set((store.db.prepare(`SELECT job_id FROM job_events WHERE kind IN ('deck_pick','best_pick')
  UNION SELECT job_id FROM auto_apply WHERE state IN ('scheduled','running','would_submit')`).all() as {job_id: string}[]).map(r => r.job_id));
const approvedResume = (store: Store, jobId: string) => !!store.db.prepare('SELECT 1 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL').get(jobId);
export function bestOrder(store: Store, where = 'us', now = Date.now(), within = STALE, openings = sameOpenings(store)) {
  const fit = verdicts(store), later = laterOf(store), names = new Map(store.jobs().map(j => [j.id, j.company])), load = companyLoads(store, id => names.get(id), now), seen = new Set<string>();
  const posted = (j: {publishedAt?: number | null; firstSeenAt: number}) => j.publishedAt ?? j.firstSeenAt;
  const sections = inboxSections(store);
  return deckOrder(store, where, now, Math.min(within, BEST.days * DAY), openings, taken(store), true)
    .filter(j => fitOf(fit.get(j.id)) >= BEST.fit && !unresolvedDispatch(store, j.id) && !alreadyApplied(store, j.id, sections))
    .sort((a, b) => (later[a.id] ?? 0) - (later[b.id] ?? 0) || fitOf(fit.get(b.id)) - fitOf(fit.get(a.id)) || posted(b) - posted(a) || a.id.localeCompare(b.id))
    .filter(j => { const k = companyKey(j.company), cap = capFor(store, j.company);
      if (seen.has(k) || (cap > 0 && (load.get(k) || 0) >= cap)) return false; seen.add(k); return true; });
}
// This week's picks, and the last two weeks' that have no message to anyone yet (a suggestion: nothing waits for it).
export function bestPicks(store: Store, now = Date.now()) {
  const rows = store.db.prepare("SELECT job_id id, min(created_at) at FROM job_events WHERE kind='best_pick' GROUP BY job_id ORDER BY at DESC").all() as {id: string; at: number}[];
  const wrote = store.db.prepare("SELECT 1 FROM messages WHERE job_id=? AND direction='out' AND state='sent' LIMIT 1");
  return {picked: rows.filter(r => r.at >= weekStart(now)).length, goal: BEST.week, taken: [...taken(store)],
    noNote: rows.filter(r => r.at >= now - 14 * DAY && !wrote.get(r.id)).map(r => store.job(r.id)).filter(j => j && j.userState !== 'dismissed' && j.availability !== 'closed_confirmed').map(j => ({id: j!.id, company: j!.company}))};
}

// What a card shows: the decision in one look.
function card(store: Store, j: any, f: any, now: number, others: string[] = []) {
  const asks = (f?.topAsks || []) as {term: string; fact?: unknown}[], sp = j.sponsorship === 'explicit_yes' ? null : sponsorFor(store, j.company, j.title, true);
  return {id: j.id, company: j.company, title: j.title, location: j.location || '', arrangement: j.arrangement, url: j.url,
    origin: j.origin ?? null, postedDays: j.publishedAt ? Math.floor((now - j.publishedAt) / DAY) : null, foundDays: Math.floor((now - j.firstSeenAt) / DAY),
    verdict: f?.verdict || null, fit: f ? fitOf(f) : null, asks: {proven: asks.filter(a => a.fact).length, total: asks.length, missing: asks.filter(a => !a.fact).map(a => a.term).slice(0, 3)},
    sponsor: j.sponsorship === 'explicit_yes' ? 'The posting says it sponsors visas' : j.sponsorship === 'conditional' ? 'The posting says sponsorship depends'
      : sp?.found ? `Files visas: ${sp.similar ? `${sp.similar.filings} for roles like this` : `${sp.filings} filing${sp.filings === 1 ? '' : 's'}`} in FY${sp.fiscalYear}` : null,
    salary: SALARY.exec(j.description || '')?.[0] || null, later: laterOf(store)[j.id] !== undefined,
    // The job that may be the same opening: choose one of the two.
    sameOpening: others.map(id => store.job(id)).filter(Boolean).map(o => ({id: o!.id, title: o!.title, ad: isAd(o!.url)}))};
}

// The next n cards. Jobs not checked yet are checked as they're dealt (the rules-based check, a second or so; nothing
// is prepared); one that comes back a skip is passed over. At most 10 checks a deal, so a deal never takes long.
export async function deal(store: Store, n = 5, where = 'us', data?: string, now = Date.now(), within = STALE, best = false) {
  const openings = sameOpenings(store), out: any[] = [], order = best ? bestOrder(store, where, now, within, openings) : deckOrder(store, where, now, within, openings); let checks = 0;
  for (const j of order) {
    if (out.length >= n) break;
    let f = verdicts(store).get(j.id);
    if (!f) { if (checks++ >= 10) continue; try { await triage(store, j.id, data, false, 'preview'); } catch { continue; } f = verdicts(store).get(j.id); if (!f || f.verdict === 'SKIP') continue; }
    // The same listing twice on a board (one New Grad role dealt twice in five) is dealt once.
    if (out.some(c => listingOf(c) === listingOf(j))) continue;
    out.push({...card(store, store.job(j.id), f, now, openings.get(j.id)), approved: best && approvedResume(store, j.id)});
  }
  return {cards: out, left: Math.max(0, order.length - out.length)};
}

// Where each job you applied to, in the Deck or the Inbox (the last 14 days), is: one lane each, the step, and where to do it.
// The lanes are Pipeline's stages (pipeline.ts), so a deck job is in the same stage on both screens; declined is the
// deck's own: jobs the fit check skipped, and closed ones.
const LANES = ['preparing', 'resume', 'needs', 'ready', 'held', 'submitted', 'interviewing', 'declined'] as const;
// The deck's limit and goal (JOB-DECK.md phase 4; fixed at 8 and 10 before): the deck stops dealing once this
// many picked jobs wait on you, and the daily goal shown beside "Picked today". Set in Settings → Auto-apply.
export const DECK_DEFAULTS = {hold: 8, goal: 10};
export function deckSettings(store: Store): {hold: number; goal: number} {
  const r = store.db.prepare("SELECT value_json v FROM app_settings WHERE key='deck'").get() as {v: string} | undefined;
  return {...DECK_DEFAULTS, ...(r ? JSON.parse(r.v) : {})};
}
export async function progress(app: FastifyInstance, store: Store, now = Date.now()) {
  // Every Apply you press, in the Deck or the Inbox (deck_pick), not only the Deck's own batches: 24 picked in
  // the Inbox never showed here. Studio's own preparing (Prepare automatic) is not a pick and stays in Pipeline.
  const rows = store.db.prepare(`SELECT job_id, details_json d FROM job_events e WHERE kind='prepare_batch' AND created_at>=? AND (json_extract(details_json,'$.batch') LIKE 'deck-%'
    OR EXISTS (SELECT 1 FROM job_events p WHERE p.job_id=e.job_id AND p.kind='deck_pick')) ORDER BY rowid DESC`).all(now - 14 * DAY) as {job_id: string; d: string}[];
  const once = rows.filter((r, i) => rows.findIndex(x => x.job_id === r.job_id) === i);
  const jobs = store.jobs(once.map(r => r.job_id)), byId = new Map(jobs.map(j => [j.id, j]));
  const states = applicationStates(store, jobs), out = [];
  const verdict = verdicts(store);
  for (const row of once) {
    const j = byId.get(row.job_id), state = states.get(row.job_id);
    if (!j || !state) continue;
    const {stage, tab, next, autoState, working} = state;
    if (['discovered', 'saved', 'preparing', 'ready'].includes(stage.stage) && (j.userState === 'dismissed' || !placeShown(j))) continue;
    const detail = JSON.parse(row.d);
    const skipped = detail.error || (verdict.get(j.id)?.verdict || detail.verdict) === 'SKIP';
    // The deck puts declined and employer-page jobs under its existing headings.
    const lane: typeof LANES[number] = skipped && tab === 'preparing' || tab === 'closed'
      ? 'declined' : tab === 'yourself' ? 'needs' : tab === 'twin' ? 'submitted' : tab;
    const target = lane === 'ready' ? autoTarget(store, j.id).url : null;
    const canRun = !!target && autoState !== 'scheduled' &&
      runControls({state: autoState, mode: autoMode(store), blocked: siteOf(target).block}).schedule;
    out.push({jobId: j.id, company: j.company, title: j.title, lane, tab, label: state.label, step: next.say,
      href: `#application/${encodeURIComponent(j.id)}/${next.section}`, since: stage.since, canRun, working: lane !== 'held' && working});
  }
  const appliedToday = store.db.prepare("SELECT count(DISTINCT job_id) n FROM job_events WHERE kind='prepare_batch' AND json_extract(details_json,'$.batch')=?").get(day(now)) as {n: number};
  // Jobs prepared anywhere (the Inbox's Prepare too) since the deck was dealt: the deck drops them from the cards it shows.
  const prepared = [...startedJobs(store)];
  return {jobs: out, appliedToday: appliedToday.n, prepared, best: bestPicks(store, now), ...deckSettings(store)};
}

// One decision. Undo puts a skipped or later job back where it was; an applied job is already being prepared, so it
// is stopped from its own page instead.
export async function decide(app: FastifyInstance, store: Store, jobId: string, action: string, data?: string, undo?: {decision: 'skip' | 'later'; previous?: string; revision?: number}) {
  const j = store.job(jobId) || fail('Job not found.', 404), later = laterOf(store);
  if (action === 'apply') {
    await prepareJobs(app, store, [jobId], data, day()); delete later[jobId]; saveLater(store, later);
    const row = store.db.prepare("SELECT job_id, details_json d FROM job_events WHERE job_id=? AND kind='prepare_batch' ORDER BY rowid DESC LIMIT 1").get(jobId) as {job_id: string; d: string};
    const [r] = await statusOf(app, store, [row]);
    return {ok: true, status: r.status, why: r.why};
  }
  // Apply on a best fit: the same as Apply, and counted in the trial, once. A job whose resume is already approved is only
  // counted: preparing it again would draft another resume and undo that approval.
  if (action === 'best') {
    const ready = approvedResume(store, jobId), r: any = ready ? {ok: true, status: 'approved'} : await decide(app, store, jobId, 'apply', data);
    if (r.status !== 'skipped' && !store.db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='best_pick'").get(jobId)) store.event(jobId, 'best_pick', {fit: fitOf(verdicts(store).get(jobId))});
    return r;
  }
  if (action === 'skip') { if (!store.userState(jobId, 'dismissed', j.userRevision)) fail('Job changed. Refresh and try again.', 409); return {ok: true, previous: j.userState, revision: j.userRevision + 1}; }
  if (action === 'later') { later[jobId] = Date.now(); saveLater(store, later); return {ok: true}; }
  if (action === 'undo') {
    if (!undo && j.userState === 'dismissed') store.userState(jobId, 'seen', j.userRevision);
    if (undo?.decision === 'skip') {
      if (j.userState !== 'dismissed' || !undo.previous || !undo.revision || !store.userState(jobId, undo.previous, undo.revision))
        fail('Job changed. Refresh before undoing the dismissal.', 409);
      return {ok: true};
    }
    delete later[jobId]; saveLater(store, later); return {ok: true};
  }
  return fail('Unknown action.');
}

export function deckRoutes(app: FastifyInstance, store: Store) {
  // Posted within: the last 24 hours, week or month (the default and the most), like Jobs' filter.
  app.get('/api/v1/deck', async req => { const q = req.query as {n?: string; where?: string; posted?: string; best?: string};
    const days = ({'1d': 1, '7d': 7, '30d': 30} as Record<string, number>)[q.posted || ''] ?? 30;
    return deal(store, Math.min(10, Math.max(1, Number(q.n) || 5)), q.where || 'us', undefined, Date.now(), days * DAY, q.best === '1'); });
  app.get('/api/v1/deck/progress', async () => progress(app, store));
  app.get('/api/v1/deck/settings', async () => deckSettings(store));
  app.put('/api/v1/deck/settings', {schema: {body: {type: 'object', additionalProperties: false, properties: {
    hold: {type: 'integer', minimum: 1, maximum: 30}, goal: {type: 'integer', minimum: 1, maximum: 60}}}}}, async req => {
    const next = {...deckSettings(store), ...(req.body as object)};
    store.db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('deck', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify(next));
    return next;
  });
  app.post('/api/v1/deck/:jobId', {schema: {body: {type: 'object', additionalProperties: false, required: ['action'], properties: {action: {type: 'string', enum: ['apply', 'best', 'skip', 'later', 'undo']}, undo: {
      type: 'object', required: ['decision'], additionalProperties: false,
      properties: {decision: {enum: ['skip','later']}, previous: {enum: ['unread','seen','saved','dismissed']}, revision: {type: 'integer', minimum: 1}},
    }}}}},
    async req => decide(app, store, (req.params as any).jobId, (req.body as any).action, undefined, (req.body as any).undo));
}
