import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';

const NAMES: Record<string, string> = {product: 'Product', stage: 'Funding stage', funding: 'Funding', teamSize: 'Team size', founded: 'Founded', headquarters: 'Headquarters'};
const when = (t: number) => new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric', year: 'numeric'});

// Company brief: sourced facts (each with its quote and source), the stack from the postings, likely interview
// questions, your links and notes. One brief per company, shared by all its jobs.
export function CompanyBrief({jobId}: {jobId: string}) {
  const [b, setB] = useState<any>(null), [busy, setBusy] = useState(''), [msg, setMsg] = useState(''), [link, setLink] = useState(''), [notes, setNotes] = useState<string | null>(null);
  const load = async () => { const d = await call(`/jobs/${jobId}/brief`); setB(d); setNotes(null); };
  useEffect(() => { void load().catch(e => setMsg(e.message)); }, [jobId]);
  // A brief written in the background shows up by itself; not while you're editing its notes or a button is working.
  const quiet = notes === null && !busy;
  useLive(() => quiet ? load() : undefined, jobId);
  const act = (name: string, fn: () => Promise<any>, done = '') => async () => { setBusy(name); setMsg(''); try { setB(await fn()); if (name === 'notes') setNotes(null); setMsg(done); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); } };
  if (!b) return null;
  const br = b.brief, src = (id: string) => b.sources.find((s: any) => s.id === id);
  return <div className="resume-panel">
    <h3>Company brief · {b.company}{br?.startup ? ' · startup' : ''}</h3>
    {!br && <p className="hint-inline">No brief yet. It reads {b.company}’s own site, any links you add below and its postings. A fact is shown only if its exact quote is in one of those sources.</p>}
    {br && <>
      {Object.keys(NAMES).map(k => { const f = br.facts[k], s = f && src(f.source); return <div className="evidence" key={k}>
        <div><strong>{NAMES[k]}</strong><span>{f ? (s?.kind === 'posting' ? 'from a posting' : s?.url ? new URL(s.url).hostname : f.source) : 'not found in sources'}</span></div>
        {f && <blockquote>{f.value}{'\n'}<small>“{f.quote}”{s?.url && <> · <a href={s.url} target="_blank" rel="noreferrer">source</a></>}</small></blockquote>}
      </div>; })}
      {br.dropped?.length > 0 && <p className="hint-inline">Left out because no source states it outright (its quote was missing or didn’t say it): {br.dropped.map((k: string) => NAMES[k]).join(', ')}.</p>}
      {br.stack.length > 0 && <div className="evidence"><div><strong>Stack in their postings</strong><span>{br.jobs} posting{br.jobs === 1 ? '' : 's'}</span></div>
        <blockquote>{br.stack.map((t: any) => t.postings > 1 ? `${t.term} ×${t.postings}` : t.term).join(' · ')}</blockquote></div>}
      {br.read?.length > 0 && <p className="provenance">The researcher also chose to read: {br.read.map((u: string) => <a key={u} href={u} target="_blank" rel="noreferrer">{u.replace(/^https?:\/\//, '')} </a>)}</p>}
      {br.interviewQuestions.length > 0 && <div className="evidence"><div><strong>Likely interview questions</strong><span>model’s prediction from the posting</span></div>
        <blockquote>{br.interviewQuestions.map((q: any, i: number) => <React.Fragment key={i}>{i + 1}. {q.question}{q.why && <small> ({q.why})</small>}{'\n'}</React.Fragment>)}</blockquote></div>}
      {br.askThem.length > 0 && <div className="evidence"><div><strong>Questions to ask them</strong><span /></div><blockquote>{br.askThem.map((q: string) => `• ${q}`).join('\n')}</blockquote></div>}
      <p className="hint-inline">Built {when(b.builtAt)} from {b.sources.filter((s: any) => !s.error).length} source{b.sources.filter((s: any) => !s.error).length === 1 ? '' : 's'}.{b.sources.some((s: any) => s.error) && ` Couldn’t read: ${b.sources.filter((s: any) => s.error).map((s: any) => s.url).join(', ')}.`}</p>
      {b.error && <p className="hint-inline">{b.error}</p>}
    </>}
    <div className="evidence"><div><strong>Links for the brief</strong><span>funding news, about page, Crunchbase…</span></div>
      {b.urls.map((u: string) => <div key={u} style={{display: 'flex', justifyContent: 'space-between', fontSize: 11, marginTop: 8}}><a href={u} target="_blank" rel="noreferrer">{u}</a>
        <button className="text-button" disabled={!!busy} onClick={act('rm', () => call(`/jobs/${jobId}/brief`, 'PUT', {urls: b.urls.filter((x: string) => x !== u)}))}>Remove</button></div>)}
      <form style={{display: 'flex', gap: 8, marginTop: 10}} onSubmit={e => { e.preventDefault(); if (link.trim()) void act('add', () => call(`/jobs/${jobId}/brief`, 'PUT', {urls: [...b.urls, link.trim()]}), 'Link added. Rebuild to use it.')().then(() => setLink('')); }}>
        <input aria-label="Link for the brief" placeholder="https://…" value={link} onChange={e => setLink(e.target.value)} style={{flex: 1}}/><button className="secondary" disabled={!!busy}>Add</button></form></div>
    <div className="evidence"><div><strong>Your notes</strong><span>{notes !== null && notes !== b.notes ? 'unsaved' : ''}</span></div>
      <textarea aria-label="Company notes" rows={4} placeholder="People you spoke to, what they said, what to bring up…" value={notes ?? b.notes} onChange={e => setNotes(e.target.value)} style={{width: '100%', marginTop: 8}}/>
      {notes !== null && notes !== b.notes && <button className="secondary" disabled={!!busy} onClick={act('notes', () => call(`/jobs/${jobId}/brief`, 'PUT', {notes}), 'Notes saved.')}>Save notes</button>}</div>
    <div className="detail-actions"><button className="primary" disabled={!!busy} onClick={act('build', () => call(`/jobs/${jobId}/brief`, 'POST', {}), 'Brief built.')}>{busy === 'build' ? 'Reading sources… (about a minute)' : br ? 'Rebuild brief' : 'Build brief'}</button>{msg && <span className="hint-inline">{msg}</span>}</div>
  </div>;
}
