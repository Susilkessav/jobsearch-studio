// What each source finds: Settings → Sources, from /api/v1/sources/yield. Jobs, the ones that fit, what you
// submitted and heard back from, how soon after posting Studio saw them, copies of jobs another source found first,
// and when the source last found one that fits; then how often each kind of board is checked now.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {FoldRow} from './pieces.tsx';

type Row = {origin: string; label: string; jobs: number; fit: number; submitted: number; replied: number; copies: number;
  medianHoursAfterPosting: number | null; withPostingDate: number; lastFitAt: number | null};
const hours = (h: number | null) => h === null ? '—' : h < 1 ? 'under an hour' : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`;
const ago = (t: number | null) => { if (!t) return 'never'; const d = Math.floor((Date.now() - t) / 86400000); return d < 1 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
const every = (s: number) => s % 86400 === 0 ? (s === 86400 ? 'daily' : `${s / 86400} days`) : `${s / 3600} h`;

export function SourceYield() {
  const [d, setD] = useState<{sources: Row[]; intervals: {connector: string; fastest: number; slowest: number; boards: number}[];
    alerts?: {at?: number; emails?: number; imported?: number; closed?: number; error?: string}} | null>(null);
  useEffect(() => { void call('/sources/yield').then(setD).catch(() => {}); }, []);
  if (!d) return null;
  return <FoldRow label="What each source finds" title="What each source finds" say={`${d.sources.length} sources · ${d.sources.reduce((n, r) => n + r.fit, 0)} jobs that fit, ${d.sources.reduce((n, r) => n + r.submitted, 0)} submitted${d.alerts?.error ? ' · job-alert emails could not be read' : ''}`}><div className="source-yield">
    <p className="provenance">All time. "Found after posting" is the middle of how long after the employer posted a job Studio saw it (only jobs whose posting date is known). A copy is a job another source found first.</p>
    <div style={{overflowX: 'auto'}}><table><thead><tr><th scope="col">Source</th><th scope="col">Jobs</th><th scope="col">Fit</th><th scope="col">Submitted</th><th scope="col">Employer replies</th>
      <th scope="col">Found after posting</th><th scope="col">Copies</th><th scope="col">Last fitting job</th></tr></thead>
      <tbody>{d.sources.map(r => <tr key={r.origin}><th scope="row">{r.label}</th><td>{r.jobs}</td><td>{r.fit}</td><td>{r.submitted}</td><td>{r.replied}</td>
        <td title={`${r.withPostingDate} jobs with a posting date`}>{hours(r.medianHoursAfterPosting)}</td><td>{r.copies}</td><td>{ago(r.lastFitAt)}</td></tr>)}</tbody></table></div>
    {d.intervals.length > 0 && <p className="provenance">Checked now: {d.intervals.map(i => `${i.boards} ${i.connector} board${i.boards === 1 ? '' : 's'} every ${i.fastest === i.slowest ? every(i.fastest) : `${every(i.fastest)} to ${every(i.slowest)}`}`).join(' · ')}.
      Each board's pace is learned daily from how often it posts roles that fit you; the new-grad lists are read hourly, 7am to 11pm.</p>}
    {d.alerts?.at && <p className="provenance">Job-alert emails (Gmail, read-only, every 15 minutes): {d.alerts.error ? <strong>{d.alerts.error}</strong>
      : <>{d.alerts.emails || 0} alert{d.alerts.emails === 1 ? '' : 's'} read, {d.alerts.imported || 0} job{d.alerts.imported === 1 ? '' : 's'} imported{d.alerts.closed ? `, ${d.alerts.closed} that only open on LinkedIn, Indeed or similar left for you` : ''}; last checked {new Date(d.alerts.at).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'})}.</>}</p>}
  </div></FoldRow>;
}
