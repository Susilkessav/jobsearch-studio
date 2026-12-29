// Today's rings: one solid ring for each daily goal Studio already keeps. A ring fills only with what you really did:
// applications and messages sent (from Today's plan), jobs picked (from the Deck). What is only waiting never fills one.
import React, {useEffect, useState} from 'react';
import {TICK} from './logo.tsx';

export type Goal = {key: 'apply' | 'reach' | 'pick'; label: string; done: number; goal: number; href: string};
const RADIUS: Record<Goal['key'], number> = {apply: 111, reach: 89, pick: 67}, C = 120;
// How much of today's goals is done, all of them together. Going past one goal doesn't make up for another.
export const together = (goals: {done: number; goal: number}[]) => Math.floor(goals.reduce((n, g) => n + Math.min(1, Math.max(0, g.done / g.goal)), 0) / Math.max(1, goals.length) * 100);
// When every ring is full the logo's tick takes the middle for a moment, then the 100% comes back. Not before all three are
// known: the Deck's count arrives a little later than the others.
const TICK_MS = 3400;
function useTick(full: boolean) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!full) return;
    setOn(true); const t = setTimeout(() => setOn(false), TICK_MS);
    return () => { clearTimeout(t); setOn(false); };
  }, [full]);
  return on;
}
// The logo's drawing, moved onto the middle of the rings and made their size.
const ON_RINGS = 'translate(120 120) scale(.6647) translate(-324 -225)';
export function Rings({goals: all}: {goals: Goal[]}) {
  const goals = all.filter(g => g.goal > 0); // a goal of 0 is no goal
  // Pointing at a ring lights up its line, and the other way round.
  const [over, setOver] = useState<Goal['key'] | null>(null);
  const point = (key: Goal['key']) => ({onMouseEnter: () => setOver(key), onMouseLeave: () => setOver(null)});
  const g = goals.find(g => g.key === over), [big, small] = g ? [`${g.done} of ${g.goal}`, g.label] : [`${together(goals)}%`, 'done today'];
  const tick = useTick(all.length === 3 && goals.every(g => g.done >= g.goal));
  return <div className={`rings${over ? ' pointing' : ''}`}>
    <svg viewBox="0 0 240 240" role="img" aria-label={`Today: ${goals.map(g => `${g.label} ${g.done} of ${g.goal}`).join(', ')}`}>
      {/* The middle: all the goals together, since the headline already counts applications; or the ring you point at; or the tick, for a moment when all are full. */}
      <g key={over || (tick ? 'tick' : 'all')} className="ring-mid" aria-hidden="true">{tick && !g ? <g transform={ON_RINGS}><path className="goal-tick" d={TICK}/></g>
        : <><text className="ring-count" x={C} y={C + 3}>{big}</text><text className="ring-name" x={C} y={C + 24}>{small}</text></>}</g>
      {/* A ring is a second way to click its line below. The keyboard and a screen reader use the line, so each goal is there once. */}
      {goals.map(g => <a key={g.key} href={g.href} tabIndex={-1} aria-hidden="true" aria-label={`${g.label} ring`} className={`ring ring-${g.key}${over === g.key ? ' on' : ''}`} {...point(g.key)}>
        <circle className="ring-hit" cx={C} cy={C} r={RADIUS[g.key]}/><circle className="ring-track" cx={C} cy={C} r={RADIUS[g.key]}/>
        {g.done > 0 && <circle className="ring-done" cx={C} cy={C} r={RADIUS[g.key]} pathLength={100} strokeDasharray={`${g.done >= g.goal ? 101 : g.done / g.goal * 100} 100` /* 101: a full ring has no seam */}/>}</a>)}
    </svg>
    <ul>{goals.map(g => <li key={g.key}><a href={g.href} className={over === g.key ? 'on' : undefined} {...point(g.key)} onFocus={() => setOver(g.key)} onBlur={() => setOver(null)}>
      <i className={`ring-dot ring-${g.key}`} aria-hidden="true"/>{g.label} <b>{g.done} of {g.goal}</b></a></li>)}</ul>
  </div>;
}
