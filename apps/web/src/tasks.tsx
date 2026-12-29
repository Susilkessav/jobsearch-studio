import {sourceHref} from '../../../packages/contracts/src/studio-links.ts';
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FirstFew} from './find.tsx';
import {Row, Section} from './pieces.tsx';
import {dayTime} from './dates.ts';

export type Task = {
  id: string; kind: string; entity_id: string; label: string; state: string; attempts: number; due_at: number; error: string | null;
  posting: {url: string | null; title: string} | null;
  result: {jobIds: string[]; existing?: string[]; fromText?: string[]; restored?: string[]} | null;
};
// Background work lives on Activity (phase 3; before, Settings → System).
export const taskHref = (id: string) => `#activity/${encodeURIComponent(id)}`;
export const taskAction = (id: string, action: 'retry' | 'cancel') => call(`/tasks/${encodeURIComponent(id)}/${action}`, 'POST', {});
export const taskStatus = (t: Task) => ({
  queued: t.error ? 'Waiting to retry' : 'Queued', running: 'Running', succeeded: 'Completed', failed: 'Failed', cancelled: 'Cancelled',
}[t.state] || t.state);

export function Tasks({taskId}: {taskId?: string}) {
  const [rows, setRows] = useState<Task[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState('');
  async function load() {
    const d = taskId ? {tasks: [await call(`/tasks/${encodeURIComponent(taskId)}`)]} : await call('/tasks');
    setRows(d.tasks); setError('');
  }
  const refresh = () => load().catch(e => setError(e.message));
  useEffect(() => {
    setRows([]);
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
    return () => clearInterval(timer);
  }, [taskId]);
  useLive(refresh, undefined, 1500, {kinds: ['task', 'api']});
  async function act(id: string, action: 'retry' | 'cancel') {
    setBusy(id); setError('');
    try { await taskAction(id, action); await load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }
  // What failed first, then what runs and what waits.
  const order = (t: Task) => ['failed', 'cancelled', 'running'].indexOf(t.state) + 1 || 9;
  return <Section title={rows.length > 1 ? `Background work · ${rows.length}` : 'Background work'}>
    {taskId && <a href="#activity">Show all background work</a>}
    {error && <p role="alert">{error}</p>}{!rows.length && !error && <p>No pending or failed work.</p>}
    <FirstFew cap={10} rows={[...rows].sort((a, b) => order(a) - order(b)).map(r => <Row key={r.id} title={<>{taskId ? r.label : <a href={taskHref(r.id)}>{r.label}</a>} · {taskStatus(r)}</>}
      say={<>{r.posting && `${r.posting.title || r.posting.url} · `}{r.attempts} attempt(s){r.state === 'queued' ? ` · next check ${dayTime(r.due_at)}` : ''}{r.error && ` · ${r.error}`}</>}>
        {r.kind === 'import' && r.result?.jobIds?.map(id => <a key={id} href={`#application/${encodeURIComponent(id)}`}>Open imported job</a>)}
        {r.kind === 'collect' && <a href={sourceHref(r.entity_id)}>Open employer board</a>}
      {r.state === 'queued' && <button className="secondary" disabled={!!busy} onClick={() => void act(r.id, 'cancel')}>Cancel waiting task</button>}
      {['failed', 'cancelled'].includes(r.state) && <button className="secondary" disabled={!!busy} onClick={() => void act(r.id, 'retry')}>Retry</button>}
    </Row>)}/>
  </Section>;
}

// Imports that failed, in one list grouped by where they came from and why (phase 5). Retry waits for each
// site's own wait to pass; Clear sets a group aside.
export function FailedImports({paste}: {paste?: () => void}) {
  const [d, setD] = useState<{groups: any[]} | null>(null), [msg, setMsg] = useState(''), [busy, setBusy] = useState('');
  const load = async () => setD(await call('/imports/failed'));
  useEffect(() => { void load().catch(e => setMsg(e.message)); }, []);
  useLive(load, undefined, 5000, {kinds: ['task']});
  const act = (key: string, action: 'retry' | 'clear') => async () => { setBusy(key + action);
    try { const r = await call('/imports/failed', 'POST', {key, action}); setMsg(action === 'retry' ? `${r.changed} queued again, 5 seconds apart.` : `${r.changed} set aside.`); await load(); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(''); } };
  if (!d) return <Section title="Imports that failed"><p role="status">Loading…</p></Section>;
  const total = d.groups.reduce((n, g) => n + g.n, 0);
  return <Section title={`Imports that failed · ${total}`}>
    {msg && <p role="status">{msg}</p>}
    {!total ? <p>None.</p> : <FirstFew rows={d.groups.map(g => <Row key={g.key} title={`${g.from} · ${g.n}`} say={<>{g.why}{g.examples[0]?.url && <> · <a href={g.examples[0].url} target="_blank" rel="noreferrer">an example</a></>}</>}>
        {(g.ready > 0 || g.waitUntil) && <button className="text-button" disabled={!!busy || !g.ready} title={g.ready ? undefined : `The site asked to wait until ${dayTime(g.waitUntil)}`} onClick={act(g.key, 'retry')}>Retry {g.ready < g.n ? g.ready : ''}</button>}
          {paste && /paste the description/i.test(g.why) && <button className="text-button" onClick={paste}>Paste a description</button>}
          <button className="text-button" disabled={!!busy} onClick={act(g.key, 'clear')}>Clear</button></Row>)}/>}
  </Section>;
}
