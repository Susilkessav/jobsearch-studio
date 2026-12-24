// Make it stronger (docs/archive/STARTUP-FLOW.md phase 8): Shorter, More specific to them, Add my best proof. The
// rewrite is checked like every draft (POST /messages/:id/rewrite) and shown beside yours; you keep either. Editing by
// choosing, not typing.
import React, {useState} from 'react';
import {call} from './call.ts';

const HOW: [string, string][] = [['shorter', 'Shorter'], ['specific', 'More specific to them'], ['proof', 'Add my best proof']];

export function Stronger({messageId, body, use}: {messageId: string; body: string; use: (text: string) => void | Promise<void>}) {
  const [busy, setBusy] = useState(''), [alt, setAlt] = useState<{how: string; text: string; words: number; was: number} | null>(null), [err, setErr] = useState('');
  const run = async (how: string) => { setBusy(how); setErr(''); setAlt(null);
    try { const x = await call(`/messages/${encodeURIComponent(messageId)}/rewrite`, 'POST', {how, body}); setAlt({how, ...x}); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  return <div className="ds">
    <div className="ds-buttons" role="group" aria-label="Make it stronger">{HOW.map(([k, l]) => <button key={k} type="button" className="secondary" disabled={!!busy} onClick={() => void run(k)}>{busy === k ? 'Rewriting…' : l}</button>)}</div>
    {err && <p className="ds-err" role="status">{err}</p>}
    {alt && <div className="ds-compare" aria-label="Yours and the rewrite">
      <figure><figcaption>Yours · {alt.was} words</figcaption><pre>{body}</pre></figure>
      <figure className="new"><figcaption>{HOW.find(h => h[0] === alt.how)?.[1]} · {alt.words} words · checked against your facts</figcaption><pre>{alt.text}</pre></figure>
      <div className="ds-buttons"><button type="button" className="primary" onClick={() => void Promise.resolve(use(alt.text)).then(() => setAlt(null))}>Use the rewrite</button>
        <button type="button" className="secondary" onClick={() => setAlt(null)}>Keep mine</button></div>
    </div>}
  </div>;
}
