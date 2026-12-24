// Review resumes: every drafted resume you haven't approved, one at a time, with its PDF. Use this resume links it
// (after its checked preview is ready), Not interested dismisses the job, Later moves on. Keys: U, N, L.
import React, {useEffect, useRef, useState} from 'react';
import {setJobState} from './act.tsx';
import {call, remembered} from './call.ts';
import {onChange} from './live.ts';
import {MODES, coverageText} from './resume.tsx';
import {BulkReview} from './resume-batch.tsx';
import {matches} from './find-rules.ts';
import {workspaceShortcut} from './shortcuts.ts';
import {readReviewSession, saveReviewSession, withoutVersion, type ReviewView} from './resume-session.ts';

type Item = {summary?: boolean; jobId: string; company: string; title: string; url: string | null; userRevision: number; userState?: string; verdict: string | null; fit: number;
  autoApply: boolean; texSha256: string; ok: boolean; fails: string[]; warnings: string[]; pages: number | null;
  reviewVersion?: string; earlyCareer?: {status: string; evidence: string};
  mode: string | null; coverage: any; prev: {mode: string | null; coverage: any; at: number} | null; writing: boolean; redraftError: string | null};

import {approveResume, checkResume, CheckedPdf} from './resume-approval.tsx';

type Preview = {token?: string; expiresAt?: number; pdf?: Uint8Array; loaded?: boolean; error?: string; warnings?: string[]};
const versionOf = (item: Item) => [item.jobId, item.texSha256, item.reviewVersion || ''].join(':');

export function ResumeQueue({query = ''}: {query?: string}) {
  const [items, setItems] = useState<Item[] | null>(() => remembered('/resumes/queue?brief=1')?.items ?? null), [busy, setBusy] = useState(''), [msg, setMsg] = useState(''), [error, setError] = useState('');
  const clickLock = useRef(false), removed = useRef(new Set<string>());
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  // Bulk review by default once there are many drafts; one at a time when only a few wait. Your choice wins.
  const [bulkChoice, choose] = useState<boolean | undefined>(() => ({on: true, off: false} as Record<string, boolean>)[localStorage.getItem('studio.resume-bulk') || '']);
  const setBulk = (on: boolean) => { localStorage.setItem('studio.resume-bulk', on ? 'on' : 'off'); choose(on); };
  const [session, setSession] = useState(readReviewSession), {view, bookmarks, later: deferred, problems, completed} = session;
  useEffect(() => { saveReviewSession(session); }, [session]);
  useEffect(() => {
    const recovered = (event: Event) => {
      const {queueVersion} = (event as CustomEvent).detail;
      if (!queueVersion) return;
      removed.current.add(queueVersion);
      setItems(rows => rows?.filter(item => versionOf(item) !== queueVersion) ?? null);
      setSession(readReviewSession());
      setError('');
    };
    window.addEventListener('resume-recovered', recovered);
    return () => window.removeEventListener('resume-recovered', recovered);
  }, []);
  const bulk = bulkChoice ?? (items?.length || 0) >= 10;
  const list = (items || []).filter(x => matches(`${x.company} ${x.title}`, query));
  const waiting = list.filter(x => !deferred[versionOf(x)]);
  const setAside = list.filter(x => deferred[versionOf(x)]);
  const attention = waiting.filter(x => !!problems[versionOf(x)] || !x.ok || !!x.redraftError);
  const visible = view === 'later' ? setAside : view === 'attention' ? attention : waiting;
  const index = Math.max(0, visible.findIndex(x => x.jobId === bookmarks[view]));
  const cur = visible[index], next = visible[index + 1] || visible[index - 1];
  const windowItems = visible.slice(index, index + 3);
  if (windowItems.length === 1 && next) windowItems.push(next);
  const windowKey = windowItems.map(versionOf).join('|');
  const currentKey = cur && versionOf(cur);
  const move = (jobId: string | undefined) => setSession(old => ({...old, bookmarks: {...old.bookmarks, [view]: jobId}}));
  useEffect(() => {
    if (bulk) return;
    if (!query && cur && bookmarks[view] !== cur.jobId) move(cur.jobId);
  }, [view, query, cur?.jobId, bookmarks[view]]);

  // Flag background results by version so they cannot mark a replacement draft as failed.
  const markProblem = (key: string, kind: 'check' | 'save') =>
    setSession(old => old.problems[key] === kind ? old : {...old, problems: {...old.problems, [key]: kind}});
  const clearCheckProblem = (key: string) =>
    setSession(old => old.problems[key] !== 'check' ? old : {...old, problems: withoutVersion(old.problems, key)});
  const requestRows = useRef<(ids?: string[]) => void>(() => {});
  useEffect(() => {
    let alive = true, full = false, loading = false, timer: ReturnType<typeof setTimeout>;
    const changed = new Set<string>();
    const drain = async () => {
      if (!alive || loading || (!full && !changed.size)) return;
      if (clickLock.current || document.hidden) return;
      const all = full, ids = [...changed].slice(0, 40);
      if (!all) ids.forEach(id => changed.delete(id));
      full = false; loading = true;
      try {
        const path = all ? 'brief=1' : new URLSearchParams({ids: ids.join(',')}).toString();
        const {items: rows} = await call('/resumes/queue?' + path) as {items: Item[]};
        if (!alive) return;
        if (clickLock.current) {
          if (all) full = true; else ids.forEach(id => changed.add(id));
          return;
        }
        setItems(old => {
          const byId = new Map((old || []).map(x => [x.jobId, x]));
          if (!all) for (const id of ids) if (!rows.some(row => row.jobId === id)) byId.delete(id);
          const fresh = rows.filter(row => !removed.current.has(versionOf(row))).map(row => {
            const prior = byId.get(row.jobId);
            return row.summary && prior && !prior.summary && versionOf(prior) === versionOf(row)
              ? {...prior, ...row, earlyCareer: prior.earlyCareer, summary: false} : row;
          });
          if (all) return fresh;
          for (const row of fresh) byId.set(row.jobId, row);
          return [...byId.values()].sort((a,b) => Number(b.autoApply) - Number(a.autoApply) || Number(b.ok) - Number(a.ok) || b.fit - a.fit);
        });
      } catch (e) { if (alive) setError((e as Error).message); }
      finally { loading = false; if (alive && (full || changed.size)) schedule(); }
    };
    function schedule(delay = 150) {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (clickLock.current) schedule(); else void drain();
      }, delay);
    }
    requestRows.current = ids => { if (ids) ids.forEach(id => changed.add(id)); else full = true; schedule(0); };
    const resync = () => { if (!document.hidden) requestRows.current(); };
    const off = onChange(c => {
      if (c.kind === 'reconnect') { resync(); return; }
      if (c.jobId && c.kind !== 'model') { changed.add(c.jobId); if (!loading && changed.size === 1) schedule(); }
    });
    full = true; void drain();
    // Some source changes have no job ID. Reconcile on return and occasionally during a long review.
    const interval = setInterval(resync, 120000);
    document.addEventListener('visibilitychange', resync);
    return () => { alive = false; off(); clearInterval(interval); clearTimeout(timer);
      document.removeEventListener('visibilitychange', resync); };
  }, []);
  const detailIds = windowItems.filter(x => x.summary).map(x => x.jobId).join(',');
  useEffect(() => { if (detailIds) requestRows.current(detailIds.split(',')); }, [detailIds, windowKey]);

  const preview = currentKey ? previews[currentKey] : undefined;
  const checked = preview?.loaded ? preview.token : undefined;
  const requests = useRef(new Set<string>()), mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (bulk) return;
    const keys = new Set(windowItems.map(versionOf));
    // The server serializes checks. Queue only one from this tab so changing search or view takes priority.
    const item = windowItems.find(x => x.ok && !previews[versionOf(x)]);
    if (item && !requests.current.size) {
      const key = versionOf(item);
      requests.current.add(key);
      void checkResume(item.jobId, item.texSha256)
        .catch(e => ({error: (e as Error).message}))
        .then((result: Preview) => {
          requests.current.delete(key);
          if (!mounted.current) return;
          if (result.error) markProblem(key, 'check');
          setPreviews(old => ({...old, [key]: result}));
        });
    }
    if (Object.keys(previews).some(key => !keys.has(key))) {
      setPreviews(old => Object.fromEntries(Object.entries(old).filter(([key]) => keys.has(key))));
    }
  }, [windowKey, previews, bulk]);
  useEffect(() => {
    const expiries = Object.values(previews).flatMap(p => p.expiresAt ? [p.expiresAt] : []);
    if (!expiries.length) return;
    const timer = setTimeout(() => {
      setPreviews(old => Object.fromEntries(Object.entries(old).filter(([, p]) => !p.expiresAt || p.expiresAt > Date.now())));
    }, Math.max(0, Math.min(...expiries) - Date.now()));
    return () => clearTimeout(timer);
  }, [previews]);
  const retryCheck = () => {
    if (!currentKey) return;
    setError('');
    setPreviews(old => Object.fromEntries(Object.entries(old).filter(([key]) => key !== currentKey)));
    if (cur) requestRows.current([cur.jobId]);
  };

  const finish = (item: Item, outcome: 'approved' | 'dismissed') => {
    const key = versionOf(item);
    removed.current.add(key);
    const successor = [...visible.slice(index + 1), ...visible.slice(0, index).reverse()]
      .find(x => !removed.current.has(versionOf(x)));
    setSession(old => ({
      ...old,
      bookmarks: old.bookmarks[view] === item.jobId || (!old.bookmarks[view] && cur?.jobId === item.jobId)
        ? {...old.bookmarks, [view]: successor?.jobId} : old.bookmarks,
      later: withoutVersion(old.later, key), problems: withoutVersion(old.problems, key),
      completed: {...old.completed, [key]: outcome},
    }));
    setItems(list => (list || []).filter(x => x.jobId !== item.jobId));
  };
  async function act(kind: 'use' | 'dismiss') {
    if (!cur || clickLock.current || (kind === 'use' && !checked)) return;
    clickLock.current = true; setBusy(kind); setError(''); setMsg('');
    try {
      if (kind === 'use') { await approveResume({jobId: cur.jobId, texSha256: cur.texSha256, token: checked!, label: cur.company + ' · ' + cur.title, queueVersion: versionOf(cur)}); setMsg(`Using it for ${cur.company}${cur.autoApply ? '. Auto-apply can fill this one now.' : '.'}`); }
      else {
        const key = versionOf(cur);
        await setJobState({id: cur.jobId, title: cur.title, userRevision: cur.userRevision, userState: cur.userState || 'seen'},
          'dismissed', undefined, () => {
            removed.current.delete(key);
            setSession(old => ({...old, completed: withoutVersion(old.completed, key)}));
            requestRows.current([cur.jobId]);
          });
        setMsg(`Dismissed ${cur.company} · ${cur.title}.`);
      }
      finish(cur, kind === 'use' ? 'approved' : 'dismissed');
    } catch (e) {
      markProblem(versionOf(cur), 'save');
      setError((e as Error).message);
    }
    finally { clickLock.current = false; setBusy(''); }
  }
  // Queued at once on the list too, so a second press can't ask for the same draft again; the live list then says
  // when it is ready, or why it failed.
  async function redraft(mode: string) {
    if (!cur || clickLock.current || cur.writing) return; clickLock.current = true; setBusy('redraft'); setError(''); setMsg('');
    try { await call(`/jobs/${cur.jobId}/resume/mode`, 'PUT', {mode});
      setItems(list => (list || []).map(x => x.jobId === cur.jobId ? {...x, writing: true, redraftError: null} : x)); }
    catch (e) { setError((e as Error).message); }
    finally { clickLock.current = false; setBusy(''); }
  }
  const defer = () => {
    if (!cur || !currentKey || clickLock.current || deferred[currentKey]) return;
    setError('');
    setMsg(`Set aside ${cur.company} · ${cur.title}. Find it under Later.`);
    setSession(old => ({
      ...old, later: {...old.later, [currentKey]: true},
      bookmarks: {...old.bookmarks, [view]: next?.jobId},
    }));
  };
  const returnToReview = () => {
    if (!cur || !currentKey || clickLock.current) return;
    setSession(old => ({...old, view: 'review', later: withoutVersion(old.later, currentKey),
      bookmarks: {...old.bookmarks, review: cur.jobId, later: next?.jobId}}));
  };
  const navigate = (offset: number) => {
    if (clickLock.current || !visible[index + offset]) return;
    setError(''); setMsg('');
    move(visible[index + offset].jobId);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (bulk || !workspaceShortcut(e)) return;
      if (e.key === 'u' && checked) void act('use');
      if (e.key === 'n') void act('dismiss');
      if (e.key === 'l') defer();
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); navigate(e.key === 'ArrowRight' ? 1 : -1); }
    };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  });
  const warnings = preview?.warnings ?? cur?.warnings ?? [];
  if (error && !items) return <section className="panel"><p role="alert">{error}</p><button onClick={() => requestRows.current()}>Retry</button></section>;
  if (!items) return <section className="panel"><p>Loading…</p></section>;
  const modes = <div className="chips" role="group" aria-label="Review mode">
    <button type="button" className="chip" aria-pressed={bulk} onClick={() => setBulk(true)}>Review in bulk</button>
    <button type="button" className="chip" aria-pressed={!bulk} onClick={() => setBulk(false)}>One at a time</button></div>;
  if (bulk) return <section className="panel resume-queue"><h2>Review resumes</h2>{modes}
    <BulkReview query={s => matches(s, query)} later={new Set(items.filter(x => deferred[versionOf(x)]).map(x => x.jobId))}
      setLater={ids => setSession(old => ({...old, later: {...old.later, ...Object.fromEntries(items.filter(x => ids.includes(x.jobId)).map(x => [versionOf(x), true]))}}))}/>
  </section>;
  return <section className="panel resume-queue"><h2>Review resumes</h2>{modes}
    <p className="provenance" role="status">{Object.keys(completed).length} reviewed · {items.length} remaining
      {Object.keys(completed).length > 0 && <> · <button type="button" className="text-button" disabled={!!busy}
        onClick={() => setSession(old => ({...old, completed: {}}))}>Reset reviewed count</button></>}
    </p>
    <div className="chips" role="group" aria-label="Resume review list">
      {([['review', 'To review', waiting.length], ['later', 'Later', setAside.length], ['attention', 'Needs attention', attention.length]] as const)
        .map(([id, label, count]: readonly [ReviewView, string, number]) => <button key={id} type="button" className="chip"
          aria-pressed={view === id} disabled={!!busy} onClick={() => { setError(''); setMsg(''); setSession(old => ({...old, view: id})); }}>
          {label} ({count})
        </button>)}
    </div>
    <p className="provenance">{cur ? `${index + 1} of ${visible.length} in this list · U approve, N dismiss, L later, ← → move`
      : query ? 'No applications match your search here.' : view === 'later' ? 'No resumes set aside.'
      : view === 'attention' ? 'No resumes need attention.' : items.length ? 'Open Later to review the remaining drafts.'
      : 'Nothing to review. New drafts appear here when they are written.'}</p>
    {msg && <p role="status" className="provenance">{msg}</p>}{error && <p role="alert">{error}</p>}
    {cur && <article className="evidence">
      <div><strong>{cur.company} · {cur.title}</strong><span>{cur.verdict ? `${cur.verdict.toLowerCase().replace(/-/g, ' ')} · fit ${cur.fit}/100` : 'not triaged'}{cur.autoApply ? ' · Auto-apply is waiting on it' : ''}{cur.pages ? ` · ${cur.pages} page${cur.pages > 1 ? 's' : ''}` : ''}</span></div>
      {currentKey && problems[currentKey] === 'save' && !error && <p className="provenance">The last decision needs confirmation. Review this draft and try again.</p>}
      {preview?.error && <p role="alert">{preview.error}</p>}
      {!cur.ok && <p role="alert">This resume needs a fix. {(cur.fails || []).slice(0, 3).join('; ')} Open the editor to review it.</p>}
      {cur.writing && <p role="status" className="provenance">A new draft is being written. This one stays until it passes its checks.</p>}
      {!cur.writing && cur.redraftError && <p role="alert">The last redraft failed: {cur.redraftError}</p>}
      {cur.earlyCareer?.status === 'stretch' && <p className="provenance">Stretch · {cur.earlyCareer.evidence}</p>}
      {cur.ok && warnings.length > 0 && <p className="provenance">Warnings: {warnings.slice(0, 3).join('; ')}</p>}
      <div className="detail-actions">
        <button className="primary" disabled={!!busy || !checked} onClick={e => { if (e.detail <= 1) void act('use'); }}>{busy === 'use' ? 'Saving approval…' : 'Approve resume'}</button>
        {cur.ok && <span role="status">{preview?.error ? 'Check needed' : checked ? 'Ready to approve' : 'Checking this resume…'}</span>}
        {(preview?.error || error) && cur.ok && <button disabled={!!busy} onClick={retryCheck}>Check again</button>}
        <button disabled={!!busy} onClick={() => void act('dismiss')}>Dismiss job</button>
        {currentKey && deferred[currentKey]
          ? <button disabled={!!busy} onClick={returnToReview}>Return to review</button>
          : <button disabled={!!busy} onClick={defer}>Later in this review</button>}
        <button disabled={!!busy || index === 0} onClick={() => navigate(-1)}>Previous</button>
        <button disabled={!!busy || index >= visible.length - 1} onClick={() => navigate(1)}>Next</button>
        <a href={`#review/${cur.jobId}`}>Edit in the resume studio</a>
        {!cur.summary && <span>Draft again as {Object.entries(MODES).filter(([m]) => m !== cur.mode).map(([m, [name, hint]]) => <button key={m} className="text-button" title={hint} disabled={!!busy || cur.writing}
          onClick={() => void redraft(m)}>{name}</button>)}</span>}
        <a href={`#review/${cur.jobId}/keywords`}>Pick keywords</a>
        {cur.url && <a href={cur.url} target="_blank" rel="noreferrer">Posting ↗</a>}
      </div>
      {/* With a draft in another mode before this one, both side by side: Use this resume takes the newer (left). */}
      <div className={cur.prev ? 'queue-compare' : ''}>
        {windowItems.map(item => {
          const key = versionOf(item), proof = previews[key], show = key === currentKey;
          if (!show && !proof?.token) return null;
          return <figure key={key} data-ready={!!proof?.loaded} className={show ? undefined : 'preloaded-resume'} aria-hidden={!show || undefined} inert={!show}>
            <figcaption>{MODES[item.mode || '']?.[0] || 'Current'}{item.coverage ? ` · ${coverageText(item.coverage)}` : ''}
              {show && proof?.loaded && <>{' · '}<a href={`/api/v1/jobs/${item.jobId}/draft.pdf?checked=${proof.token}`} target="_blank" rel="noreferrer">Open checked PDF ↗</a></>}
            </figcaption>
            {proof?.pdf && !proof.error ? <React.Suspense fallback={<p>Loading checked preview…</p>}>
              <CheckedPdf pdf={proof.pdf} label={`Checked resume for ${item.company}`} ready={error => {
                if (error) markProblem(key, 'check'); else if (view !== 'attention') clearCheckProblem(key);
                setPreviews(old => old[key]?.token === proof.token ? {...old, [key]: {...proof, loaded: !error, error}} : old);
              }}/>
            </React.Suspense> : <iframe className="queue-pdf" title={`Resume for ${item.company}`}
              src={`/api/v1/jobs/${item.jobId}/draft.pdf?v=${item.texSha256.slice(0, 8)}#view=FitH&toolbar=0`}/>}
          </figure>;
        })}
        {cur.prev && <figure><figcaption>Before: {MODES[cur.prev.mode || '']?.[0] || 'earlier draft'}{cur.prev.coverage ? ` · ${coverageText(cur.prev.coverage)}` : ''} · to use it, draft that mode again</figcaption>
          <iframe key={cur.jobId + 'prev' + cur.prev.at} className="queue-pdf" title={`Earlier resume for ${cur.company}`} src={`/api/v1/jobs/${cur.jobId}/draft.pdf?prev=1&v=${cur.prev.at}#view=FitH&toolbar=0`}/></figure>}
      </div>
    </article>}
  </section>;
}
