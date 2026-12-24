// Today → Your imports: each job you imported in the last 7 days and where it is now, with a link to it.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FoldRow} from './pieces.tsx';

type Item = {taskId: string; at: number; state: 'waiting' | 'failed' | 'done'; title: string; company: string; stage: string; note: string | null; href: string};
const TOP = 10;

export function YourImports() {
  const [items, setItems] = useState<Item[] | null>(null), [error, setError] = useState(''), [all, setAll] = useState(false);
  const load = async () => { try { const d = await call('/imports/yours'); setItems(Array.isArray(d?.imports) ? d.imports : []); setError(''); } catch (e) { setError((e as Error).message); } };
  useEffect(() => { void load(); }, []);
  useLive(load, undefined, 3000);
  if (error && !items) return <p role="alert">Your imports couldn't be loaded: {error} <button className="text-button" onClick={() => void load()}>Try again</button></p>;
  if (!items?.length) return null;
  const list = <><ul>{(all ? items : items.slice(0, TOP)).map(i => <li key={i.taskId}>
      <a href={i.href}>{i.company ? `${i.company} · ${i.title}` : i.title}</a>
      <span className={`pill ${i.state === 'failed' ? 'amber' : 'neutral'}`}>{i.state === 'waiting' && <span className="spinner" aria-hidden="true"/>}{i.stage}</span>
      {i.note && <small>{i.note}</small>}</li>)}</ul>
    {items.length > TOP && <p><button className="secondary" onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button></p>}</>;
  const stages = new Map<string, number>(); for (const i of items) stages.set(i.stage, (stages.get(i.stage) || 0) + 1);
  const most = [...stages].sort((a, b) => b[1] - a[1]), rest = most.slice(3).reduce((n, [, k]) => n + k, 0);
  return <FoldRow label="Your imports" title={`${items.length} import${items.length === 1 ? '' : 's'} in the last 7 days`}
    say={[...most.slice(0, 3).map(([s, n]) => `${n} ${s.charAt(0).toLowerCase()}${s.slice(1)}`), ...(rest ? [`${rest} other`] : [])].join(' · ')}><div className="own-imports">{list}</div></FoldRow>;
}
