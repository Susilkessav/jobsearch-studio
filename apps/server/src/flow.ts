// Running day to day (docs/UNIVERSAL-APPLYING.md phase 9). flow: what holds the open jobs back, and why lane C picks as few
// as it does, so 60 a day is never reached by lowering a score. daily: what changed since yesterday that you should look
// at. Both only read: nothing here starts, stops or changes a job.
import type {FastifyInstance} from 'fastify';
import {DETAILS, stopKind} from '../../../packages/contracts/src/run-codes.ts';
import {capFor, companyLoads, pausedSites, resumeHash, runSite, siteOf, SUPPORT, testedSite} from './auto.ts';
import {companyKey} from './briefs.ts';
import {openPool} from './forms.ts';
import {laneReasons, type LaneWhy} from './lanes.ts';
import {proofOf} from './pipeline.ts';
import {isAd, sameOpenings} from './resolve.ts';
import {ruleOf} from './rules.ts';
import {samples} from './samples.ts';
import type {Store} from './store.ts';
import {resumesToApprove} from './studio.ts';
import {autoTarget} from './target.ts';

const HOUR = 3600000, DAY = 24 * HOUR;
export type Hold = 'form' | 'proof' | 'limit' | 'outreach' | 'resume' | 'approve' | 'questions' | 'stopped' | 'site';

export function flow(store: Store, now = Date.now()) {
  const db = store.db, pool = openPool(store), loads = companyLoads(store, id => store.job(id)?.company, now), openings = sameOpenings(store), drafts = resumesToApprove(store);
  const queue = new Map((db.prepare('SELECT job_id, state, reason FROM auto_apply').all() as {job_id: string; state: string; reason: string | null}[]).map(r => [r.job_id, r]));
  const override = db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='company_limit_override'");
  const holds = (id: string) => {
    const j = store.job(id)!, q = queue.get(id), out: Hold[] = [], url = autoTarget(store, id).url, cap = capFor(store, j.company);
    if (isAd(j.url)) out.push('form'); else if (!url) out.push('proof');
    const others = (loads.get(companyKey(j.company)) || 0) - (['scheduled', 'running', 'would_submit'].includes(q?.state || '') ? 1 : 0);
    if (cap > 0 && others >= cap && !override.get(id)) out.push('limit');
    if (q?.state === 'waiting_outreach') out.push('outreach');
    // Until both read "No approved resume: approve its draft", when most had no draft to approve.
    if (!resumeHash(store, id)) out.push(drafts.has(id) ? 'approve' : 'resume');
    // What the last run stopped on. The other reasons are read fresh above, so an old message about them is left out.
    const rule = q?.state === 'left_for_you' && q.reason ? ruleOf(q.reason) : null;
    if (rule && ['REQUIRED-OPEN', 'NEEDS-YOU'].includes(rule.id)) out.push('questions');
    else if (rule && !rule.context && !['NOT-ON-LINKEDIN', 'COMPANY-LIMIT', 'RESUME', 'FORM-PROOF'].includes(rule.id)) out.push('stopped');
    if (url && (siteOf(url).block || !testedSite(url))) out.push('site');
    return out;
  };
  // Jobs you took out yourself are your decision, not something held back.
  const open = pool.filter(id => queue.get(id)?.state !== 'removed').map(id => ({id, holds: holds(id)}));
  const names: Record<string, {company: string; title: string}> = {};
  const list = (ids: string[]) => ids.slice(0, 25).map(id => { const j = store.job(id)!; names[id] = {company: j.company, title: j.title}; return id; });
  const by = (['form', 'proof', 'resume', 'approve', 'limit', 'outreach', 'questions', 'stopped', 'site'] as Hold[]).map(key => {
    const has = open.filter(o => o.holds.includes(key)), only = has.filter(o => o.holds.length === 1);
    return {key, jobs: has.length, only: only.length, ids: list([...only, ...has.filter(o => o.holds.length > 1)].map(o => o.id))};
  }).filter(b => b.jobs);
  const clear = open.filter(o => !o.holds.length).map(o => o.id);
  // Lane C over the last 48 hours: each job under the one reason the rule gives, "old" ones aside.
  const lane = laneReasons(store, now, pool).filter(r => r.why !== 'old' && r.why !== 'scope'), why: Partial<Record<LaneWhy, number>> = {};
  for (const r of lane) if (r.why) why[r.why] = (why[r.why] || 0) + 1;
  // Decision 9's count: nothing but Studio's own record is in the way. Not one you started, scheduled, picked or
  // reached out for, and not one a run already stopped on.
  const yours = db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind IN ('auto_scheduled','reached_out','deck_pick','prepare_batch','lane_c') LIMIT 1");
  const byStudio = lane.filter(r => r.why === 'started' && queue.get(r.id)?.state === 'waiting_resume' && !yours.get(r.id)).map(r => r.id);
  return {open: open.length, clear: {jobs: clear.length, ids: list(clear)}, holds: by,
    ads: {all: open.filter(o => o.holds.includes('form')).length, found: open.filter(o => o.holds.includes('form') && openings.has(o.id)).length},
    lane: {fresh: lane.length, picked: lane.filter(r => !r.why).length, why, byStudio: {jobs: byStudio.length, ids: list(byStudio)}}, names};
}

type Run = {id: string; job_id: string; posting_key: string | null; code: string | null; detail: string | null; started_at: number; ended_at: number | null};
export function daily(store: Store, now = Date.now()) {
  const db = store.db, platforms = SUPPORT().platforms, since = now - DAY, items: {key: string; say: string; ids: string[]}[] = [];
  const add = (key: string, ids: string[], say: (n: number) => string) => { const u = [...new Set(ids)]; if (u.length) items.push({key, say: say(u.length), ids: u.slice(0, 25)}); };
  const s = (n: number) => n === 1 ? '' : 's';
  const runs = db.prepare('SELECT id, job_id, posting_key, code, detail, started_at, ended_at FROM auto_runs WHERE started_at>=? ORDER BY started_at').all(now - 30 * DAY) as Run[];
  add('unknown', (db.prepare("SELECT job_id FROM auto_dispatches WHERE state IN ('pending','unknown') AND armed_at<?").all(now - 10 * 60000) as {job_id: string}[]).map(r => r.job_id),
    n => `${n} application${s(n)} may have been sent, with nothing to confirm it. Check with the employer.`);
  add('stuck', runs.filter(r => !r.ended_at && r.started_at < now - HOUR).map(r => r.job_id), n => `${n} run${s(n)} started over an hour ago and never ended.`);
  // A stop on a site for a reason not seen there in the 30 days before: a changed page or a new kind of wall.
  const cause = (r: Run) => `${runSite(r.posting_key, platforms)}: ${(r.detail && r.detail in DETAILS ? r.detail : r.code!).replace(/_/g, ' ')}`;
  const stops = runs.filter(r => r.code && stopKind(r.code) === 'help'), before = new Set(stops.filter(r => r.started_at < since).map(cause)), fresh = new Map<string, string[]>();
  for (const r of stops) if (r.started_at >= since && !before.has(cause(r))) fresh.set(cause(r), [...(fresh.get(cause(r)) || []), r.job_id]);
  for (const [c, ids] of fresh) add(`cause:${c}`, ids, n => `New reason to stop, ${c} (${n} job${s(n)}).`);
  // Studio pressed Submit two days or more ago, and neither a page nor an email says it arrived.
  add('unconfirmed', (db.prepare("SELECT job_id FROM auto_dispatches WHERE state IN ('confirmed','reported') AND armed_at BETWEEN ? AND ?").all(now - 14 * DAY, now - 2 * DAY) as {job_id: string}[])
    .map(r => r.job_id).filter(id => !['email', 'page'].includes(proofOf(store, id)?.level || '')), n => `${n} application${s(n)} Studio sent over two days ago ha${n === 1 ? 's' : 've'} no confirmation page or email.`);
  add('samples', samples(store, now).map(x => x.jobId), n => `${n} sample${s(n)} of what Studio sent wait${n === 1 ? 's' : ''} for your "Right?" on Today.`);
  const paused = pausedSites(store).map(p => ({site: p.site, why: p.why}));
  // Phase 9's exit: two weeks with none of these. Found by you or by Studio's own checks, so 0 also needs forms checked.
  const from = now - 14 * DAY, count = (sql: string) => (db.prepare(sql).get(from) as {n: number}).n;
  const weeks = {days: 14, runs: runs.filter(r => r.started_at >= from).length, checked: count('SELECT count(*) n FROM field_reviews WHERE at>=?'),
    wrong: count("SELECT count(*) n FROM field_reviews WHERE at>=? AND wrong_json<>'[]'") + count("SELECT count(*) n FROM job_events WHERE kind='sample_checked' AND json_extract(details_json,'$.ok')=0 AND created_at>=?"),
    twice: count("SELECT count(DISTINCT job_id) n FROM job_events WHERE kind='double_submit_risk' AND created_at>=?")};
  const names = Object.fromEntries([...new Set(items.flatMap(i => i.ids))].map(id => { const j = store.job(id); return [id, {company: j?.company || 'a job no longer in Studio', title: j?.title || ''}]; }));
  return {items, paused, weeks, names};
}

export function flowRoutes(app: FastifyInstance, store: Store, now = () => Date.now()) {
  app.get('/api/v1/insights/flow', async () => flow(store, now()));
  app.get('/api/v1/insights/daily', async () => daily(store, now()));
}
