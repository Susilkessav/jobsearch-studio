// This week on Today (docs/archive/STEADY-APPLYING.md phase 9): what you sent, the interviews so far, and one plain sentence
// on whether that is normal, so silence reads as the market, not as you. The market's rate (about 3%) until you've sent
// 200, then your own.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {SideCard} from './pieces.tsx';
import {ReportDialog} from './report-dialog.tsx';
import {Momentum} from './momentum.tsx';

type Odds = {thisWeek: number; total: number; interviews: number; rate: number; own: boolean; expectedTotal: number; expectedThisWeek: number; usualThisWeek: number};
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
// Short sentences and everyday words, one idea each: many people reading this don't have English as a first language.
export function oddsLine(o: Odds): string {
  // Under one whole expected interview, rounding up would promise one too early (17 applications are worth half of one).
  const sent = many(o.total, 'application'), usual = o.expectedTotal < 1 ? 0 : Math.round(o.expectedTotal);
  if (o.own) return o.interviews ? `You get about 1 interview for every ${many(Math.round(1 / o.rate), 'application')}.` : `You sent ${sent}. You have no interviews yet.`;
  const most = usual ? `Most people get about ${many(usual, 'interview')} from ${sent}.` : 'Most people send about 33 applications to get 1 interview.';
  if (o.interviews > usual) return `You are doing well. ${most} You got ${o.interviews}.`;
  if (!o.interviews) return `No interviews yet. ${usual ? 'Keep going.' : 'This is normal.'} ${most}`;
  return o.interviews === usual ? `You are on track. ${most}` : `Keep going. ${most} You got ${o.interviews} so far.`;
}
// What this week's applications are worth. Until your own applications have led to an interview your own rate is nothing,
// which says nothing about this week, so the usual rate is used and named.
export function weekLine(o: Pick<Odds, 'thisWeek' | 'own' | 'rate' | 'expectedThisWeek' | 'usualThisWeek'>): string {
  if (!o.thisWeek) return 'Interviews to expect from this week: none yet, nothing is sent.';
  const mine = o.own && o.rate > 0;
  return `Interviews to expect from this week: about ${mine ? o.expectedThisWeek : o.usualThisWeek}, at ${mine ? 'your own rate' : 'the usual 3 in 100'}.`;
}
// The odds and the report's figures, read once for this card and What to know. They reload together, so the number, its
// line and the insights never disagree for long.
let last: {odds: Odds; insights: any} | null = null;
export function useWeek() {
  const [w, setW] = useState(last);
  const load = async () => { const [odds, insights] = await Promise.all([call('/odds'), call('/insights').catch(() => last?.insights)]); setW(last = {odds, insights}); };
  useEffect(() => { void load().catch(() => {}); }, []);
  useLive(load, undefined, 30000);
  return w;
}
// said: What to know already says there are no interviews yet, beside what to do about it.
export function OddsMeter({week, held = 0, said = false}: {week: ReturnType<typeof useWeek>; held?: number; said?: boolean}) {
  const [report, setReport] = useState(false), o = week?.odds;
  if (!o) return null;
  const weeks = Object.entries(week.insights?.submittedPerWeek || {}) as [string, number][];
  // The report sits outside the card, so the card's small sizes don't reach into it.
  return <><SideCard title="This week"><div className="week-card">
    <Momentum weeks={weeks} now={o.thisWeek}/>
    {!(said && o.own && !o.interviews) && <p>{oddsLine(o)}</p>}
    <p>{weekLine(o)}</p>
    {held > 0 && <p>{many(held, 'job')} on hold. Studio limits how many applications go to one company at a time.</p>}
    <button type="button" aria-haspopup="dialog" onClick={() => setReport(true)}>See full report</button></div></SideCard>
    {report && <ReportDialog close={() => setReport(false)}/>}</>;
}
