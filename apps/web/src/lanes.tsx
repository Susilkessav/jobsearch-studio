import {changeRun} from './application-actions.tsx';
// Lane C's list on Today (docs/archive/STEADY-APPLYING.md phase 7): fresh, fitting jobs Studio picked by your rule and
// sends at 6 PM unless you remove them. Scan it for the ones that are wrong; everything else goes. Hidden when empty.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FoldRow} from './pieces.tsx';

export function LaneList() {
  const [d, setD] = useState<any>(null), [msg, setMsg] = useState(''), [busy, setBusy] = useState('');
  const load = async () => setD(await call('/lanes'));
  useEffect(() => { void load().catch(() => {}); }, []);
  useLive(load, undefined, 10000);
  if (!d || (!d.jobs.length && d.on)) return null;
  const run = (name: string, f: () => Promise<string>) => async () => { setBusy(name); try { setMsg(await f()); await load(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); } };
  const at = `Going out at ${d.sendHour > 12 ? d.sendHour - 12 : d.sendHour} ${d.sendHour >= 12 ? 'PM' : 'AM'}`;
  const body = <>
    <div className="section-title"><h2>{at} <span>{d.jobs.length}</span></h2>
      <span>Posted in the last 48 hours, fit {d.fit}+, on sites that submit by themselves; remove any that's wrong ·{' '}
        <button className="text-button" disabled={!!busy} onClick={run('on', async () => { const r = await call('/lanes', 'PUT', {on: !d.on}); return r.on ? 'Lane C is on: Studio picks fresh, fitting jobs by your rule.' : 'Lane C is off: nothing more is picked by rule.'; })}>{d.on ? 'Turn off' : 'Turn on'}</button></span></div>
    {!d.on && <p className="provenance">Lane C is off: Studio picks nothing by rule. Jobs already on the list still go unless you remove them.</p>}
    {msg && <p role="status" className="provenance">{msg}</p>}
    {d.jobs.map((j: any) => <article className="evidence pipe-row" key={j.jobId}>
      <div><strong>{j.company} · <a href={`#application/${j.jobId}`}>{j.title}</a></strong><span>{j.say}</span></div>
      <div className="detail-actions"><button className="secondary" disabled={!!busy} onClick={run(j.jobId, async () => { await changeRun(j.jobId, 'remove'); return `${j.company}: removed; it won't be sent.`; })}>Remove</button></div>
    </article>)}</>;
  return <FoldRow label="Going out by your rule" title={`${at}: ${d.jobs.length}`} say={d.on ? 'Remove any that are wrong; the rest go' : 'Lane C is off: Studio picks nothing by rule'}>{body}</FoldRow>;
}
