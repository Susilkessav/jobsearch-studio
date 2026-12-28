// This week on Today (docs/archive/STEADY-APPLYING.md phase 9): what you sent, the interviews so far, and one plain sentence
// on whether that is normal, so silence reads as the market, not as you. The market's rate (about 3%) until you've sent
// 200, then your own.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {SideCard} from './pieces.tsx';
import {ReportDialog} from './report-dialog.tsx';
import {Momentum} from './momentum.tsx';

type Odds = {thisWeek: number; total: number; interviews: number; rate: number; own: boolean; expectedTotal: number};
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
// Short sentences and everyday words, one idea each: many people reading this don't have English as a first language.
export function oddsLine(o: Odds): string {
  const sent = many(o.total, 'application'), usual = Math.round(o.expectedTotal);
  if (o.own) return o.interviews ? `You get about 1 interview for every ${many(Math.round(1 / o.rate), 'application')}.` : `You sent ${sent}. You have no interviews yet.`;
  const most = usual ? `Most people get about ${many(usual, 'interview')} from ${sent}.` : 'Most people send about 33 applications to get 1 interview.';
  if (o.interviews > usual) return `You are doing well. ${most} You got ${o.interviews}.`;
  if (!o.interviews) return `No interviews yet. ${usual ? 'Keep going.' : 'This is normal.'} ${most}`;
  return o.interviews === usual ? `You are on track. ${most}` : `Keep going. ${most} You got ${o.interviews} so far.`;
}
export function OddsMeter({held = 0}: {held?: number}) {
  const [o, setO] = useState<Odds | null>(null), [report, setReport] = useState(false), [weeks, setWeeks] = useState<[string, number][]>([]);
  const load = async () => setO(await call('/odds'));
  useEffect(() => { void load().catch(() => {}); void call('/insights').then(d => setWeeks(Object.entries(d.submittedPerWeek || {}) as [string, number][])).catch(() => {}); }, []);
  useLive(load, undefined, 30000);
  if (!o) return null;
  // The report sits outside the card, so the card's small sizes don't reach into it.
  return <><SideCard title="This week"><div className="week-card">
    <Momentum weeks={weeks} now={o.thisWeek}/>
    <p>{oddsLine(o)}</p>
    {held > 0 && <p>{many(held, 'job')} {held === 1 ? 'is' : 'are'} waiting. You already applied enough times to {held === 1 ? 'this company' : 'these companies'} for now.</p>}
    <button type="button" aria-haspopup="dialog" onClick={() => setReport(true)}>See full report</button></div></SideCard>
    {report && <ReportDialog close={() => setReport(false)}/>}</>;
}
