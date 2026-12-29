import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {readReviewSession, saveReviewSession, withoutVersion} from './resume-session.ts';

export const CheckedPdf = React.lazy(() => import('./checked-pdf.tsx'));
export async function checkResume(jobId: string, texSha256: string, surface?: 'job') {
  const proof = await call(`/jobs/${jobId}/resume/check`, 'POST', {texSha256, surface});
  if (!proof.token) throw new Error('Studio did not return a checked preview.');
  const r = await fetch(`/api/v1/jobs/${jobId}/draft.pdf?checked=${encodeURIComponent(proof.token)}`);
  if (!r.ok || !r.headers.get('content-type')?.startsWith('application/pdf'))
    throw new Error('Could not load the checked PDF. Check this resume again.');
  return {token: String(proof.token), expiresAt: Number(proof.expiresAt) || undefined, pdf: new Uint8Array(await r.arrayBuffer()), warnings: proof.warnings as string[]};
}

type Decision = {jobId: string; texSha256: string; token: string; label: string; queueVersion?: string};
const pendingKey = 'studio.pending-resume-approvals';
function readPending(): Decision[] {
  try {
    const rows = JSON.parse(sessionStorage.getItem(pendingKey) || '[]');
    return Array.isArray(rows) ? rows.filter(d => d && typeof d.jobId === 'string' && typeof d.token === 'string'
      && typeof d.texSha256 === 'string' && typeof d.label === 'string') : [];
  } catch { return []; }
}
let pending = readPending();
const active = new Set<string>();
function remember(list: Decision[]) {
  pending = list;
  try { sessionStorage.setItem(pendingKey, JSON.stringify(list)); } catch { /* Still recover in this tab. */ }
  window.dispatchEvent(new Event('resume-pending'));
}
function forget(token: string) { remember(pending.filter(d => d.token !== token)); }

function recordReviewed(d: Decision) {
  const key = d.queueVersion;
  if (!key) return;
  const s = readReviewSession();
  saveReviewSession({...s, completed: {...s.completed, [key]: 'approved'},
    later: withoutVersion(s.later, key), problems: withoutVersion(s.problems, key)});
}

export async function approveResume(d: Decision) {
  if (active.has(d.token)) throw new Error('This approval is already saving.');
  active.add(d.token);
  remember([...pending.filter(p => p.token !== d.token), d]);
  try {
    const r = await fetch(`/api/v1/jobs/${d.jobId}/resume/link`, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(4000),
      body: JSON.stringify({texSha256: d.texSha256, reviewToken: d.token, surface: d.queueVersion ? undefined : 'job'}),
    });
    const result = await r.json();
    if (!r.ok || !result.ok) {
      if (r.status >= 400 && r.status < 500) forget(d.token);
      throw new Error(result.error || result.message || 'Could not confirm the approval.');
    }
    recordReviewed(d);
    forget(d.token);
    return result;
  } catch (e) {
    if (e instanceof TypeError || (e instanceof DOMException && ['AbortError', 'TimeoutError'].includes(e.name)))
      throw new Error('Checking whether your approval was saved. You can keep reviewing.');
    throw e;
  } finally {
    active.delete(d.token);
    window.dispatchEvent(new Event('resume-pending'));
  }
}

// Only read receipts after an interrupted save. A reconnect must never initiate an approval.
export function ApprovalRecovery() {
  const [items, setItems] = useState<Decision[]>([]), [notice, setNotice] = useState('');
  const [missing, setMissing] = useState<string[]>([]);
  useEffect(() => {
    let alive = true, checking = false;
    const refresh = async () => {
      const unresolved = pending.filter(d => !active.has(d.token));
      setItems(unresolved);
      if (checking) return;
      checking = true;
      try {
        for (const d of unresolved) {
          try {
            const r = await fetch(`/api/v1/jobs/${d.jobId}/resume/receipt/${encodeURIComponent(d.token)}`,
              {cache: 'no-store', signal: AbortSignal.timeout(4000)});
            if (!r.ok || !alive) continue;
            const {receipt} = await r.json();
            if (!alive || active.has(d.token) || !pending.some(p => p.token === d.token)) continue;
            if (receipt === null) { setMissing(old => old.includes(d.token) ? old : [...old, d.token]); continue; }
            if (receipt?.reviewToken !== d.token || receipt.texSha256 !== d.texSha256) continue;
            recordReviewed(d);
            window.dispatchEvent(new CustomEvent('resume-recovered', {detail: d}));
            setNotice(`Approval saved for ${d.label}.`);
            forget(d.token);
          } catch { /* Recheck when the server is reachable. */ }
        }
      } finally { checking = false; }
    };
    void refresh();
    const timer = setInterval(() => { if (pending.length) void refresh(); }, 5000);
    window.addEventListener('resume-pending', refresh);
    return () => { alive = false; clearInterval(timer); window.removeEventListener('resume-pending', refresh); };
  }, []);
  if (!items.length && !notice) return null;
  return <aside className="panel approval-recovery" role="status">
    {items.map(d => <p key={d.token}>{missing.includes(d.token) ? 'No approval recorded yet' : 'Checking approval'} for {d.label}.{' '}
      <a href={`#application/${d.jobId}/resume`}>Review resume</a>
      {missing.includes(d.token) && <button className="secondary" onClick={() => forget(d.token)}>Dismiss status</button>}</p>)}
    {notice && <p>{notice} <button className="secondary" onClick={() => setNotice('')}>Dismiss</button></p>}
  </aside>;
}

// Remount for each saved version. An unsaved editor buffer never receives this control.
export function ManualResume({jobId, texSha256, label, saved}: {
  jobId: string; texSha256: string; label: string; saved: (result: any) => void;
}) {
  const [proof, setProof] = useState<Awaited<ReturnType<typeof checkResume>>>(), [ready, setReady] = useState(false);
  const [error, setError] = useState(''), [attempt, setAttempt] = useState(0), [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    void checkResume(jobId, texSha256, 'job').then(p => { if (alive) setProof(p); })
      .catch(e => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [jobId, texSha256, attempt]);
  const approve = async () => {
    if (!ready || saving || !proof) return;
    setSaving(true);
    try { saved(await approveResume({jobId, texSha256, token: proof.token, label})); }
    catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  };
  return <section className="manual-resume">
    <button className="primary" disabled={!ready || saving || !!error} onClick={() => void approve()}>
      {saving ? 'Saving approval…' : 'Approve resume'}</button>
    {error ? <p role="alert">{error} <button className="secondary" onClick={() => {
      setReady(false); setProof(undefined); setError(''); setAttempt(n => n + 1);
    }}>Check again</button></p> : !ready && <p role="status">Checking this resume…</p>}
    {proof?.warnings?.length ? <p>{proof.warnings.join(' · ')}</p> : null}
    {proof && <><a href={`/api/v1/jobs/${jobId}/draft.pdf?checked=${encodeURIComponent(proof.token)}`} download>Download checked PDF</a>
      <React.Suspense fallback={<p>Loading checked preview…</p>}>
        <CheckedPdf pdf={proof.pdf} label={`Checked resume for ${label}`} ready={err => { if (err) setError(err); else setReady(true); }}/>
      </React.Suspense></>}
  </section>;
}
