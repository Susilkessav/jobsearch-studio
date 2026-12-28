import {prepareApplication, preparationMessage} from './prepare.tsx';
import {setJobState} from './act.tsx';
// Inbox, one posting at a time: what it is, what it requires and whether your facts back it, and three choices with
// one key each: Apply (Studio prepares everything), Skip (out of the Inbox), Later (next one). Enter opens it beside.
import React, {useEffect, useState} from 'react';
import {matchText} from './requirements.tsx';
import {call} from './call.ts';
import {label, sponsorshipLabel} from './labels.ts';
import {workspaceShortcut} from './shortcuts.ts';
import {OneAtATime} from './pieces.tsx';

const STATUS: Record<string, string> = {met: '✓', partial: '½', gap: '✗', check: '?', ignored: '–'};

export function Triage({jobs, done}: {jobs: any[]; done: () => void}) {
  const [at, setAt] = useState(0), [req, setReq] = useState<any>(null), [d, setD] = useState<any>(null), [busy, setBusy] = useState(''), [msg, setMsg] = useState(''), [gone, setGone] = useState<Set<string>>(new Set());
  const left = jobs.filter(j => !gone.has(j.id)), job = left[Math.min(at, left.length - 1)];
  useEffect(() => {
    setReq(null); setD(null); if (!job) return;
    void call(`/jobs/${job.id}/requirements`).then(setReq).catch(() => setReq(false));
    void call(`/jobs/${job.id}`).then(setD).catch(() => {});
  }, [job?.id]);
  const act = (name: string, f: () => Promise<string>) => async () => {
    if (!job || busy) return; setBusy(name); setMsg('');
    try { setMsg(await f()); setGone(g => new Set([...g, job.id])); done(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); }
  };
  // Apply is your pick (one Apply for the Inbox and the old Deck): prepared, and its Truthful resume approved
  // by rule when every bullet is in your approved wording (lanes.ts approveByRule).
  const apply = act('apply', async () => preparationMessage(await prepareApplication(job.id)));
  const skip = act('skip', async () => {
    await setJobState(job, 'dismissed', undefined, () => {
      setGone(g => new Set([...g].filter(id => id !== job.id)));
      done();
    });
    return `Skipped ${job.company} · ${job.title}.`;
  });
  const later = () => setAt(i => (i + 1) % Math.max(1, left.length));
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (!workspaceShortcut(e)) return;
      const k = e.key.toLowerCase();
      if (k === 'a') void apply(); else if (k === 's') void skip(); else if (k === 'l') later(); else if (k === 'enter' && job) location.hash = `#application/${job.id}`; };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  });
  if (!job) return <div className="empty"><p>Nothing left to triage in this list.</p>{msg && <p role="status">{msg}</p>}</div>;
  const s = req?.summary;
  return <OneAtATime label="One at a time" page={job.id} at={at + 1} total={left.length} keys="A apply, S skip, L later, Enter open it beside the list" message={msg} about={<>
    <div className="job-company">{job.company} · {label(job.family)} · {job.location || 'Location unstated'} · {label(job.arrangement)}</div>
    <h2>{job.title}</h2>
    <div className="job-tags"><span className="pill neutral">{sponsorshipLabel(job.sponsorship)}</span><span className="pill neutral">{label(job.seniority)}</span>
      {job.fitVerdict && <span className={`pill ${job.fitVerdict === 'SKIP' ? 'muted' : 'green'}`}>Fit check: {job.fitVerdict.toLowerCase().replace(/-/g, ' ')}</span>}</div></>} actions={<>
      <button className="primary" data-do="go" disabled={!!busy} onClick={apply}>{busy === 'apply' ? 'Preparing…' : 'Apply (A)'}</button>
      <button data-do="skip" disabled={!!busy} onClick={skip}>{busy === 'skip' ? 'Skipping…' : 'Skip (S)'}</button>
      <button data-do="later" disabled={!!busy || left.length < 2} onClick={later}>Later in this list (L)</button>
      <a href={`#application/${job.id}`}>Open it (Enter)</a></>}>
    {req === null ? <p role="status">Reading what it requires…</p> : req && <>
      <p>{matchText(s)}{s.preferredMet ? ` Preferred you have: ${s.preferredMet}.` : ''}</p>
      <ul className="triage-lines">{req.required.slice(0, 8).map((x: any) => <li key={x.key} className={x.status}><b>{STATUS[x.status] || '·'}</b> {x.line}{x.gaps.length ? <small> · no exposure: {x.gaps.join(', ')}</small> : null}</li>)}</ul>
    </>}
    {d?.job?.description && <details><summary>The posting</summary><pre className="description">{d.job.description}</pre></details>}
  </OneAtATime>;
}
