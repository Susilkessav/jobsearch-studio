import React, {useEffect, useState} from 'react';
import {call} from './call.ts';

// Recipe study mode: the model proposes a recipe from a saved page layout; you read its steps, then approve or reject.
// A proposal is never used until approved, and only a proposal the validator passes can be approved.
const stepsOf = (r: any): any[] => (r?.blocks || []).flatMap((b: any) => b.forEach ? (b.do || []).map((s: any) => ({...s, loop: `for each ${b.forEach}`})) : [b]);
export function RecipeStudy() {
  const [snaps, setSnaps] = useState<string[]>([]), [props, setProps] = useState<any[]>([]), [busy, setBusy] = useState(''), [msg, setMsg] = useState('');
  const load = async () => { setSnaps((await call('/recipes/snapshots')).snapshots); setProps((await call('/recipes/proposals')).proposals); };
  useEffect(() => { void load(); }, []);
  const act = (name: string, fn: () => Promise<any>, done: (d: any) => string) => async () => { setBusy(name); setMsg(''); try { setMsg(done(await fn())); await load(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); } };
  return <section><h2>Recipe study</h2>
    <p className="provenance">For a page Studio has no recipe for: save its layout from the side panel (no typed values), then let the local model propose a recipe here. Nothing is used until you read the steps and approve; a proposal with any problem can't be approved.</p>
    {msg && <p role="status" className="provenance">{msg}</p>}
    {props.map(p => <div key={p.file} className="evidence"><div><strong>{p.proposal?.id || p.file}</strong><span>from {p.snapshot}</span></div>
      {p.problems.length ? <p role="alert">Can't be approved: {p.problems.join('; ')}</p> : <p className="provenance">Passes every check. Read each step before approving.</p>}
      <ol>{stepsOf(p.proposal).map((s, i) => <li key={i}>{s.loop ? `(${s.loop}) ` : ''}{s.op} {s.say || ''} · {JSON.stringify(s.target)}{s.value ? ` ← ${Array.isArray(s.value) ? s.value.join(' / ') : s.value}` : ''}{s.optional ? ' (optional)' : ''}</li>)}</ol>
      <p>Stops before: {p.proposal?.stopBefore || '?'}</p>
      <div className="detail-actions"><button className="primary" disabled={!!busy || p.problems.length > 0} onClick={act('a' + p.file, () => call(`/recipes/proposals/${p.file}/approve`, 'POST', {}), d => `Approved: ${d.recipe} is in the recipe book now.`)}>Approve</button>
        <button className="secondary" disabled={!!busy} onClick={act('r' + p.file, () => call(`/recipes/proposals/${p.file}/reject`, 'POST', {}), () => 'Rejected.')}>Reject</button></div></div>)}
    {snaps.length > 0 && <><h3>Saved page layouts</h3><ul>{snaps.slice(0, 12).map(s => <li key={s}>{s} <button className="text-button" disabled={!!busy} onClick={act('s' + s, () => call('/recipes/study', 'POST', {snapshot: s}), d => d.problems.length ? `Proposed, with problems to fix: ${d.problems.join('; ')}` : 'Proposed: read its steps above.')}>{busy === 's' + s ? 'Studying…' : 'Study this page'}</button></li>)}</ul></>}
  </section>;
}
