// Working now: what Studio is doing at this moment, from /api/v1/activity, wherever it matters: Activity and
// the sidebar chip (everything), a job's page (work on that job) and its row in Today and Pipeline (a "working" tag). One shared copy
// for the page: read when anything changes, every 5 seconds while something runs, every 30 when idle.
import React, {useEffect, useState} from 'react';
import {taskHref} from './tasks.tsx';
import {onChange} from './live.ts';
import {Section} from './pieces.tsx';

type Item = {what: string; step: string | null; waitingForModel: boolean; seconds: number; jobId: string | null; job: string | null; taskId?: string};
type Activity = {working: Item[]; waiting: {what: string; n: number}[]; nextAuto: {jobId: string; job: string | null; at: number; say?: string} | null; failed: number; yours?: number; clickWaitSeconds: number};

let running = false, changed = false;
let current: Activity | null = null, timer: ReturnType<typeof setTimeout> | undefined, last = 0;
const subs = new Set<(a: Activity | null) => void>();
async function refresh() {
  if (running) { changed = true; return; }
  running = true; changed = false; last = Date.now(); clearTimeout(timer);
  try { const r = await fetch('/api/v1/activity'); const d = r.ok ? await r.json() : null; current = Array.isArray(d?.working) ? d : null; } catch { current = null; }
  running = false;
  subs.forEach(f => f(current));
  if (subs.size) timer = setTimeout(refresh, changed ? 1000 : current?.working.length ? 5000 : 30000);
}
// A burst of live events is one read. It listens once something on screen shows activity, not when this file loads:
// connecting before the page is drawn let the first events go by before the sidebar's list was listening.
let listening = false;
function useActivity() {
  const [a, setA] = useState(current);
  useEffect(() => {
    subs.add(setA);
    if (!listening) { listening = true; onChange(() => { if (subs.size && Date.now() - last > 1000) void refresh(); }); }
    if (subs.size === 1) void refresh();
    return () => { subs.delete(setA); };
  }, []);
  return a;
}

const elapsed = (s: number) => s < 60 ? 'just started' : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min`;
// "Writing the resume — Polishing the resume (waiting for the model) · 3 min"
const say = (w: Item) => `${w.what}${w.step && w.step !== w.what ? ` — ${w.step}` : ''}${w.waitingForModel ? ' (waiting its turn for the model)' : ''} · ${elapsed(w.seconds)}`;
const at = (t: number) => new Date(t).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'});

// A job's page: what Studio is doing for this job right now, and when Auto-apply runs it next.
export function JobWorking({jobId}: {jobId: string}) {
  const a = useActivity(), mine = a?.working.filter(w => w.jobId === jobId) || [], next = a?.nextAuto?.jobId === jobId ? a.nextAuto : null;
  if (!mine.length && !next) return null;
  return <div className="working-job" role="status">
    {mine.map((w, i) => <p key={i}><span className="spinner" aria-hidden="true"/> Working on this job: {say(w)}. This page updates when it finishes.</p>)}
    {next && <p>Auto-apply runs this application: {next.say || `at ${at(next.at)}`}.</p>}
  </div>;
}

// A row in Today or Pipeline: a tag while Studio is working on that job.
export function WorkingTag({jobId}: {jobId: string}) {
  const w = useActivity()?.working.find(x => x.jobId === jobId);
  return w ? <span className="pill working"><span className="spinner" aria-hidden="true"/>{w.what}</span> : null;
}

// The sidebar's status: a line that opens Activity, and under it what is running (up to 3) and what waits. Phase 3
// left only the count, and the owner could no longer see a job move.
export function WorkingChip() {
  const a = useActivity();
  // Without a status (Studio restarting), the chip is still the way to Activity.
  if (!a) return <a className="working-chip" href="#activity">Activity</a>;
  const n = a.working.length, failed = (a.yours || 0) + a.failed, waiting = a.waiting.reduce((sum, w) => sum + w.n, 0);
  return <div className="working-status" aria-live="polite"><a className="working-chip" href="#activity" title="Everything Studio is doing: Activity">
    {n ? <><span className="spinner" aria-hidden="true"/>{n} working</> : <><span className="live-dot" aria-hidden="true"/>Idle</>}
    {(a.yours || 0) > 0 ? <b className="needs-you"> · {a.yours} need{a.yours === 1 ? 's' : ''} you</b> : failed > 0 ? <span title="Background work that failed today: Studio retries or pauses it, nothing for you to do"> · {failed} failed today</span> : null}
  </a>
    {n > 0 && <ul aria-label="Running now">{a.working.slice(0, 3).map((w, i) => <li key={w.taskId || i}><a href={w.jobId ? `#application/${w.jobId}` : w.taskId ? taskHref(w.taskId) : '#activity'}>{w.job || w.what}</a>{w.job && <small>{w.what}</small>}</li>)}</ul>}
    {(n > 3 || waiting > 0) && <small>{[n > 3 ? `${n - 3} more running` : '', waiting ? `${waiting} waiting` : ''].filter(Boolean).join(' · ')}</small>}
  </div>;
}

// Activity: everything Studio is doing, in one place. Running now, waiting its turn, the next Auto-apply run.
export function ActivityNow() {
  const a = useActivity();
  if (!a) return <Section title="Running now"><p role="status">Loading…</p></Section>;
  return <Section title="Running now">
    {a.working.length ? <ul>{a.working.map((w, i) => <li key={i}>
      {w.jobId ? <><a href={`#application/${w.jobId}`}>{w.job || 'a job'}</a> · </> : null}{w.taskId ? <a href={taskHref(w.taskId)}>{say(w)}</a> : <span>{say(w)}</span>}</li>)}</ul>
      : <p>Nothing is running.</p>}
    {a.waiting.length > 0 && <p>Waiting its turn: {a.waiting.map(w => `${w.what.toLowerCase()} (${w.n})`).join(', ')}</p>}
    {a.clickWaitSeconds >= 60 && <p>Something you start now waits about {Math.round(a.clickWaitSeconds / 60)} min for the model.</p>}
    {a.nextAuto && <p>Next Auto-apply run: <a href={`#application/${a.nextAuto.jobId}`}>{a.nextAuto.job || 'a job'}</a>, {a.nextAuto.say || `at ${at(a.nextAuto.at)}`}</p>}
  </Section>;
}
