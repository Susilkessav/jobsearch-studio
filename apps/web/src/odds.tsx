// The odds meter on Today (docs/archive/STEADY-APPLYING.md phase 9): what you sent and what it's worth in interviews,
// so silence reads as the market, not as you. The market's rate (about 3%) until you've sent 200, then your own.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {SettingRow, SideCard} from './pieces.tsx';

const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
export function OddsMeter({today}: {today?: React.ReactNode} = {}) {
  const [o, setO] = useState<any>(null);
  const load = async () => setO(await call('/odds'));
  useEffect(() => { void load().catch(() => {}); }, []);
  useLive(load, undefined, 30000);
  if (!o) return null;
  return <SideCard title="This week">
    <SettingRow num name="Sent">{o.thisWeek}</SettingRow><SettingRow num name={`Interviews that's worth, at ${o.own ? 'your' : 'about'} ${pct(o.rate)}`}>≈ {o.expectedThisWeek}</SettingRow>
    <SettingRow num name="Sent in all">{o.total}</SettingRow><SettingRow num name="Interviews expected, and real so far">≈ {o.expectedTotal} · {o.interviews}</SettingRow>
    {today && <p>{today}</p>}<p>{o.own ? 'Your own interview rate, from everything you have sent.' : `A quiet week is the market, not you: about 3 in 100 applications get an interview. Your own rate replaces this after 200 sent (${o.untilOwn} to go).`}</p>
    <p><a href="#insights">This week in Insights</a></p></SideCard>;
}
