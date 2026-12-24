// Keywords: every skill term the JD names, ranked like the generator ranks them. Tick the ones the resume must carry,
// then Generate; the picks are kept for every later draft of this job. Only terms a fact proves can be placed.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';

type Term = {term: string; name: string; weight: number; proven: boolean; domain: boolean; picked: boolean; inDraft: boolean; neverUsed: boolean};
type Fact = {id: string; where: string; how: string};

// writing: a draft is being written now (Regenerate waits for it); onQueued: a new draft was asked for.
export function KeywordPicker({jobId, tex, change, writing = false, onQueued}: {tex?:string; change?:(tex:string)=>void; jobId: string; writing?: boolean; onQueued?: () => void}) {
  const [d, setD] = useState<{hasDraft: boolean; terms: Term[]; facts: Fact[]; mode: string; other: {name: string; count: number}[]} | null>(null);
  const [adding, setAdding] = useState(''), [fact, setFact] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set()), [busy, setBusy] = useState(''), [msg, setMsg] = useState<{text: string; error?: boolean} | null>(null);
  const load = async () => { const x = await call(`/jobs/${jobId}/keywords`); setD(x); setPicked(new Set(x.terms.filter((t: Term) => t.picked).map((t: Term) => t.term))); };
  useEffect(() => { void load().catch(e => setMsg({text: e.message, error: true})); }, [jobId]);
  const save = async (generate: boolean) => {
    setBusy(generate ? 'generate' : 'save'); setMsg(null);
    try {
      await call(`/jobs/${jobId}/keywords`, 'PUT', {must: [...picked], generate});
      if (generate) onQueued?.();
      setMsg({text: generate ? `Writing a new draft with ${picked.size} must-have keyword${picked.size === 1 ? '' : 's'}. The badge at the top shows progress; this list updates when it lands.` : 'Saved. Every later draft of this job uses these keywords.'});
    } catch (e) { setMsg({text: (e as Error).message, error: true}); } finally { setBusy(''); }
  };
  if (!d) return <div className="fo-app"><p className="fo-empty">{msg?.text || 'Reading the job description…'}</p></div>;
  // "I've used it, here": the term joins one fact's skills in facts.json, so drafts may place it in that work's bullets.
  const add = async (t: Term) => {
    setBusy('add'); setMsg(null);
    try { await call('/kb/skill', 'POST', {term: t.term, factId: fact, jobId}); setAdding(''); setFact(''); await load();
      setMsg({text: `Added ${t.name} to that work in your facts. Regenerate to see it placed.`}); }
    catch (e) { setMsg({text: (e as Error).message, error: true}); } finally { setBusy(''); }
  };
  const byWhere = d.facts.reduce((m, f) => m.set(f.where, [...(m.get(f.where) || []), f]), new Map<string, Fact[]>());
  const toggle = (t: string) => setPicked(p => { const n = new Set(p); n.has(t) ? n.delete(t) : n.add(t); return n; });
  const proven = d.terms.filter(t => t.proven), unproven = d.terms.filter(t => !t.proven);
  return <div className="fo-app">
    <div className="fo-app-head">
      <div><b>{d.terms.length}</b> skill terms in the JD · <b>{picked.size}</b> picked as must-haves</div>
      <div className="fo-tools">
        <button className="fo-quiet" disabled={!!busy} onClick={() => setPicked(new Set(proven.slice(0, 8).map(t => t.term)))}>Pick the top 8</button>
        <button className="fo-quiet" disabled={!!busy} onClick={() => void save(false)}>{busy === 'save' ? 'Saving…' : 'Save picks'}</button>
        <button className="fo-primary" disabled={!!busy || writing} title={writing ? 'A draft is being written now' : ''} onClick={() => void save(true)}>{busy === 'generate' ? 'Queuing…' : writing ? <><span className="fo-spin" aria-hidden="true"/> Writing…</> : d.hasDraft ? 'Regenerate with these' : 'Generate resume'}</button>
      </div>
    </div>
    {msg && <div className={`fo-toast ${msg.error ? 'error' : ''}`} role="status">{msg.text}<button aria-label="Dismiss" onClick={() => setMsg(null)}>×</button></div>}
    <div className="fo-app-body">
      {change && tex && <Weave jobId={jobId} terms={proven} tex={tex} change={change}/>}
      <p className="fo-empty">Ticked keywords lead the ranking: bullets that prove them are picked first and they head their SKILLS row. Most-mentioned first; requirement sections count three times.</p>
      <h3>Backed by your facts <span>({proven.length})</span></h3>
      <ul className="kw-list">{proven.map(t => <li key={t.term}><label className={`kw ${picked.has(t.term) ? 'on' : ''}`}>
        <input type="checkbox" checked={picked.has(t.term)} onChange={() => toggle(t.term)}/>{t.name}<small>{t.weight}</small>
        {t.inDraft && <em title="In the current draft">✓ on page</em>}{t.domain && <em title="A domain, not a skill: it appears only if a bullet mentions it">domain</em>}
      </label></li>)}</ul>
      {unproven.length > 0 && <><h3>Not in your facts <span>({unproven.length}) · can't be claimed</span></h3>
        <p className="fo-empty">If you have used one, say where: it joins that work's facts and can then go on the resume, in that work's bullets only.</p>
        <ul className="kw-list">{unproven.map(t => <li key={t.term}><span className="kw off" title={t.neverUsed ? 'Your facts list this as a skill you have not used' : 'No fact in resume/kb/facts.json backs this, so it never goes on the resume'}>{t.name}<small>{t.weight}</small></span>
          {!t.neverUsed && adding !== t.term && <button className="fo-mini" disabled={!!busy} onClick={() => { setAdding(t.term); setFact(''); }}>I've used it…</button>}
          {adding === t.term && <span className="kw-add"><select aria-label={`Where you used ${t.name}`} value={fact} onChange={e => setFact(e.target.value)}><option value="">Where? Pick the work…</option>
            {[...byWhere].map(([w, fs]) => <optgroup key={w} label={w}>{fs.map(f => <option key={f.id} value={f.id}>{f.how}</option>)}</optgroup>)}</select>
            <button className="fo-mini" disabled={!fact || !!busy} onClick={() => void add(t)}>{busy === 'add' ? 'Adding…' : 'Add'}</button><button className="fo-mini" onClick={() => setAdding('')}>Cancel</button></span>}</li>)}</ul></>}
      {d.other.length > 0 && <><h3>Other terms Studio doesn't know <span>({d.other.length})</span></h3>
        <p className="fo-empty">Names that look like tools but aren't in the skill list, so they can't be placed yet. If you've used one, it needs a fact before it can go on the resume.</p>
        <ul className="kw-list">{d.other.map(o => <li key={o.name}><span className="kw off">{o.name}<small>{o.count}</small></span></li>)}</ul></>}
    </div>
  </div>;
}

function Weave({jobId,terms,tex,change}:{jobId:string;terms:Term[];tex:string;change:(text:string)=>void}) {
  const [term,pick] = useState(''), [index,select] = useState(-1), [error,say] = useState('');
  const [preview,set] = useState<{before:string;after:string;line:string;restored:boolean}|null>(null);
  const lines = tex.split('\n');
  const rewrite = async () => {
    say('Checking bullet…'); set(null);
    try {
      const result = await call(`/jobs/${jobId}/draft/rewrite-bullet`,'POST',{term,line:lines[index]});
      lines[index] = result.line;
      set({...result,before:tex,after:lines.join('\n')}); say('');
    } catch(e) { say((e as Error).message); }
  };
  const pending = error==='Checking bullet…';
  return <fieldset className="weave"><legend>Weave a keyword</legend>
    <select aria-label="Proven keyword" disabled={pending} value={term} onChange={e=>{pick(e.target.value);set(null);say('');}}>
      <option value="">Choose keyword</option>
      {terms.filter(t=>!t.neverUsed).map(t=><option key={t.term} value={t.term}>{t.name}{t.inDraft?'':' · missing'}</option>)}
    </select>
    <select aria-label="Target bullet" disabled={pending} value={index} onChange={e=>{select(Number(e.target.value));set(null);say('');}}>
      <option value={-1}>Choose bullet</option>
      {lines.map((l,i)=>/^\s*\\item\s+.*%\s*f:/.test(l) && <option key={i} value={i}>Line {i+1} · {l.replace(/^\s*\\item\s+/,'')}</option>)}
    </select>
    {index>=0 && <small>{lines[index]}</small>}
    <button className="fo-quiet" disabled={!term || index<0 || pending} onClick={rewrite}>Preview rewrite</button>
    <span role="status">{error}</span>
    {preview?.before===tex && <>{preview.restored && <strong>Replaces edited text with wording based on your approved facts.</strong>}
      <p>{preview.line}</p><button className="fo-primary" onClick={()=>change(preview.after)}>Apply to main.tex</button></>}
    {preview?.after===tex && <button className="fo-quiet" onClick={()=>change(preview.before)}>Undo</button>}
  </fieldset>;
}
