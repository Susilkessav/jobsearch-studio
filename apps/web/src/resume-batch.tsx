import React, {useEffect, useRef, useState} from 'react';
import {call, remembered} from './call.ts';
import {BATCH_FIT, BATCH_PER_COMPANY} from './batch.ts';
import {setJobState} from './act.tsx';
import {FirstFew} from './find.tsx';
import {Row, Section} from './pieces.tsx';

type Selection = {jobId: string; texSha256: string; reviewVersion: string};
export type BatchItem = {batch_id: string; job_id: string; company: string; title: string; tex_sha: string;
  review_version: string; state: 'pending' | 'approved' | 'changed' | 'failed'; reason: string | null};
type Batch = {id: string | null; items: BatchItem[]};

export function ResumeBatch({items, disabled, reconcile, waiting = 0}: {items: Selection[]; disabled: boolean; reconcile: (rows: BatchItem[]) => void; waiting?: number}) {
  const [batch, setBatch] = useState<Batch>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const changing = useRef(false), mutation = useRef(0), fresh = useRef(reconcile); fresh.current = reconcile;
  const remaining = batch?.items.filter(x => x.state === 'pending').length || 0;
  const apply = (value: Batch) => { setBatch(value); fresh.current(value.items); };
  useEffect(() => {
    let alive = true, reading = false;
    const refresh = async () => {
      if (reading || changing.current || document.hidden) return;
      reading = true;
      const version = mutation.current;
      try {
        const next = await call('/resumes/batch');
        if (alive && version === mutation.current && !changing.current) apply(next);
      } catch { /* A temporary disconnect leaves the last confirmed counts visible. */ }
      finally { reading = false; }
    };
    void refresh();
    const timer = remaining ? setInterval(() => void refresh(), 1500) : undefined;
    const shown = () => void refresh();
    document.addEventListener('visibilitychange', shown);
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', shown); };
  }, [remaining > 0]);
  const act = async (retry = false) => {
    if (changing.current) return;
    changing.current = true; mutation.current++; setBusy(true); setError('');
    try {
      apply(retry ? await call(`/resumes/batch/${batch!.id}/retry`, 'POST', {})
        : await call('/resumes/batch', 'POST', {id: Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join(''), items}));
    } catch (e) {
      setError((e as Error).message);
      try { apply(await call('/resumes/batch')); } catch { /* Reopen review to reconnect. */ }
    } finally { changing.current = false; setBusy(false); }
  };
  const done = batch?.items.filter(x => x.state === 'approved').length || 0;
  const failed = batch?.items.filter(x => x.state === 'failed') || [], changed = batch?.items.filter(x => x.state === 'changed') || [];
  return <>
    <div className="bulk-go"><button className="primary" disabled={disabled || busy || !!remaining || !items.length} onClick={() => void act()}>
      {busy ? 'Starting…' : `Approve ${items.length} resume${items.length === 1 ? '' : 's'}`}</button>
      <span>{waiting ? `${waiting} selected wait on new wording above. ` : ''}You can leave this page; it runs in the background.</span></div>
    {error && <p role="alert">{error}</p>}
    {batch?.id && <div className="evidence">
      <p role="status"><progress max={batch.items.length} value={batch.items.length - remaining}/> Bulk approval · {done} approved · {changed.length} changed · {failed.length} failed · {remaining} remaining</p>
      {!!remaining && <p>You can close this tab. Return to Resume Review for progress.</p>}
      {!remaining && done > 0 && <p>Approved resumes left this page and joined the Auto-apply queue.</p>}
      {!!failed.length && <button className="secondary" disabled={busy || !!remaining} onClick={() => void act(true)}>Retry failed approvals</button>}
      <details><summary>Batch results</summary><ul>{batch.items.map(x => <li key={x.job_id}>
        <a href={`#application/${x.job_id}/resume`}>{x.company} · {x.title}</a> · {x.state}{x.reason && ` · ${x.reason}`}
      </li>)}</ul></details>
    </div>}
  </>;
}

// Bulk review (reworked): every waiting draft is in exactly one group, so the three counts add up to the total.
// Ready: every bullet is in wording you approved and every check passes; tick and approve in one batch.
// New wording: read the new bullets on each draft; approving them moves the draft to Ready.
// Not in bulk: a failing check, fit below the rule, or a stretch role; open each one yourself.
type Draft = {jobId: string; company: string; title: string; fit: number; posted: number; ok: boolean; autoApply: boolean; userRevision: number;
  userState?: string; texSha256: string; reviewVersion: string; earlyCareer?: {status: string}; newWordings: string[]; eligible: boolean};
type Wording = {key: string; fact: string; now: string; approved: string; jobs: string[]};
const companyKey = (c: string) => c.trim().toLowerCase();
// The company with the newest posting first; within a company the best fit first, since the best two are ticked for you.
const newest = (g: Draft[]) => Math.max(...g.map(r => r.posted));
const byCompany = (rows: Draft[]) => [...rows.reduce((m, r) => m.set(companyKey(r.company), [...(m.get(companyKey(r.company)) || []), r]), new Map<string, Draft[]>()).values()]
  .map(g => g.sort((a, b) => b.fit - a.fit)).sort((a, b) => newest(b) - newest(a));
const why = (r: Draft) => !r.ok ? 'a check fails' : r.earlyCareer?.status === 'stretch' ? 'stretch role' : `below ${BATCH_FIT}`;

export function BulkReview({query, later, setLater}: {query: (s: string) => boolean; later: Set<string>; setLater: (jobIds: string[]) => void}) {
  const [data, setData] = useState<{items: Draft[]; wordings: Wording[]} | undefined>(() => remembered('/resumes/bulk')), [error, setError] = useState(''), [busy, setBusy] = useState('');
  // What you changed from the default, so a reload (after a batch or a wording approval) keeps your choices.
  const [on, setOn] = useState(new Set<string>()), [off, setOff] = useState(new Set<string>());
  const load = async () => { try { setData(await call('/resumes/bulk')); setError(''); } catch (e) { setError((e as Error).message); } };
  useEffect(() => { void load(); }, []);
  if (!data) return error ? <p role="alert">{error}</p> : <p>Loading…</p>;
  const rows = data.items.filter(r => !later.has(r.jobId) && query(`${r.company} ${r.title}`));
  const ready = rows.filter(r => r.eligible && !r.newWordings.length);
  const reading = rows.filter(r => r.eligible && r.newWordings.length);
  const outside = rows.filter(r => !r.eligible);
  const groups = byCompany(ready);
  const overCap = new Set(groups.flatMap(g => g.slice(BATCH_PER_COMPANY).map(r => r.jobId)));
  const picked = (r: Draft) => on.has(r.jobId) || (!off.has(r.jobId) && !overCap.has(r.jobId));
  const chosen = ready.filter(picked);
  const flip = (r: Draft) => { const now = picked(r);
    setOn(s => { const n = new Set(s); now ? n.delete(r.jobId) : n.add(r.jobId); return n; });
    setOff(s => { const n = new Set(s); now ? n.add(r.jobId) : n.delete(r.jobId); return n; }); };
  const all = (yes: boolean) => { setOn(yes ? new Set(ready.map(r => r.jobId)) : new Set()); setOff(yes ? new Set() : new Set(ready.map(r => r.jobId))); };
  const wordingsOf = (r: Draft) => data.wordings.filter(w => r.newWordings.includes(w.key));
  const run = async (key: string, work: () => Promise<unknown>) => {
    if (busy) return; setBusy(key);
    try { await work(); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const approveWording = (r: Draft) => run('w:' + r.jobId, async () => {
    for (const w of wordingsOf(r)) await call('/resumes/wordings', 'POST', {fact: w.fact, text: w.now});
  });
  const skip = (r: Draft) => run('s:' + r.jobId, () => setJobState({id: r.jobId, title: `${r.company} · ${r.title}`, userRevision: r.userRevision, userState: r.userState || 'seen'}, 'dismissed', load));
  const about = (r: Draft, ...more: (string | false)[]) => [`Fit ${r.fit}`, r.autoApply && 'Auto-apply waits on it', ...more].filter(Boolean).join(' · ');
  const aside = (r: Draft) => <button className="secondary" disabled={!!busy} onClick={() => setLater([r.jobId])}>Later</button>;
  // To a part of this page. A link to "#…" would leave the page: Studio reads it as one of its own addresses.
  const go = (id: string) => () => document.getElementById(id)?.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});

  return <div className="bulk">
    <p className="sect-say">{rows.length} resume{rows.length === 1 ? '' : 's'} wait for your approval. Approved ones leave this page and join the Auto-apply queue.</p>
    <div className="bulk-stats">
      <button onClick={go('bulk-ready')}><strong>{ready.length}</strong><span>Ready to approve</span><small>Approved wording, every check passes</small></button>
      <button onClick={go('bulk-read')}><strong>{reading.length}</strong><span>New wording to read</span><small>Approve the new bullets to make them ready</small></button>
      <button onClick={go('bulk-out')}><strong>{outside.length}</strong><span>Open one by one</span><small>Failing check, low fit or stretch</small></button>
    </div>
    {error && <p role="alert" className="banner error">{error}</p>}

    <div id="bulk-ready"><Section title="Ready to approve" action={<span className="sect-say">{chosen.length} of {ready.length} ticked</span>}
      say={<>Every bullet on these resumes is wording you already approved, and every check passes. Ticked ones are approved
        together. At most {BATCH_PER_COMPANY} per company are ticked for you, so one employer doesn't get a flood; tick more if you want them.</>}>
      {ready.length > 0 && <div className="detail-actions">
        <button className="secondary" onClick={() => all(true)}>Tick all {ready.length}</button>
        <button className="secondary" onClick={() => { setOn(new Set()); setOff(new Set()); }}>Best {BATCH_PER_COMPANY} per company</button>
        <button className="secondary" onClick={() => all(false)}>Untick all</button>
      </div>}
      {groups.map(g => <section key={companyKey(g[0].company)}><h3>{g[0].company} · {g.length} draft{g.length > 1 ? 's' : ''}</h3>
        {g.map(r => <Row key={r.jobId} title={<label className="bulk-tick"><input type="checkbox" checked={picked(r)} onChange={() => flip(r)}/> {r.title}</label>}
          say={about(r, overCap.has(r.jobId) && !picked(r) && `over ${BATCH_PER_COMPANY} per company`)}>
          <a href={`#review/${r.jobId}`}>Open</a>{aside(r)}
          <button className="secondary" disabled={!!busy} onClick={() => void skip(r)}>Skip</button></Row>)}
      </section>)}{!ready.length && <p role="status">Nothing is ready yet. Approve new wording below to fill this list.</p>}
      <ResumeBatch items={chosen.map(({jobId, texSha256, reviewVersion}) => ({jobId, texSha256, reviewVersion}))}
        disabled={!!busy} reconcile={rows => { if (rows.some(x => x.state === 'approved')) void load(); }}/>
    </Section></div>

    <div id="bulk-read"><Section title="New wording to read" say={`These resumes have bullets worded differently from what you approved. Read the new line against the old one.
      Approving it moves the resume to Ready above, and the same wording on any other resume counts as approved too.`}>
      <div className="bulk-cards"><FirstFew rows={reading.map(r => {
        const ws = wordingsOf(r);
        return <article key={r.jobId} className="evidence">
          <strong>{r.company} · {r.title}</strong><p>{about(r)}</p>
          {ws.map(w => <div key={w.key} className="bulk-diff">
            <ins>{w.now}</ins><del>{w.approved}</del>
            {w.jobs.length > 1 && <small>Also on {w.jobs.length - 1} other resume{w.jobs.length > 2 ? 's' : ''}</small>}
          </div>)}
          <div className="detail-actions">
            <button className="secondary" disabled={!!busy} onClick={() => void approveWording(r)}>
              {busy === 'w:' + r.jobId ? 'Saving…' : ws.length > 1 ? `Approve ${ws.length} new bullets` : 'Approve new bullet'}</button>
            {aside(r)}
            <button className="secondary" disabled={!!busy} onClick={() => void skip(r)}>Skip this job</button>
            <a href={`#review/${r.jobId}`}>Edit the resume</a>
          </div>
        </article>;
      })}/>{!reading.length && <p role="status">No new wording to read.</p>}</div></Section></div>

    <div id="bulk-out"><Section title="Open one by one" say="These can't be approved in bulk. Open each one, or switch to One at a time.">
      <FirstFew rows={outside.map(r => <Row key={r.jobId} title={`${r.company} · ${r.title}`} say={<>{about(r)} · <span className={r.ok ? '' : 'bulk-bad'}>{why(r)}</span></>}>
        <a href={`#review/${r.jobId}`}>Open</a>
        <button className="secondary" disabled={!!busy} onClick={() => void run('regen'+r.jobId, async () => {
          await call(`/jobs/${r.jobId}/draft/regenerate`, 'POST', {});
          location.hash = `#review/${r.jobId}`;
        })}>Regenerate</button>
        <button className="secondary" disabled={!!busy} onClick={() => void skip(r)}>Skip</button></Row>)}/>{!outside.length && <p role="status">None.</p>}</Section></div>
  </div>;
}
