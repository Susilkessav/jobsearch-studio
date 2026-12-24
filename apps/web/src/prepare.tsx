import React, {useState} from 'react';
import {call} from './call.ts';
import {toast} from './act.tsx';

export const prepareApplication = (jobId: string) => call(`/deck/${jobId}`, 'POST', {action: 'apply'});
export const preparationMessage = (r: {status: string; why?: string[]}) => r.status === 'skipped'
  ? `${r.why?.[0] || 'The fit check says skip'}. Nothing was queued.`
  : 'Preparing. Studio approves the Truthful resume by rule when every line uses your approved wording and every check passes.';

// Inbox: tick a few jobs, then Prepare them all at once.
export function PrepareBar({picked, clear, restore}: {picked: string[]; clear: () => void; restore: (ids: string[]) => void}) {
  const [ids, setIds] = useState<string[]>([]), [msg, setMsg] = useState(''), [done, setDone] = useState(0);
  if (!picked.length && !msg && !ids.length) return null;
  // Any number: sent 10 at a time (each job's fit check runs while the request waits), all in one batch (more
  // than 10 picked switched the button off). The picks clear when it starts: leaving the Inbox mid-run used to bring
  // the same picks back with Prepare pressable again, and a second press prepared all of them twice.
  // A send that fails (Studio restarted: 17 of 24 picks were lost) puts the unsent picks back, so Prepare can
  // send them again; the server skips any it prepared in the last minutes.
  const go = async () => { const list = picked; setIds(list); clear(); setMsg(''); setDone(0); let i = 0;
    try { let batch: string | undefined, d: any;
      for (; i < list.length; i += 10) {
        d = await call('/prepare', 'POST', {jobIds: list.slice(i, i + 10), ...(batch ? {batch} : {})}); batch = d.batch; setDone(Math.min(list.length, i + 10));
      }
      setMsg(`Preparing: ${d.summary}. Follow it in Today.`); toast(`Preparing ${list.length}: ${d.summary}.`); }
    catch (e) { restore(list.slice(i)); toast(`${(e as Error).message} ${list.length - i} not sent: they're picked again, press Prepare to send them.`, {bad: true}); }
    finally { setIds([]); } };
  return <div className="checklist" role="region" aria-label="Prepare picked jobs">
    {picked.length > 0 && <><strong>{picked.length} picked</strong> <button className="primary" disabled={!!ids.length} onClick={() => void go()}>{`Prepare ${picked.length === 1 ? 'this application' : `these ${picked.length} applications`}`}</button>
      {' '}<button className="secondary" onClick={clear}>Clear</button>{picked.length > 10 && <span> Sent 10 at a time; each takes a few seconds.</span>}</>}
    {ids.length > 0 && <span role="status"><span className="spinner"/> Preparing {done} of {ids.length}… keep Studio open until it finishes.</span>}
    {msg && <span role="status"> {msg} <a href="#today">Today</a></span>}
  </div>;
}
