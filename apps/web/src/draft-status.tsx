// Whether a resume draft is being written for a job, kept current by the live event stream (and a light poll while
// one is writing, in case an event is missed), so the studio shows progress and never needs a page reload.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';

export type DraftStatus = {state: 'idle' | 'queued' | 'writing' | 'failed'; since: number | null; error: string | null; draftedAt: number | null; ok: boolean | null};

export function useDraftStatus(jobId: string) {
  const [s, setS] = useState<DraftStatus | null>(null), [now, setNow] = useState(Date.now());
  const load = () => call(`/jobs/${jobId}/draft-status`).then(setS).catch(() => {});
  useEffect(() => { void load(); }, [jobId]);
  useLive(load, jobId, 300, {model: true}); // its wait follows the model queue
  const active = s?.state === 'queued' || s?.state === 'writing';
  useEffect(() => {
    if (!active) return;
    const tick = setInterval(() => setNow(Date.now()), 1000), poll = setInterval(() => void load(), 5000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [active, jobId]);
  return {status: s, active, seconds: active && s?.since ? Math.max(0, Math.round((now - s.since) / 1000)) : 0, refresh: load};
}

const clock = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;

// The badge: a spinner and the elapsed time while writing, the error when the last attempt failed.
export function DraftProgress({d}: {d: ReturnType<typeof useDraftStatus>}) {
  const s = d.status;
  if (!s) return null;
  if (s.state === 'queued') return <span className="fo-pill busy" role="status"><span className="fo-spin" aria-hidden="true"/>New draft queued · waiting for the model {clock(d.seconds)}</span>;
  if (s.state === 'writing') return <span className="fo-pill busy" role="status"><span className="fo-spin" aria-hidden="true"/>Writing a new draft… {clock(d.seconds)} (usually under a minute)</span>;
  if (s.state === 'failed' && s.since && (!s.draftedAt || s.since > s.draftedAt)) return <span className="fo-pill bad" role="status" title={s.error || ''}>The new draft failed: {(s.error || 'unknown error').slice(0, 90)}. Review the flagged keywords or facts below, then regenerate.</span>;
  return null;
}
