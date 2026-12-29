// The numbers every screen shows, from the server's one definition of each (apps/server/src/counts.ts), with the same
// words and each one a link to the list it counts (whole-Studio plan phase 2).
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {SideCard} from './pieces.tsx';
import {tone} from './tones.ts';

export type Counts = {applied: number; appliedLedger: number; sent: number; sentThisWeek: number; stages: Record<string, number>; needsYou: number;
  resumes: number; toDecide: number; followupsDue: number; followupsUpcoming: number; replies: number; repliesThisWeek: number;
  state: {mode: string; tone: 'stopped' | 'paused' | 'running'; say: string; next: {say: string; href: string}}};
let last: Counts | null = null;
export function useCounts() {
  const [c, setC] = useState<Counts | null>(last);
  const load = async () => { last = await call('/counts'); setC(last); };
  useEffect(() => { void load().catch(() => {}); }, []);
  useLive(load, undefined, 3000);
  return c;
}

// The labelled numbers at Today's side, in Pipeline's own words. Each opens the list it counts.
type Link = {label: string; stage: string; href: string; n: (c: Counts) => number; later?: (c: Counts) => number};
const stage = (tab: string, label: string): Link => ({label, stage: tab, href: `#applications/${tab}`, n: c => c.stages[tab] || 0});
export const COUNT_LINKS: Link[] = [stage('needs', 'Needs you'), stage('resume', 'Resume to approve'), stage('ready', 'Ready to fill'),
  {label: 'Follow-ups due', stage: 'people', href: '#today/followups', n: c => c.followupsDue, later: c => c.followupsUpcoming}, stage('submitted', 'Submitted'),
  {label: 'To decide', stage: 'inbox', href: '#inbox', n: c => c.toDecide}];
export function CountsRow() {
  const c = useCounts();
  // A div, not <nav>: the narrow-screen sidebar rule hides every `nav b`.
  return <SideCard title="Where things stand"><div role="navigation" className="counts-row" aria-label="Where things stand">{COUNT_LINKS.map(l =>
    <a key={l.label} href={l.href}><b>{c ? l.n(c) : '…'}</b><span><i className={`stage-dot ${tone(l.stage)}`} aria-hidden="true"/>{l.label}</span>{c && !!l.later?.(c) && <small>{l.later(c)} later</small>}</a>)}</div></SideCard>;
}
