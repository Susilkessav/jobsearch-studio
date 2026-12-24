// When a run stops: where, why, the one thing to do now, and what happens then (docs/UNIVERSAL-APPLYING.md §4.6). Under
// the job's next step, with every question already known, so you aren't stopped once for each.
import React, {useEffect, useState} from 'react';
import {changeRun} from './application-actions.tsx';
import {call} from './call.ts';
import {useLive} from './live.ts';

type Handoff = {jobId: string; runId: string; at: number; code: string; detail: string | null; reason: string | null; submit: string; browser: string;
  next: 'answer' | 'resume' | 'page' | 'review' | 'sent' | 'wait' | 'none' | 'again'; say: string; questions: {label: string; page: boolean; sensitive: boolean}[];
  fields: {id: string; label: string; why: string}[]; again: boolean; show: boolean; url: string | null; chrome: boolean; then: string};

// The tab it stopped on, through the extension (extension/studio.js). No answer: another browser, or no extension.
const showTab = (h: Handoff, field = '') => new Promise<boolean>(done => {
  const heard = (e: MessageEvent) => { if (e.source === window && e.data?.studioShown?.jobId === h.jobId) end(e.data.studioShown.ok === true); };
  const end = (ok: boolean) => { removeEventListener('message', heard); clearTimeout(late); done(ok); }, late = setTimeout(() => end(false), 3000);
  addEventListener('message', heard); postMessage({studioShow: {jobId: h.jobId, runId: h.runId, field}}, location.origin);
});

export function HandoffCard({jobId, company, mode, will, retry, show, changed, otherwise}: {jobId: string; company: string; mode: string; will: string; retry: boolean; otherwise: React.ReactNode; show: (section: 'questions' | 'review') => void; changed: () => Promise<unknown>}) {
  const [h, setH] = useState<Handoff | null>(null), [busy, setBusy] = useState(''), [msg, setMsg] = useState(''), [gone, setGone] = useState(false);
  const load = () => call(`/jobs/${jobId}/handoff`).then(d => setH(d.handoff)).catch(() => {});
  useEffect(() => { setH(null); setMsg(''); setGone(false); void load(); }, [jobId]);
  useLive(load, jobId, 2000);
  if (!h) return otherwise; // a stop from before runs kept a record
  const act = (name: string, run: () => Promise<string>) => async () => { setBusy(name); setMsg(''); try { setMsg(await run()); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); await load(); } };
  const see = (field?: string) => act('show', async () => { const ok = await showTab(h, field); setGone(!ok);
    return ok ? 'Its tab is in front now.' : 'That page is gone, or it isn’t in this browser. Anything typed there may be lost. Open the posting again to start over.'; });
  const rerun = (chrome: boolean) => act(chrome ? 'chrome' : 'retry', async () => { await changeRun(jobId, 'retry', undefined, chrome); await changed();
    return chrome ? 'Your Chrome opens it within a minute and fills it. You press Submit there.' : 'Running it again. This page updates when it finishes.'; });
  const open = h.url && (!h.show || gone) && h.next !== 'sent', first = 'primary', rest = 'secondary';
  return <section className="checklist" aria-label={`Auto-apply stopped: ${company}`}>
    <strong>{h.say}</strong>
    <p>{h.browser === 'studio' ? 'Studio’s own browser' : 'Your Chrome'} stopped here {new Date(h.at).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}: {h.code.replace(/_/g, ' ')}{h.detail ? ` (${h.detail.replace(/_/g, ' ')})` : ''}.{h.reason ? ` ${h.reason}` : ''}</p>
    {h.fields.length > 0 && <ul aria-label="Fields to check">{h.fields.map(f => <li key={f.id}>{f.label}: {f.why}{h.show && !gone && <> <button className="text-button" aria-label={`Show ${f.label} on ${company}’s page`} disabled={!!busy} onClick={see(f.id)}>Show it</button></>}</li>)}</ul>}
    {h.questions.length > 0 && <details open={h.next === 'answer'}><summary>{h.questions.length} question{h.questions.length === 1 ? '' : 's'} still open</summary><ul>{h.questions.map((q, i) => <li key={i}>{q.label}{q.sensitive ? ' · sensitive' : ''}{q.page ? ' · on the employer’s page' : ''}</li>)}</ul></details>}
    <p>
      {h.next === 'answer' && <button className={first} onClick={() => show('questions')}>Answer the questions</button>}
      {h.next === 'resume' && <a className={first} href={`#review/${jobId}`}>Open the resume</a>}
      {h.next === 'review' && <button className={first} onClick={() => show('review')}>Review what will be sent</button>}{' '}
      {h.show && !gone && <button className={h.next === 'page' ? first : rest} aria-label={`Show me ${company}’s page`} disabled={!!busy} onClick={see()}>{busy === 'show' ? 'Looking…' : 'Show me'}</button>}{' '}
      {h.chrome && <button className={h.next === 'page' ? first : rest} aria-label={`Open ${company} in my Chrome`} disabled={!!busy} onClick={rerun(true)}>{busy === 'chrome' ? 'Moving…' : 'Open in my Chrome'}</button>}{' '}
      {open && <a href={h.url!} target="_blank" rel="noreferrer">Open the posting ↗</a>}{' '}
      {h.again && retry && <button className={h.next === 'again' ? first : rest} disabled={!!busy || mode === 'off'} onClick={rerun(false)}>{busy === 'retry' ? 'Starting…' : 'Run Auto-apply again'}</button>}
    </p>
    {h.then && <p className="provenance">{h.then}{h.again ? ` ${will}` : ''}</p>}
    {msg && <p role="status">{msg}</p>}
  </section>;
}
