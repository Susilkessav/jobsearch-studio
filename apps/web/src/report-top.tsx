// The top of the report: what matters, readable in a few seconds. Big numbers with everyday names, one sentence on what they
// mean, and the weeks as bars. The detail stays below it (insights.tsx).
import React from 'react';

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
export function Figures({label, say, items, children}: {label: string; say?: string; items: [string, number, string?][]; children?: React.ReactNode}) {
  return <section className="figures" aria-label={label}><h3>{label}{say && <small> {say}</small>}</h3>
    <dl>{items.map(([name, n, color]) => <div key={name} className={color}><dt>{name}</dt><dd>{n}</dd></div>)}</dl>{children}</section>;
}
// Under ten applications a rate means nothing yet, so it isn't given.
export function meaning(all: {n: number; interview: number; interviewRate: number; tooFew?: boolean}): string {
  if (!all.n) return 'You have not sent any applications yet. Your results will show here.';
  if (all.tooFew) return 'It is too early to see a pattern. Send at least 10 applications first.';
  return all.interview ? `About ${all.interviewRate} of every 100 applications led to an interview.` : 'No application has led to an interview yet.';
}
export const wrote = (employers: number, people: number) => `${many(employers, 'reply', 'replies')} from employers. ${many(people, 'reply', 'replies')} from people you wrote to.`;

const day = (w: string) => new Date(`${w}T12:00:00`).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
export function WeekBars({weeks}: {weeks: [string, number][]}) {
  const first = weeks.findIndex(w => w[1]), last = first < 0 ? [] : weeks.slice(first).slice(-10), top = Math.max(1, ...last.map(w => w[1]));
  return <section className="week-bars" aria-label="Applications sent each week"><h3>Applications sent each week</h3>
    {last.length ? <ol>{last.map(([w, n]) => <li key={w} aria-label={`Week of ${day(w)}: ${n}`}><b aria-hidden="true">{n}</b><i aria-hidden="true" style={{height: `${n / top * 100}px`}}/><span aria-hidden="true">{day(w)}</span></li>)}</ol>
      : <p>None yet.</p>}</section>;
}
