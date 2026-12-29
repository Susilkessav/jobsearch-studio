import React from 'react';
import {call} from './call.ts';

export function changeRun(jobId: string, action: 'schedule' | 'retry' | 'remove' | 'reached_out', at?: number, chrome = false) {
  return call(`/jobs/${encodeURIComponent(jobId)}/auto`, 'POST', {action, ...(at === undefined ? {} : {at}), ...(chrome ? {chrome} : {})});
}

export function changePacket(jobId: string, id: string, action: 'approve' | 'approve_queue' | 'queue' | 'revoke', at?: number) {
  return call(`/jobs/${encodeURIComponent(jobId)}/auto/packet`, 'POST', {id, action, ...(at === undefined ? {} : {at})});
}

export function ScheduleTime({label, value, set, min}: {label: string; value: string; set: (value: string) => void; min?: string}) {
  return <label className="when">at <input type="datetime-local" aria-label={label} value={value} min={min} onChange={e => set(e.target.value)}/></label>;
}

export function ResolveSubmission({jobId, dispatchId, busy, saved, failed}: {
  jobId: string; dispatchId?: string; busy?: boolean; saved: () => unknown; failed: (message: string) => void;
}) {
  const [saving, setSaving] = React.useState(false);
  if (!dispatchId) return null;
  const resolve = async () => {
    if (saving || !confirm('Did you check the employer portal and verify this application was not submitted? This will let you run it again.')) return;
    setSaving(true);
    try { await call(`/jobs/${encodeURIComponent(jobId)}/auto/not-submitted`, 'POST', {dispatchId}); await saved(); }
    catch (e) { failed((e as Error).message); }
    finally { setSaving(false); }
  };
  return <button className="secondary" disabled={busy || saving} onClick={() => void resolve()}>
    {saving ? 'Recording…' : 'I verified it was not submitted'}</button>;
}
