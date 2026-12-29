import React, {useEffect, useState} from 'react';
import {useLive} from './live.ts';
import {dayTime} from './dates.ts';

// The job's Questions step: what the last Fill left open, and what to do about each kind.
export function FillHelp({jobId}: {jobId: string}) {
  const [d, setD] = useState<any>(null);
  const load = () => fetch(`/api/v1/jobs/${jobId}/fill-help`).then(r => r.json()).then(x => { if (Array.isArray(x?.groups)) setD(x); }).catch(() => {});
  useEffect(() => { void load(); }, [jobId]);
  useLive(load, jobId);
  if (!d?.groups.length) return null;
  return <div className="checklist"><strong>The last Fill ({dayTime(d.at)}) left {d.groups.reduce((n: number, g: any) => n + g.fields.length, 0)} field(s) open</strong>
    <ul>{d.groups.map((g: any) => <li key={g.reason}>{g.reason}: <em>{g.fields.join(' · ')}</em></li>)}</ul></div>;
}
