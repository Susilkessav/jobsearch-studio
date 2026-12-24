// Pilot report: per job worked through the dashboard, the time from triage to submission and where it stalled.
// Stages (R5 flow): triage -> draft written -> reviewed + linked ("Use this resume") -> submitted.
// Usage: npm run pilot-report [-- --since=2026-11-06]
import {database} from '../apps/server/src/db.ts';
import {applicationPilot} from '../apps/server/src/pilot.ts';

const since = Date.parse(process.argv.find(a => a.startsWith('--since='))?.slice(8) || '2026-11-06');
const db = database(process.env.DISCOVERY_DB);
const jobs = db.prepare(`SELECT DISTINCT e.job_id id, json_extract(v.normalized_json,'$.company') company, json_extract(v.normalized_json,'$.title') title
  FROM job_events e JOIN job_versions v ON v.job_id=e.job_id AND v.version_number=(SELECT max(version_number) FROM job_versions WHERE job_id=e.job_id)
  WHERE e.kind IN ('triage','resume_drafted') AND e.created_at>=? AND json_extract(v.normalized_json,'$.company') NOT LIKE '%test)%'
    -- not pilot jobs: ones you archived/withdrew, and AI-ban employers (no resume is generated for them)
    AND NOT EXISTS (SELECT 1 FROM job_events s WHERE s.job_id=e.job_id AND s.kind='status' AND json_extract(s.details_json,'$.status') IN ('archived','withdrawn'))
    -- nor duplicates merged into another job, or jobs you dismissed (unless you submitted them)
    AND (SELECT merged_into_id FROM jobs WHERE id=e.job_id) IS NULL
    AND (coalesce((SELECT state FROM job_user_state WHERE job_id=e.job_id), '') <> 'dismissed' OR EXISTS (SELECT 1 FROM job_events x WHERE x.job_id=e.job_id AND x.kind='submitted'))
    AND NOT EXISTS (SELECT 1 FROM job_events a WHERE a.job_id=e.job_id AND a.kind='triage' AND json_extract(a.details_json,'$.aiBan') IS NOT NULL
      AND a.created_at=(SELECT max(created_at) FROM job_events WHERE job_id=e.job_id AND kind='triage'))`).all(since) as any[];
const first = (id: string, ...kinds: string[]) => (db.prepare(`SELECT min(created_at) t FROM job_events WHERE job_id=? AND kind IN (${kinds.map(() => '?').join(',')})`).get(id, ...kinds) as any).t as number | null;
const count = (sql: string, id: string) => (db.prepare(sql).get(id) as any).n as number;
const mins = (a: number | null, b: number | null) => a && b ? Math.round((b - a) / 60000) : null;
// The Fill session that ended in the submission: Fills before it, chained back while under 30 min apart (not the
// first Fill ever, which may be a day earlier).
const session = (id: string, sub: number | null) => {
  if (!sub) return null;
  const ts = (db.prepare("SELECT created_at t FROM job_events WHERE job_id=? AND kind='autofill' AND created_at<=? ORDER BY created_at DESC").all(id, sub) as any[]).map(r => r.t as number);
  let start = ts[0] ?? null; for (const t of ts.slice(1)) { if (start! - t > 30 * 60000) break; start = t; }
  return start;
};
const rows = jobs.map(j => {
  const t = first(j.id, 'triage'), draft = first(j.id, 'resume_drafted'), link = first(j.id, 'resume_linked', 'resume_approved'), sub = first(j.id, 'submitted'); // resume_approved: an older way of approving
  const d = db.prepare("SELECT json_extract(details_json,'$.fails') f FROM job_events WHERE job_id=? AND kind='resume_drafted' ORDER BY created_at LIMIT 1").get(j.id) as any;
  const lastFill = db.prepare("SELECT json_extract(details_json,'$.summary') s FROM job_events WHERE job_id=? AND kind='autofill' ORDER BY created_at DESC LIMIT 1").get(j.id) as any;
  const fill = lastFill?.s ? JSON.parse(lastFill.s) : null;
  return {
    job: `${j.company} — ${j.title}`.slice(0, 60),
    triageToDraftMin: mins(t, draft), draftToLinkMin: mins(draft, link), linkToSubmitMin: mins(link, sub), totalMin: mins(t ?? draft, sub),
    draftFails: d?.f ? JSON.parse(d.f).length : null,
    reviewSaves: count("SELECT count(*) n FROM job_events WHERE job_id=? AND kind='resume_edited'", j.id),
    linkRefusals: count("SELECT count(*) n FROM job_events WHERE job_id=? AND kind='link_refused'", j.id),
    messagesSent: count("SELECT count(*) n FROM messages WHERE job_id=? AND state IN ('sent','bounced')", j.id),
    // Autofill (steps 6-7): share of the form's fields the last Fill completed, answers you typed, minutes on the form.
    autofillPct: fill ? Math.round(100 * (fill.filled + fill.kept) / Math.max(1, fill.filled + fill.kept + fill.needsYou)) : null,
    // Where the last Fill's values came from (logged from extension 0.8.3): KB rules / your saved answers.
    fromKb: fill?.sources ? fill.sources.kb || 0 : null, fromAnswers: fill?.sources ? fill.sources.answer || 0 : null,
    answersTyped: count("SELECT coalesce(sum(json_extract(details_json,'$.saved')),0) n FROM job_events WHERE job_id=? AND kind='answers_saved'", j.id),
    fillToSubmitMin: mins(session(j.id, sub), sub),
    // Step 9f: entry-by-entry sections (Kula): fields filled or kept / all, from the last Fill.
    profileFields: (() => { const p = db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='profile_fill' ORDER BY created_at DESC LIMIT 1").get(j.id) as any; if (!p) return null; const x = JSON.parse(p.d); return `${x.done}/${x.fields}`; })(),
    stage: sub ? 'submitted' : link ? 'linked' : draft ? 'drafted' : 'triaged',
  };
});
console.table(rows);
const done = rows.filter(r => r.totalMin !== null).map(r => r.totalMin!).sort((a, b) => a - b);
console.log(`${rows.length} pilot job(s), ${done.length} submitted. Median triage→submitted: ${done.length ? done[Math.floor(done.length / 2)] + ' min' : 'n/a'}.`);
const reasons = db.prepare(`SELECT json_extract(details_json,'$.reason') r, count(*) n FROM job_events WHERE kind='link_refused' AND created_at>=? GROUP BY r ORDER BY n DESC`).all(since);
if (reasons.length) { console.log('Link refusals:'); console.table(reasons); }
const pilot = applicationPilot(db, Date.now(), since);
console.log(`Reviewed packet dispatches: ${pilot.armed}; confirmed: ${pilot.confirmed}; user-reported: ${pilot.reported}; unresolved: ${pilot.unresolved}; aborted: ${pilot.aborted}.`);
console.log(`One-business-day confirmations: ${pilot.inTime}/${pilot.completedWindow} with a completed confirmation window. Median elapsed approval-to-confirmation: ${pilot.medianMinutes === null ? 'n/a' : `${pilot.medianMinutes} min`}.`);
if (pilot.handoffs.length) console.table(pilot.handoffs);
db.close();
