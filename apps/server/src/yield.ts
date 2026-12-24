// What each source finds (docs/JOB-COLLECTION.md phase 1): for every way a job reaches Studio, how many jobs,
// how many the fit check said to apply to, how many you submitted and heard back from, how long after the employer
// posted it Studio saw it, how many were copies of a job another source found first, and when it last found one that
// fits. Every later change to collection is judged by these numbers (Settings → Sources).
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {BOARDS} from './store.ts';
import {alertState} from './alerts.ts';
import {repliedAt} from './counts.ts';
import {PRUNE_KEEP, pruneKeep} from './poll.ts';

const LABEL: Record<string, string> = {greenhouse: 'Greenhouse boards', ashby: 'Ashby boards', lever: 'Lever boards', workable: 'Workable boards',
  recruitee: 'Recruitee boards', smartrecruiters: 'SmartRecruiters boards', simplify: 'Simplify new-grad list', vanshb03: 'vanshb03 new-grad list',
  speedyapply: 'speedyapply new-grad list', zapply: 'zapply new-grad list', 'apify-jobs': 'LinkedIn and Google ads (Apify)', posts: 'Hiring posts',
  tsenta: 'Tsenta', resolver: 'Employer search', workday: 'Workday boards (historical)',
  pasted: 'You (pasted links, side panel)', alerts: 'Job-alert emails'};
const COPY_MS = 5 * 60000;

type Sighting = {origin: string; job: string; at: number; initial?: number};
export function sourceYield(store: Store) {
  const db = store.db;
  const sightings = [
    // Boards: when the board first listed the job. What a board already had when it was first followed is "initial":
    // those were posted long before Studio could have seen them, so they don't count towards how soon it finds jobs.
    ...db.prepare(`SELECT s.connector origin, jl.job_id job, min(l.first_seen_at) at,
        min(l.first_seen_at) <= (SELECT min(l2.first_seen_at) FROM source_documents d2 JOIN listings l2 ON l2.document_id=d2.id WHERE d2.source_id=s.id) + 3600000 initial
      FROM job_listings jl JOIN listings l ON l.id=jl.listing_id JOIN source_documents d ON d.id=l.document_id JOIN sources s ON s.id=d.source_id
      WHERE s.connector IN (${BOARDS.map(b => `'${b}'`).join(',')}) GROUP BY s.connector, jl.job_id`).all(),
    // Import keys retain the discovery source even when the worker uses the shared manual posting store.
    ...db.prepare(`SELECT CASE WHEN t.entity_id='manual' AND t.input_key LIKE 'post:%' THEN 'posts'
      WHEN t.entity_id='manual' AND t.input_key LIKE 'tsenta:%' THEN 'tsenta'
      WHEN t.entity_id='manual' THEN 'pasted' ELSE t.entity_id END origin,
      j.value job, min(t.created_at) at FROM tasks t, json_each(t.payload_json,'$.jobIds') j WHERE t.kind='import' AND t.state='succeeded' GROUP BY 1, 2`).all(),
  ] as Sighting[];
  const jobs = new Map((db.prepare(`SELECT j.id, j.first_seen_at first, json_extract(v.normalized_json,'$.publishedAt') posted,
      (SELECT json_extract(details_json,'$.verdict') FROM job_events WHERE job_id=j.id AND kind='triage' ORDER BY created_at DESC LIMIT 1) verdict,
      EXISTS(SELECT 1 FROM job_events WHERE job_id=j.id AND kind IN ('submitted','submitted_earlier')) submitted
    FROM jobs j JOIN job_versions v ON v.id=(SELECT id FROM job_versions WHERE job_id=j.id ORDER BY created_at DESC LIMIT 1)`).all() as any[]).map(j => [j.id, j]));
  const answered = repliedAt(store), by = new Map<string, Sighting[]>();
  for (const sighting of sightings) {
    const source = by.get(sighting.origin);
    if (source) source.push(sighting);
    else by.set(sighting.origin, [sighting]);
  }
  return [...by].map(([origin, list]) => {
    let fit = 0, submitted = 0, replied = 0, copies = 0, lastFit = 0; const lags: number[] = [];
    for (const s of list) {
      const j = jobs.get(s.job); if (!j) continue;
      const fits = /^APPLY/.test(j.verdict || '');
      if (fits) { fit++; lastFit = Math.max(lastFit, s.at); }
      if (j.submitted) submitted++; if (answered.has(s.job)) replied++;
      if (s.at > j.first + COPY_MS) copies++;
      if (j.posted && s.at >= j.posted && !s.initial) lags.push((s.at - j.posted) / 3600000);
    }
    lags.sort((a, b) => a - b);
    return {origin, label: LABEL[origin] || origin, jobs: list.length, fit, submitted, replied, copies,
      medianHoursAfterPosting: lags.length ? Math.round(lags[Math.floor(lags.length / 2)] * 10) / 10 : null, withPostingDate: lags.length, lastFitAt: lastFit || null};
  }).sort((a, b) => b.submitted - a.submitted || b.fit - a.fit);
}

// How often each kind of board is checked now (poll.ts learns it per board).
export function checkIntervals(store: Store) {
  return store.db.prepare(`SELECT connector, min(interval_seconds) fastest, max(interval_seconds) slowest, count(*) boards FROM sources
    WHERE connector!='manual' AND access_state='enabled' GROUP BY connector`).all() as {connector: string; fastest: number; slowest: number; boards: number}[];
}

export function yieldRoutes(app: FastifyInstance, store: Store) {
  // "Check more often" on a board pruned to weekly (phase 8): back to every 3 hours now, and kept off the weekly pace;
  // the daily learning then sets its usual pace.
  app.post('/api/v1/sources/:id/keep', async (req, reply) => {
    const id = (req.params as any).id; if (!store.db.prepare('SELECT 1 FROM sources WHERE id=?').get(id)) return reply.code(404).send({error: 'No such board.'});
    const keep = {...pruneKeep(store), [id]: Date.now()};
    store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(PRUNE_KEEP, JSON.stringify(keep));
    store.db.prepare('UPDATE sources SET interval_seconds=10800, next_due_at=min(coalesce(next_due_at, ?), ?) WHERE id=?').run(Date.now(), Date.now() + 10800000, id);
    return {ok: true};
  });
  app.get('/api/v1/sources/yield', async () => { const {seen, ...alerts} = alertState(store); return {sources: sourceYield(store), intervals: checkIntervals(store), alerts}; });
}
