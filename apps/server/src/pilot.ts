import {addBusinessDays} from './tracking.ts';
import type {Store} from './store.ts';

const DAY = 86_400_000;

export function applicationPilot(db: Store['db'], now = Date.now(), since = now - 14 * DAY) {
  const attempts = db.prepare(`SELECT d.state, d.armed_at AS armedAt, json_extract(d.packet_json,'$.approvedAt') AS approvedAt,
    (SELECT min(e.created_at) FROM job_events e WHERE e.job_id=d.job_id AND e.kind='submitted'
      AND json_extract(e.details_json,'$.dispatchId')=d.id) AS receiptAt
    FROM auto_dispatches d WHERE d.armed_at>=? AND d.armed_at<=? AND json_type(d.packet_json,'$.approvedAt')='integer'`).all(since, now) as {
      state: string; armedAt: number; approvedAt: number; receiptAt: number | null;
    }[];
  const completedWindow = attempts.filter(row => row.state !== 'aborted' && addBusinessDays(row.armedAt, 1) <= now);
  const inTime = completedWindow.filter(row => row.state === 'confirmed' && row.receiptAt !== null
    && row.receiptAt >= row.armedAt && row.receiptAt <= addBusinessDays(row.armedAt, 1)).length;
  const elapsed = attempts.flatMap(row => row.state === 'confirmed' && row.receiptAt !== null
    && row.receiptAt >= row.armedAt && row.armedAt >= row.approvedAt ? [(row.receiptAt - row.approvedAt) / 60_000] : [])
    .sort((a, b) => a - b);
  const midpoint = Math.floor(elapsed.length / 2);
  const medianMinutes = elapsed.length ? Math.round((elapsed[midpoint] + elapsed[Math.floor((elapsed.length - 1) / 2)]) / 2) : null;
  const count = (state: string) => attempts.filter(row => row.state === state).length;
  const handoffs = db.prepare(`SELECT coalesce(json_extract(details_json,'$.reason'),'No reason recorded') AS reason, count(*) AS count
    FROM job_events WHERE kind='auto_apply' AND json_extract(details_json,'$.outcome')='left_for_you' AND created_at BETWEEN ? AND ?
    GROUP BY reason ORDER BY count DESC, reason`).all(since, now) as {reason:string; count:number}[];
  return {since, through: now, armed: attempts.length, confirmed: count('confirmed'), reported: count('reported'),
    unresolved: count('pending') + count('unknown'), aborted: count('aborted'), completedWindow: completedWindow.length,
    inTime, medianMinutes, handoffs};
}
