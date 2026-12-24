// One toast for the whole dashboard (docs/archive/CALM-STUDIO.md phase 6). A press answers where
// you pressed it: "Working…", then "✓ Done" for a moment, or why it failed (in a toast). Anything you can take back
// (Save, Skip) says what happened in a toast with Undo for 8 seconds. Toasts sit in a corner and never cover the page.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';

type Toast = {id: number; text: string; undo?: () => Promise<unknown>; bad?: boolean};
let push: (t: Omit<Toast, 'id'>) => void = () => {};
export const toast = (text: string, opts: {undo?: () => Promise<unknown>; bad?: boolean} = {}) => push({text, ...opts});

export function Toasts() {
  const [list, setList] = useState<Toast[]>([]);
  const drop = (id: number) => setList(l => l.filter(t => t.id !== id));
  useEffect(() => { push = t => { const id = Date.now() + Math.random(); setList(l => [...l.slice(-2), {...t, id}]); setTimeout(() => drop(id), 8000); };
    return () => { push = () => {}; }; }, []);
  return <div className="toasts" role="status" aria-live="polite">{list.map(t => <div key={t.id} className={`toast${t.bad ? ' bad' : ''}`}>
    <span>{t.text}</span>
    {t.undo && <button className="text-button" onClick={async () => { drop(t.id); try { await t.undo!(); toast('Undone.'); } catch (e) { toast((e as Error).message, {bad: true}); } }}>Undo</button>}
    <button className="text-button" aria-label="Dismiss" onClick={() => drop(t.id)}>×</button></div>)}</div>;
}

// Save, Skip and their undo for one job, by the revision it had (a change makes it the next one).
const STATE_SAY: Record<string, string> = {saved: 'Saved.', dismissed: 'Skipped.', seen: 'Back in the Inbox.', unread: 'Back in the Inbox.'};
export async function setJobState(job: {id: string; title?: string; userState: string; userRevision: number}, state: string, reload?: () => unknown, undone?: () => unknown) {
  await call(`/jobs/${job.id}/user-state`, 'PUT', {state, revision: job.userRevision || 1});
  const before = job.userState || 'unread', rev = (job.userRevision || 1) + 1;
  toast(`${job.title ? `${job.title}: ` : ''}${STATE_SAY[state] || 'Done.'}`, {undo: async () => { await call(`/jobs/${job.id}/user-state`, 'PUT', {state: before, revision: rev}); await undone?.(); await reload?.(); }});
  await reload?.();
}
