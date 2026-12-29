import React, {useEffect, useRef, useState} from 'react';
import {CheckedPdf, ManualResume} from './resume-approval.tsx';
import {TexEditor} from './tex-editor.tsx';
import {KeywordPicker} from './keywords.tsx';
import {useDraftStatus, DraftProgress} from './draft-status.tsx';
import {call} from './call.ts';
import {clock} from './dates.ts';

// Resume studio (review page), top bar, sidebar with the job's files, TeX source beside the
// compiled PDF, and a bottom bar whose Checks panel lists every failing rule (click one to jump to its bullet).
// Save (⌘S) writes the TeX, recompiles with Tectonic and reruns the checks; "Approve resume" links it (R5).
const ruleId = (line: string) => /\[([A-Z]-\d\d)\]/.exec(line)?.[1];
const message = (line: string) => line.replace(/^[✗!]\s*/, '').replace(/^\d\.\s.*?:\s*[✗!]\s*/, '').replace(/^\[[A-Z]-\d\d\]\s*/, '');
// Visible text of a TeX line, to find the bullet a check quotes.
const plain = (s: string) => s.replace(/(?<!\\)%.*$/, '').replace(/\\%/g, '%').replace(/\\&/g, '&').replace(/\\_/g, '_').replace(/\\[a-zA-Z]+\{([^}]*)\}/g, '$1').replace(/\\[a-zA-Z]+/g, ' ').replace(/[{}]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

export function Review({jobId}: {jobId: string}) {
  const [d, setD] = useState<any>(null), [tex, setTex] = useState(''), [base, setBase] = useState(''), [rules, setRules] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'' | 'save' | 'preview'>(''), [msg, setMsg] = useState<{text: string; error?: boolean} | null>(null), [pdfV, setPdfV] = useState('');
  const [compiled,setCompiled] = useState<{url:string; bytes:Uint8Array; tex:string; draftVersion:string} | null>(null);
  useEffect(() => () => { if (compiled) URL.revokeObjectURL(compiled.url); }, [compiled]);
  const compilePreview = async () => {
    setBusy('preview');
    setMsg(null);
    try {
      const response = await fetch(`/api/v1/jobs/${encodeURIComponent(jobId)}/draft/preview`, {
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({tex}),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.error || problem?.message || 'Could not compile the PDF preview.');
      }
      const blob = await response.blob();
      setCompiled({url:URL.createObjectURL(blob), bytes:new Uint8Array(await blob.arrayBuffer()), tex, draftVersion:pdfV});
    } catch (error) { setMsg({text:(error as Error).message,error:true}); }
    finally { setBusy(''); }
  };
  const [dock,setDock] = useState(location.hash.endsWith('/keywords') || window.innerWidth>=1450);
  const [file, setFile] = useState<'tex' | 'jd'>('tex'), [cursor, setCursor] = useState('Ln 1, Col 1'), [panel, setPanel] = useState(false), [jump, setJump] = useState<{from: number; to: number; n: number} | null>(null);
  const dirty = !!d && tex !== d.tex, dirtyRef = useRef(false); dirtyRef.current = dirty;
  const load = async () => { const x = await call(`/jobs/${jobId}/draft`); setD(x); setTex(x.tex); setBase(x.texSha256); setPdfV(x.texSha256.slice(0, 12)); setPanel(!x.checks?.ok); };
  // A new draft (Regenerate, a keyword pick, a facts change) loads by itself when it lands; with unsaved edits it waits
  // for you to choose, so nothing you typed is lost.
  const draft = useDraftStatus(jobId), seenDraft = useRef<number | null | undefined>(undefined), [newDraft, setNewDraft] = useState(false);
  useEffect(() => {
    const at = draft.status?.draftedAt; if (at === undefined) return;
    if (seenDraft.current === undefined) { seenDraft.current = at; return; }
    if (!at || at === seenDraft.current) return;
    seenDraft.current = at;
    if (dirtyRef.current) { setNewDraft(true); return; }
    void load().then(() => setMsg({text: `New draft loaded · ${draft.status?.ok ? 'every check passes' : 'some checks fail, see Checks below'}`})).catch(e => setMsg({text: e.message, error: true}));
  }, [draft.status?.draftedAt]);
  useEffect(() => { void load().catch(e => setMsg({text: e.message, error: true})); void call('/rules').then(setRules).catch(() => {}); }, [jobId]);
  useEffect(() => {
    const reconcile = (event: Event) => {
      const d = (event as CustomEvent).detail;
      if (d.jobId !== jobId) return;
      void call(`/jobs/${jobId}/draft`).then(latest => {
        setD((old: any) => old?.texSha256 === latest.texSha256 ? {...old, linked: latest.linked} : old);
      }).catch(() => {});
    };
    window.addEventListener('resume-recovered', reconcile);
    return () => window.removeEventListener('resume-recovered', reconcile);
  }, [jobId]);
  useEffect(() => { const leave = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); }; addEventListener('beforeunload', leave); return () => removeEventListener('beforeunload', leave); }, [dirty]);
  useEffect(() => { if (d) document.title = `${d.job.company} — resume studio`; }, [d]);

  const save = async (current = tex) => {
    if (busy || !d || current === d.tex) return; setBusy('save'); setMsg(null); setTex(current);
    try {
      const r = await call(`/jobs/${jobId}/draft`, 'PUT', {tex: current, baseSha: base});
      setD({...d, tex: current, texSha256: r.texSha256, checks: {...r, kind: 'resume_edited', at: Date.now()}, linked: d.linked && !r.unlinked && r.texSha256 === d.texSha256 ? d.linked : null});
      setBase(r.texSha256); setPdfV(r.texSha256.slice(0, 12) + Date.now()); setPanel(!r.ok);
      setMsg({text: r.ok ? `Saved and rechecked in ${(r.ms / 1000).toFixed(1)} s · every check passes${r.unlinked ? ' · unlinked: click Approve resume again' : ''}` : `Saved in ${(r.ms / 1000).toFixed(1)} s · ${r.fails.length} check(s) fail${r.fails.some((f: string) => ruleId(f) === 'P-01') ? ' · compile failed, preview shows the last good build' : ''}`, error: !r.ok});
    } catch (e) { setMsg({text: (e as Error).message, error: true}); } finally { setBusy(''); }
  };
  const regenerate = async () => {
    if (dirty && !confirm('Discard your unsaved edits and write a fresh draft?')) return;
    try { await call(`/jobs/${jobId}/draft/regenerate`, 'POST', {}); if (dirty) setTex(d!.tex); void draft.refresh(); setMsg({text: 'Writing a fresh draft. The badge at the top shows progress, and the new draft opens here by itself.'}); } catch (e) { setMsg({text: (e as Error).message, error: true}); }
  };
  // Jump from a check to the bullet it quotes.
  const locate = (line: string) => {
    // Quoted parts are the odd segments between quote marks; the bullet is the longest one ('Number "45%" … : "Cut failures 45%…"').
    const q = line.split('"').filter((_, i) => i % 2).sort((a, b) => b.length - a.length)[0]?.replace(/^•\s*/, '').replace(/\.\.\.$/, '').toLowerCase();
    if (!q || q.length < 15) return;
    setFile('tex');
    let pos = 0;
    for (const l of tex.split('\n')) { if (plain(l.replace(/^\s*\\item\s*/, '')).startsWith(q.slice(0, 40)) || plain(l).includes(q.slice(0, 40))) { setJump({from: pos, to: pos + l.length, n: Date.now()}); return; } pos += l.length + 1; }
  };
  const saveRef = useRef(save); saveRef.current = save;

  if (!d) return <div className="folio"><div className="fo-loading">{msg?.text || 'Opening the draft…'} <a href="/">← Workspace</a></div></div>;
  const c = d.checks || {fails: [], warnings: []}, linked = d.linked && !dirty;
  const localPreview = (dirty || !c.ok) && compiled?.draftVersion === pdfV ? compiled : null;
  const previewUrl = localPreview?.url ?? (linked ? `/api/v1/artifacts/${d.linked.pdfSha256}/resume.pdf` : `/api/v1/jobs/${jobId}/draft.pdf?v=${pdfV}`);
  const compileFailed = c.fails.some((f: string) => ruleId(f) === 'P-01');
  const state = busy === 'save' ? 'Compiling + checking…' : dirty ? 'Unsaved changes' : 'Saved on this Mac';
  return <div className="folio">
    <header className="fo-topbar">
      <a className="fo-brand" href={`#application/${jobId}`} title="Back" onClick={e => { if (history.length > 1) { e.preventDefault(); history.back(); } }}><span className="fo-mark">←</span><span>Resume<small>STUDIO</small></span></a>
      <div className="fo-crumb"><span className="fo-dot"/>Local workspace<span className="fo-slash">/</span><b title={`${d.job.company} — ${d.job.title}`}>{d.job.company} — {d.job.title}</b></div>
      <div className="fo-top-actions">
        {d.job.url && <a className="fo-quiet" href={d.job.url} target="_blank" rel="noreferrer">Posting ↗</a>}
        <a className="fo-quiet" href={`#application/${jobId}`}>Job page</a>
        <a className="fo-quiet" href="#applications/resume">Pipeline</a>
        <span className="fo-badge">On your Mac</span>
      </div>
    </header>
    <div className="fo-workspace">
      <aside className="fo-sidebar">
        <div className="fo-heading">JOB</div>
        <div className="fo-job"><b>{d.job.company}</b><span>{d.job.title}</span></div>
        <div className="fo-heading fo-files">FILES</div>
        <button className={`fo-file ${file === 'tex' ? 'active' : ''}`} onClick={() => setFile('tex')}><span className="fo-type">TₑX</span><span>main.tex</span>{dirty && <i className="fo-mod" title="Unsaved changes">●</i>}</button>
        <button className={`fo-file ${file === 'jd' ? 'active' : ''}`} onClick={() => setFile('jd')}><span className="fo-type">JD</span><span>jd.txt</span><em>read-only</em></button>
        <button className={`fo-file ${dock ? 'active' : ''}`} onClick={() => {setFile('tex');setDock(true);}}><span className="fo-type">#</span><span>keywords</span><em>pick</em></button>
        <a className="fo-file" href={`#application/${jobId}/answers`}><span className="fo-type">✎</span><span>answers, cover letter</span><em>job page</em></a>
        <div className="fo-spacer"/>
        <div className="fo-note">{linked ? <>Linked to the extension.<br/><code>{d.linked.folder}</code></> : 'The extension uploads this resume only after every check passes and you click Approve resume.'}</div>
        <div className="fo-footer"><span className="fo-status-dot"/><div><strong>Compiler ready</strong><small>Tectonic (XeTeX) · local</small></div></div>
      </aside>
      <main className="fo-studio">
        <div className="fo-toolbar">
          <div className="fo-tab"><span className="fo-tex">TₑX</span><span>{file === 'tex' ? 'main.tex' : 'jd.txt'}</span><span className={`fo-pill ${c.ok ? 'ok' : 'bad'}`}>Resume: {c.ok ? 'every check passes' : `${c.fails.length} check${c.fails.length === 1 ? '' : 's'} fail`}</span><DraftProgress d={draft}/></div>
          <div className="fo-tools">
            <button className="fo-quiet" aria-pressed={dock} onClick={()=>{setDock(!dock);setFile('tex');}}>Keywords &amp; Facts</button>
            {(dirty || !c.ok) && <button className="fo-quiet" disabled={!!busy || !tex.trim()} onClick={() => void compilePreview()}>
              {busy === 'preview' ? 'Compiling preview…' : 'Compile PDF preview'}
            </button>}
            <button className="fo-quiet" disabled={!!busy || !dirty} onClick={() => void save()}>Save &amp; recheck <kbd>⌘S</kbd></button>
            {linked && <span className="fo-linked">Linked to the extension ✓</span>}
          </div>
        </div>
        {msg && <div className={`fo-toast ${msg.error ? 'error' : ''}`} role="status">{msg.text}<button aria-label="Dismiss" onClick={() => setMsg(null)}>×</button></div>}
        {newDraft && <div className="fo-toast" role="status">A new draft is ready. You have unsaved edits here.
          <button className="fo-mini" onClick={() => { setNewDraft(false); void load(); }}>Load the new draft (drop my edits)</button>
          <button aria-label="Keep my edits" onClick={() => setNewDraft(false)}>×</button></div>}
        <div className={dock ? 'fo-split docked' : 'fo-split'}>
          <section className="fo-pane fo-source">
            <div className="fo-pane-heading">SOURCE<div>
              <button className="fo-mini" disabled={!!busy || !dirty} onClick={() => void save()}>Save</button>
              <a className="fo-mini" href={`data:text/plain;charset=utf-8,${encodeURIComponent(tex)}`} download="main.tex">Download .tex</a>
              <button className="fo-mini" disabled={!!busy} onClick={() => void regenerate()}>Regenerate draft</button>
            </div></div>
            {file === 'tex'
              ? <TexEditor value={tex} onChange={setTex} onSave={doc => void saveRef.current(doc)} onCursor={(l, col) => setCursor(`Ln ${l}, Col ${col}`)} jump={jump}/>
              : <TexEditor value={d.jd} readOnly onChange={() => {}} onSave={() => {}} onCursor={(l, col) => setCursor(`Ln ${l}, Col ${col}`)}/>}
            <div className="fo-status"><span>{state}</span><span>{cursor}</span><span>UTF-8</span></div>
          </section>
          <section className="fo-pane fo-preview">
            {!linked && !dirty && !busy && c.ok
              ? <ManualResume key={jobId + base} jobId={jobId} texSha256={base} label={d.job.company + ' · ' + d.job.title}
                  saved={r => { setD((old: any) => old?.texSha256 === base ? {...old, linked: {pdfSha256: r.pdfSha256, folder: r.folder}} : old);
                    setMsg({text: 'Resume approved.'}); }}/>
              : <><div className="fo-pane-heading">PDF PREVIEW<span className="fo-label">{busy === 'preview' ? 'Compiling…' : localPreview ? localPreview.tex === tex ? 'Compiled from editor' : 'Editor changed · compile again'
                : busy === 'save' ? 'Updating…' : dirty ? 'Out of date · save to update' : compileFailed ? 'Last good build · compile failed' : 'Up to date'}</span><div><a className="fo-mini" href={previewUrl} download="resume.pdf">Download</a></div></div>
            {localPreview ? <React.Suspense fallback={<p role="status">Loading PDF viewer…</p>}>
              <CheckedPdf allPages pdf={localPreview.bytes} label="Compiled resume PDF"
                ready={error => { if (error) setMsg({text:error, error:true}); }}/>
            </React.Suspense> : <iframe className="fo-pdf" title="Compiled resume PDF" src={`${previewUrl}#view=FitH&toolbar=1`}/>}</>}
            <div className="fo-status"><span>{localPreview ? 'Preview only' : compileFailed ? 'Preview is from an earlier successful compile' : `${c.pages} page · ${c.pageFill}% full`}</span><span>{c.warnings?.length ? `${c.warnings.length} warning(s)` : 'No warnings'}</span></div>
          </section>
          {dock && <aside className="keyword-dock" aria-label="Keywords & Facts">
            <KeywordPicker key={draft.status?.draftedAt ?? 0} jobId={jobId} writing={draft.active || dirty}
              tex={tex} change={setTex} onQueued={() => void draft.refresh()}/>
          </aside>}
        </div>
        {panel && <section className="fo-panel" aria-label="Check results">
          <div className="fo-panel-title">CHECKS <span>{c.fails.length} failing · {c.warnings?.length || 0} warnings · rules from resume/kb/RULES.md</span><button className="fo-mini" onClick={() => setPanel(false)}>Close</button></div>
          {!c.fails.length && !c.warnings?.length && <p className="fo-empty">Every check passes: truth, layout, wording, keywords, page fit and ATS parse.</p>}
          <ul>
            {c.fails.map((f: string, i: number) => <li key={'f' + i} className="fail" onClick={() => locate(f)}><b>{ruleId(f) || '✗'}</b><span>{message(f)}{ruleId(f) && rules[ruleId(f)!] && <small>{rules[ruleId(f)!]}</small>}</span></li>)}
            {(c.warnings || []).map((f: string, i: number) => <li key={'w' + i} className="warn" onClick={() => locate(f)}><b>{ruleId(f) || '!'}</b><span>{message(f)}{ruleId(f) && rules[ruleId(f)!] && <small>{rules[ruleId(f)!]}</small>}</span></li>)}
          </ul>
        </section>}
        <footer className="fo-bottom">
          <div><button className={`fo-btab ${panel ? 'on' : ''}`} onClick={() => setPanel(!panel)}>☰ Checks {c.ok ? '✓' : `✗ ${c.fails.length}`}</button><span className="fo-btab muted">Model polish <span className="fo-optional">qwen3:14b</span></span></div>
          <span className="fo-built">{c.at ? `Last checked ${clock(c.at)} · ${c.kind === 'resume_edited' ? 'your edit' : 'generated draft'}` : ''}</span>
        </footer>
      </main>
    </div>
  </div>;
}
