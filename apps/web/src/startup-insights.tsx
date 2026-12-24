// Insights → Startups: what gets replies (docs/STARTUPS.md phase 8), with the ranking's weights beside it.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {FoldRow} from './pieces.tsx';

const pct = (a: number, b: number) => b ? `${Math.round(100 * a / b)}%` : '—';

export function StartupInsights() {
  const [d, setD] = useState<any>(null), [wins, setWins] = useState<any>(null);
  useEffect(() => { void call('/startups/insights').then(setD).catch(() => {}); void call('/outreach/winners').then(setWins).catch(() => {}); }, []);
  if (!d) return null;
  const table = (title: string, rows: any[]) => rows.length > 0 && <><h4>{title}</h4><div style={{overflowX: 'auto'}}><table>
    <thead><tr><th scope="col"></th><th scope="col">Touched</th><th scope="col">Replied</th><th scope="col">Reply rate</th><th scope="col">Interviewing</th><th scope="col"></th></tr></thead>
    <tbody>{rows.map(g => <tr key={g.label}><th scope="row">{g.label}</th><td>{g.touched}</td><td>{g.replied}</td><td>{pct(g.replied, g.touched)}</td><td>{g.interviewing}</td>
      <td className="provenance">{[g.tooFew && 'too few to compare', g.recent && `${g.recent} touched under 5 days ago`].filter(Boolean).join(' · ')}</td></tr>)}</tbody></table></div></>;
  return <FoldRow label="Startups: what gets replies" title={`Startups: what gets replies · last ${d.days} days`} say={d.touched ? `${d.replied} of ${d.touched} startups replied` : 'No startup touched yet'}>
    {d.touched === 0 ? <p className="provenance">No startup touched in the last {d.days} days yet: apply or write to the ones on <a href="#startups">today's list</a>.</p> : <>
      <p><strong>{d.touched}</strong> startups touched · {d.replied} replied ({pct(d.replied, d.touched)}) · {d.interviewing} interviewing{d.recent ? ` · ${d.recent} touched under 5 days ago may still answer` : ''}</p>
      {table('By where they came from', d.bySource)}{table('By path', d.byPath)}{table('By who you wrote to', d.byRole)}{table('By team size', d.bySize)}</>}
    {wins && wins.notes.length > 0 && <details className="fold" open><summary>Your notes that got replies · {wins.notes.length}{wins.medianWords ? ` · about ${wins.medianWords} words` : ''}</summary>
      <p className="provenance">The rewrite buttons use their shape (length, opener, ask) as a hint, never their facts.</p>
      <ul>{wins.notes.map((n: any) => <li key={n.id}><b>{n.name} at {n.company}</b> ({n.channel}, {n.words} words): {n.body.replace(/\s+/g, ' ').slice(0, 220)}{n.body.length > 220 ? '…' : ''}</li>)}</ul></details>}
    <details className="fold"><summary>How the daily list ranks startups</summary>
      <ul>{d.weights.map((w: any) => <li key={w.key}>{w.points > 0 ? '+' : ''}{w.points}: {w.what}</li>)}</ul>
      <p className="provenance">Compare with the reply rates above: a source or size that earns replies but ranks low is a reason to change a weight.</p></details>
  </FoldRow>;
}
