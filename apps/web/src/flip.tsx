import {JOB_LETTER_SCOPE} from './cover-review.tsx';
// The flip card (docs/archive/STEADY-APPLYING.md phase 5): every application waiting on your approval, one card at a
// time, showing only what you haven't approved before. Enter approves the resume, letter and filled form together and
// runs it; S skips to the next card. One line on Pipeline until opened.
import React, {useEffect, useState} from 'react';
import {call, remembered} from './call.ts';
import {useLive} from './live.ts';
import {matches} from './find-rules.ts';
import {OneAtATime} from './pieces.tsx';
import {workspaceShortcut} from './shortcuts.ts';

type Card = {jobId: string; company: string; title: string; url: string | null;
  resume: {texSha256: string; reviewVersion?: string; reworded: {fact: string; now: string; approved: string}[]; ok: boolean; fails: string[]; mode: string | null} | null;
  letter: {text: string; textSha: string; fails: string[]; fromBank: boolean} | null; packet: {id: string} | null; again?: boolean;
  progress?: {id: string; intent: {packetId?: string; run?: boolean}; result: {approved: string[]; step?: string; error?: string}};
  answers: {reused: number; fresh: {label: string; value: string | null; status: string; required: boolean; sensitive: boolean; note: string | null}[]}};

// start: open at once (Today → Resumes); on Pipeline it is one line until you press Start.
export function FlipCards({query = '', start = false}: {query?: string; start?: boolean}) {
  const [cards, setCards] = useState<Card[] | null>(() => remembered(`/flip?q=${encodeURIComponent(query)}`)?.cards ?? null), [open, setOpen] = useState(start), [skipped, setSkipped] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(''), [done, setDone] = useState(0);
  const [more, setMore] = useState(false);
  const load = async () => { const r = await call(`/flip?q=${encodeURIComponent(query)}`); setCards(r.cards); setMore(!!r.more); };
  useEffect(() => { if (open) void load().catch(e => setMsg(e.message)); }, [open, query]);
  useLive(async () => { if (open && !busy) await load(); }, undefined, 5000);
  const matching = (cards || []).filter(c => matches(`${c.company} ${c.title}`, query));
  const list = matching.filter(c => !skipped.includes(c.jobId)), c = list[0];
  const [partial, setPartial] = useState<{jobId: string; value: NonNullable<Card['progress']>}>();
  const progress = partial && partial.jobId === c?.jobId ? partial.value : c?.progress;
  const willRun = progress ? progress.intent.run !== false && !progress.intent.packetId && !c?.again : !c?.packet && !c?.again;
  const blocked = !!c && (!!c.resume && (!c.resume.ok || c.resume.fails.length > 0) || !!c.letter?.fails.length);
  const approve = async () => {
    if (!c || busy || (blocked && !progress)) return; setBusy(true); setMsg('');
    try {
      const r = await call(`/flip/${c.jobId}/approve`, 'POST', progress ? {resumeId: progress.id} : {...(c.resume ? {texSha256: c.resume.texSha256, reviewVersion: c.resume.reviewVersion} : {}), ...(c.letter ? {letterSha: c.letter.textSha} : {}), ...(c.packet ? {packetId: c.packet.id} : {})});
      if (r.ok === false) {
        const intent = progress?.intent || {packetId: c.packet?.id, run: !c.again};
        setPartial({jobId: c.jobId, value: {id: r.resumeId, intent, result: r}});
        return;
      }
      setPartial(undefined);
      setDone(n => n + 1); setMsg(`${c.company}: approved ${r.approved.join(', ')}${r.ran ? '. Run scheduled' : r.again ? '. It was sent or cleared to send before, so it does not run: open the job and press Run or Schedule to send it again' : ''}.`); setSkipped(s => [...s, c.jobId]); await load();
    } catch (e) { setMsg(`${c.company}: ${(e as Error).message}`); } finally { setBusy(false); }
  };
  const forget = async () => {
    if (!c || !progress || busy) return;
    setBusy(true);
    try { await call(`/flip/${c.jobId}/forget/${progress.id}`, 'POST', {}); setPartial(undefined); await load(); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (!workspaceShortcut(e)) return;
      if (e.key === 'Enter') { e.preventDefault(); void approve(); } if (e.key === 's' && c && !busy) { setPartial(undefined); setSkipped(s => [...s, c.jobId]); } };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  });

  if (!open) return <section className="sweep"><div className="section-title"><h2>Approve one card at a time <span>{cards ? matching.length : ''}</span></h2>
    <span>Each card shows only what's new: reworded bullets, a letter, answers you haven't given · <button className="primary" onClick={() => setOpen(true)}>Start</button></span></div></section>;
  if (!c) return <section className="one" aria-label="Approve one card at a time">{msg && <p role="status" className="banner notice">{msg}</p>}
    <p role="status">{cards ? 'Nothing left to approve.' : msg ? 'Could not load cards.' : 'Loading cards…'}</p>
    <div className="detail-actions"><button className="secondary" onClick={() => setOpen(false)}>Close</button></div></section>;
  const skip = () => { setPartial(undefined); setSkipped(s => [...s, c.jobId]); };
  return <OneAtATime label="Approve one card at a time" page={c.jobId} at={done + 1} total={`${done + list.length}${more ? '+' : ''}`} keys={`Enter approves${willRun ? ' and queues a run' : ''}, S skips`} message={msg}
    about={<><h2>{c.company} · {c.title}</h2><p>{[c.resume && 'resume', c.letter && 'letter', c.packet && 'filled form'].filter(Boolean).join(' + ')} to approve{done > 0 && ` · ${done} approved so far`}</p>
      {progress && <p role="status">{progress.result.approved.length ? `Saved: ${progress.result.approved.join(', ')}. ` : ''}
        {progress.result.error && `${progress.result.step}: ${progress.result.error}`}</p>}
      {c.again && <p className="banner notice">This application was sent or cleared to send before. Approving doesn't start it: to send it again, open the job and press Run or Schedule.</p>}
      {blocked && <p className="provenance">Something fails a check: fix it on the job first.</p>}</>}
    actions={<>
      <button className="primary" data-do="go" disabled={busy || (blocked && !progress)} onClick={() => void approve()}>{busy ? 'Approving…' : progress ? willRun ? 'Retry remaining steps and run' : 'Retry remaining steps' : willRun ? 'Approve and run' : 'Approve shown materials'}</button>
      {progress && <button disabled={busy} onClick={() => void forget()}>Review current version</button>}
      <button className="secondary" data-do="skip" disabled={busy} onClick={skip}>Skip</button>
      <a href={`#application/${c.jobId}`}>Open the job</a>{c.url && <a href={c.url} target="_blank" rel="noreferrer">Posting ↗</a>}
      <button className="text-button" onClick={() => setOpen(false)}>Close</button></>}>
    <div className="flip-card">
      {c.resume && <>
        <h3>Resume</h3>
        {c.resume.fails.map(f => <p key={f} role="alert">{f}</p>)}
        {c.resume.reworded.length ? <ul className="flip-diff">{c.resume.reworded.map(r => <li key={r.fact + r.now}><ins>{r.now}</ins><del>{r.approved}</del></li>)}</ul>
          : <p className="provenance">Every bullet is in the wording you approved.</p>}
        <details><summary>See the PDF</summary><iframe className="queue-pdf" title={`Resume for ${c.company}`} src={`/api/v1/jobs/${c.jobId}/draft.pdf?v=${c.resume.texSha256.slice(0, 8)}#view=FitH&toolbar=0`}/></details>
      </>}
      {c.letter && <><h3>Cover letter{c.letter.fromBank ? ' (from your bank, needs a look)' : ''}</h3>
        {c.letter.fails.map(f => <p key={f} role="alert">{f}</p>)}<p className="provenance">{JOB_LETTER_SCOPE}</p><blockquote className="flip-letter">{c.letter.text}</blockquote></>}
      <h3>Form answers</h3>
      <p className="provenance">{c.answers.reused} answered as you have before{c.answers.fresh.length ? `; ${c.answers.fresh.length} new:` : '; nothing new.'}</p>
      {c.answers.fresh.length > 0 && <ul className="flip-answers">{c.answers.fresh.map(a => <li key={a.label}><b>{a.label}</b> {a.value ? <span>{a.value}</span> : <em>{a.required ? 'open, required: answer it on the job' : 'open'}</em>}{a.note ? <small> · {a.note}</small> : null}</li>)}</ul>}
    </div>
  </OneAtATime>;
}
