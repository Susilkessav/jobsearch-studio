// The morning sample (docs/archive/STEADY-APPLYING.md phase 6): 1 in 10 of what Studio submitted by itself, one at a
// time, with what was sent and how sure Studio is it arrived. "Right?" Yes records it; No pauses automatic submission
// on that site until you resume it in Settings → Auto-apply. Hidden when there's nothing to check.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FoldRow} from './pieces.tsx';
import {dayTime} from './dates.ts';

export function MorningSample() {
  const [list, setList] = useState<any[] | null>(null), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false), [note, setNote] = useState('');
  const load = async () => setList((await call('/samples')).samples);
  useEffect(() => { void load().catch(() => setList([])); }, []);
  useLive(load, undefined, 10000);
  const s = list?.[0];
  if (!s) return msg ? <p role="status" className="provenance">{msg}</p> : null;
  const answer = (ok: boolean) => async () => { setBusy(true);
    try { const r = await call(`/samples/${s.jobId}`, 'POST', {ok, ...(note.trim() ? {note: note.trim()} : {})}); setNote('');
      setMsg(ok ? `${s.company}: thanks, recorded as right.` : `${s.company}: recorded. Automatic submission on ${r.paused} is paused; resume it in Settings → Auto-apply.`); await load(); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); } };
  const body = <>
    <div className="section-title"><h2>Check one Studio sent <span>{list!.length}</span></h2><span>1 in 10 of what Studio submitted by itself, so a mistake can't repeat unseen</span></div>
    {msg && <p role="status" className="provenance">{msg}</p>}
    <article className="evidence">
      <div><strong>{s.company} · {s.title}</strong><span>{dayTime(s.at)} · {s.proof?.say || 'no confirmation yet'}</span></div>
      <ul className="flip-answers">{s.answers.map((a: any) => <li key={a.label}><b>{a.label}</b> <span>{a.value}</span></li>)}</ul>
      <p className="provenance">{s.resumePdf ? <a href={s.resumePdf} target="_blank" rel="noreferrer">The resume it sent ↗</a> : 'Resume: the approved one'}{s.letter ? ' · with your cover letter' : ''} · <a href={s.url} target="_blank" rel="noreferrer">The employer page ↗</a></p>
      <input aria-label="What was wrong (optional)" placeholder="What was wrong? (optional)" value={note} onChange={e => setNote(e.target.value)}/>
      <div className="detail-actions"><b>Right?</b>
        <button className="primary" disabled={busy} onClick={answer(true)}>Yes</button>
        <button className="secondary" disabled={busy} onClick={answer(false)}>No, pause {s.site}</button></div>
    </article></>;
  return <FoldRow label="Check one Studio sent" title={`Check one Studio sent: ${s.company}`} say={`${list!.length} waiting for your Right?`}>{body}</FoldRow>;
}
