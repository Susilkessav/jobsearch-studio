import {BETA} from './beta.ts';
// Settings → Sources (phase 4, docs/DASHBOARD-CLEANUP.md): one line per employer board with a find box, the ones
// that need a look first; then what each source finds and what is collected each day. #sources/<id> shows one board.
import React, {useState} from 'react';
import type {Source} from '../../../packages/contracts/src/index.ts';
import {call} from './call.ts';
import {FindBar, FirstFew} from './find.tsx';
import {matches} from './find-rules.ts';
import {Row, Section} from './pieces.tsx';

export const boardName = (c: string) => ({greenhouse: 'Greenhouse', ashby: 'Ashby', lever: 'Lever', workable: 'Workable', recruitee: 'Recruitee', smartrecruiters: 'SmartRecruiters'} as Record<string, string>)[c] || c;
// How often a board is checked (learned per board, weekly when it has found nothing that fits in 30 days).
const WEEK = 604800;
const pace = (s: number) => s >= WEEK ? 'checked weekly: no job that fits you in 30 days' : s >= 86400 ? `checked every ${Math.round(s / 86400)} day${s >= 172800 ? 's' : ''}` : `checked every ${Math.round(s / 3600)} h`;
const state = (s: Source) => s.access_state === 'paused' ? 'Paused' : s.runState === 'complete' ? 'Up to date' : s.runState || 'Waiting for collection';
const look = (s: Source) => !!s.error && s.access_state !== 'paused';

export function Boards({sources, part, loading, ago, empty, reload, queued, notice, fail}: {sources: Source[]; part: string; loading: boolean; ago: (at: number | null) => string; empty: React.ReactNode;
  reload: () => void; queued: (sourceId: string, taskId: string) => void; notice: (text: string) => void; fail: (text: string) => void}) {
  const [q, setQ] = useState('');
  const run = (f: () => Promise<unknown>) => () => { void f().then(reload).catch(e => fail((e as Error).message)); };
  const found = sources.filter(s => part ? s.id === part : matches(`${s.company} ${boardName(s.connector)} ${s.config.board} ${state(s)} ${s.error || ''} ${s.verified ? '' : 'link to verify'}`, q))
    .sort((a, b) => Number(look(b)) - Number(look(a)) || a.company.localeCompare(b.company));
  const bad = sources.filter(look).length, paused = sources.filter(s => s.access_state === 'paused').length, unproven = sources.filter(s => !s.verified).length;
  const row = (s: Source) => <Row key={s.id} title={s.company} say={<>{boardName(s.connector)} / {s.config.board} · {state(s)} · {ago(s.last_success_at)} · {s.count} documents{s.interval ? ` · ${pace(s.interval)}` : ''}
    {!s.verified && <span title="The employer's careers page hasn't been seen linking to this exact board"> · employer link to verify</span>}{s.error && <span className="source-error"> · {s.error}</span>}</>}>
    {(s.interval || 0) >= WEEK && <button className="text-button" onClick={run(async () => { await call(`/sources/${s.id}/keep`, 'POST', {}); notice(`${s.company}: back to every 3 hours, and kept off the weekly pace.`); })}>Check more often</button>}
    <button className="text-button" onClick={run(async () => { const r = await call(`/sources/${s.id}/refresh`, 'POST', {}); queued(s.id, r.taskId); })}>Refresh</button>
    <button className="text-button" onClick={run(() => call(`/sources/${s.id}`, 'PATCH', {state: s.access_state === 'enabled' ? 'paused' : 'enabled'}))}>{s.access_state === 'enabled' ? 'Pause' : 'Resume'}</button></Row>;
  return <Section title={`Employer boards · ${sources.length}`}
    say={<>{[bad ? `${bad} could not be read last time, listed first` : 'All read last time', paused && `${paused} paused`, unproven && `${unproven} with an employer link to verify`].filter(Boolean).join(' · ')}. Each board's pace is learned from how often it lists jobs that fit you. A failed or partial collection never closes jobs.</>}
    action={!BETA && <button className="secondary" onClick={() => void call('/sources/hn', 'POST', {}).then(() => notice('Checking HN "Who is hiring" now. Fitting companies appear under Startups in a few minutes, and their boards are followed here.')).catch(e => fail(e.message))}>Check HN Who is hiring</button>}>
    {part ? <p><a href="#sources">Show all employer boards</a></p> : sources.length > 0 && <FindBar label="Find an employer board" value={q} onChange={setQ} shown={found.length} total={sources.length}/>}
    {part && !loading && !found.length && <p>That employer board could not be found.</p>}
    {!sources.length ? empty : !part && !found.length ? <p role="status">No board matches.</p> : <FirstFew cap={25} rows={found.map(row)}/>}
  </Section>;
}
