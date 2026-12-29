// Applications sent, week by week, as one line. Move along it and the big number becomes that week's.
import React, {useState} from 'react';

const day = (w: string) => new Date(`${w}T12:00:00`).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
export function Momentum({weeks, now}: {weeks: [string, number][]; now: number}) {
  const [at, setAt] = useState<number | null>(null), last = weeks.slice(-12), n = last.length;
  const top = Math.max(1, ...last.map(w => w[1])), x = (i: number) => n < 2 ? 0 : i / (n - 1) * 100, y = (v: number) => 92 - v / top * 80;
  const i = at ?? n - 1, points = last.map(([, v], k) => `${x(k).toFixed(2)} ${y(v).toFixed(2)}`);
  return <div className="momentum">
    <strong>{at === null ? now : last[at][1]}</strong><span>{at === null ? 'applications sent this week' : `sent, week of ${day(last[at][0])}`}</span>
    {n > 1 && <div className="momentum-line" onPointerLeave={() => setAt(null)} onPointerMove={e => { const b = e.currentTarget.getBoundingClientRect();
      setAt(Math.max(0, Math.min(n - 1, Math.round((e.clientX - b.left) / b.width * (n - 1))))); }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`Applications sent each week: ${last.map(([w, v]) => `${day(w)}, ${v}`).join('; ')}`}>
        {/* This week isn't over, so its line is dotted: a low point there is not a fall. */}
        <path className="momentum-path" d={`M${points.slice(0, -1).join('L')}`}/><path className="momentum-path so-far" d={`M${points.slice(-2).join('L')}`}/></svg>
      <i style={{left: `${x(i)}%`, top: `${y(last[i][1])}%`}} aria-hidden="true"/></div>}
  </div>;
}
