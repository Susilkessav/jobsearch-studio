// The morning sample (docs/archive/STEADY-APPLYING.md phase 6): 1 in 10 of the applications Studio submitted by itself
// in the last two days, shown on Today with what was sent (resume, letter, answers) and its proof, one question each:
// "Right?". Yes is recorded. No pauses automatic submission on that site until you resume it (Settings → Auto-apply),
// so a mistake can't repeat on every job there. It checks after sending what a veto list can't check before.
import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import type {Store} from './store.ts';
import {pauseSite, siteKey} from './auto.ts';
import {proofOf} from './pipeline.ts';

const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
const DAY = 86400000, RATE = 10;

export function samples(store: Store, now = Date.now()) {
  const db = store.db;
  // Studio's own submissions (a dispatch that reached Submit), not yours, from the last two days, each once.
  const sent = db.prepare(`SELECT d.id, d.job_id, d.url, d.packet_json, d.armed_at FROM auto_dispatches d
    WHERE d.state IN ('confirmed','reported') AND d.armed_at>=? ORDER BY d.armed_at`)
    .all(now - 2 * DAY) as {id: string; job_id: string; url: string; packet_json: string | null; armed_at: number}[];
  // Which ones: the same pick on every reload (by a hash of the dispatch), at least one when there are any; one you
  // already checked still counts toward the 1 in 10, so checking it doesn't bring up the next.
  const rank = (id: string) => createHash('sha256').update(id).digest('hex');
  const checked = (d: typeof sent[number]) => !!db.prepare(`SELECT 1 FROM job_events WHERE job_id=? AND kind='sample_checked'
    AND (json_extract(details_json,'$.dispatchId')=? OR (json_extract(details_json,'$.dispatchId') IS NULL AND created_at>=?))`)
    .get(d.job_id, d.id, d.armed_at);
  const picked = [...sent].sort((a, b) => rank(a.id).localeCompare(rank(b.id))).slice(0, Math.ceil(sent.length / RATE)).filter(d => !checked(d));
  return picked.map(d => {
    const j = store.job(d.job_id) as any, p = d.packet_json ? JSON.parse(d.packet_json) : null;
    return {jobId: d.job_id, dispatchId: d.id, company: j?.company, title: j?.title, url: d.url, site: siteKey(d.url), at: d.armed_at, proof: proofOf(store, d.job_id),
      answers: (p?.answers || []).map((a: any) => ({label: a.label, value: a.value ?? '(sensitive, approved by you)'})),
      resumePdf: p?.resumeSha256 ? `/api/v1/artifacts/${p.resumeSha256}/resume.pdf` : null, letter: !!p?.coverPdfSha256};
  });
}

export function sampleRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/samples', async () => ({samples: samples(store)}));
  app.post('/api/v1/samples/:id', {schema: {body: {type: 'object', additionalProperties: false, required: ['ok'], properties: {ok: {type: 'boolean'}, note: {type: 'string', maxLength: 500}}}}}, async req => {
    const jobId = (req.params as any).id, b = req.body as {ok: boolean; note?: string};
    const s = samples(store).find(x => x.jobId === jobId) || fail('That sample is no longer open.', 409);
    store.event(jobId, 'sample_checked', {ok: b.ok, note: b.note || null, site: s.site, dispatchId: s.dispatchId});
    if (!b.ok) pauseSite(store, s.site, `${s.company} · ${s.title}: you marked the sample wrong${b.note ? ` (${b.note})` : ''}`);
    return {ok: true, paused: b.ok ? null : s.site};
  });
}
