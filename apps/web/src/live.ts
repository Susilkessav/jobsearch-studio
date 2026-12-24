// The dashboard's one connection to the server's event stream (/api/v1/events), and the hook views use to reload
// themselves when something they show may have changed. The browser reconnects by itself if Studio restarts.
import {useEffect, useRef, useState} from 'react';

export type Change = {kind: string; jobId?: string; say?: string; job?: string; at: number};
const listeners = new Set<(c: Change) => void>();
let source: EventSource | null = null;
function connect() {
  if (source || typeof EventSource === 'undefined') return;
  source = new EventSource('/api/v1/events');
  source.onmessage = e => { const c = JSON.parse(e.data) as Change; for (const f of listeners) f(c); };
  // After a dropped connection anything may have changed while it was down.
  let dropped = false;
  source.onerror = () => { dropped = true; };
  source.onopen = () => { if (dropped) { dropped = false; for (const f of listeners) f({kind: 'reconnect', at: Date.now()}); } };
}
export function onChange(f: (c: Change) => void) { connect(); listeners.add(f); return () => { listeners.delete(f); }; }

// Reload when something changes: at most once per `wait` ms (a burst of events is one reload), only for this job when
// jobId is given, and not while the tab is hidden (it reloads once when you come back). The model queue announces
// itself twice per call; only views that show the queue (model: true) reload for that.
// Views waiting to reload after a change (phase 7): the top bar shows "Updating…" while any is, so a change you
// made is seen coming instead of the screen looking stale for a second or two.
let pending = 0; const watchers = new Set<(n: number) => void>();
const bump = (d: number) => { pending = Math.max(0, pending + d); for (const w of watchers) w(pending); };
export function useUpdating() {
  const [n, setN] = useState(pending);
  useEffect(() => { watchers.add(setN); return () => { watchers.delete(setN); }; }, []);
  return n > 0;
}
export function useLive(load: () => unknown, jobId?: string, wait = 1500, opts: {model?: boolean; kinds?: string[]} = {}) {
  const latest = useRef(load); latest.current = load;
  const kinds = useRef(opts.kinds); kinds.current = opts.kinds;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined, stale = false, running = false, closed = false, marked = false;
    // Only quick reloads count as "updating": a view that refreshes every 30 s isn't waiting on your change.
    const mark = (on: boolean) => { if (on === marked || wait > 5000) return; marked = on; bump(on ? 1 : -1); };
    const run = async () => {
      timer = undefined;
      if (document.hidden || running) { stale = true; return; }
      stale = false; running = true;
      try { await latest.current(); } catch { /* The owning view displays its own errors. */ }
      finally {
        running = false;
        if (stale && !closed && !document.hidden) timer ??= setTimeout(run, wait);
        if (!timer) mark(false);
      }
    };
    const off = onChange(c => { if (c.kind !== 'reconnect' && kinds.current && !kinds.current.includes(c.kind)) return; if (jobId && c.jobId && c.jobId !== jobId) return; if (c.kind === 'model' && !opts.model) return; mark(true); timer ??= setTimeout(run, wait); });
    const shown = () => { if (!document.hidden && stale) timer ??= setTimeout(run, 0); };
    document.addEventListener('visibilitychange', shown);
    return () => { closed = true; mark(false); off(); clearTimeout(timer); document.removeEventListener('visibilitychange', shown); };
  }, [jobId, wait, opts.model]);
}

// A newer dashboard build: Studio's dashboard is rebuilt often, and an open tab kept the old code until
// reloaded (the owner saw Needs you without ✦ Studio draft an hour after it shipped). The served page names its bundle;
// a different name than the one this tab runs means a newer build. Asked once a minute; you choose when to reload,
// so nothing you typed is lost.
export const bundleOf = (html: string) => /\/assets\/index-[\w-]+\.js/.exec(html)?.[0] ?? null;
export function watchForUpdate(show: () => void, every = 60000) {
  const mine = bundleOf(document.documentElement.innerHTML);
  if (!mine) return; // the dev server has no bundle name
  const timer = setInterval(async () => {
    const now = await fetch('/', {cache: 'no-store'}).then(r => r.text()).then(bundleOf, () => null);
    if (now && now !== mine) { clearInterval(timer); show(); }
  }, every);
}
