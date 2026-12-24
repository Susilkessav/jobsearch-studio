// One queue for Studio's calls to the local model. What you clicked (the default) goes before background work
// (pre-written templates, briefs, answer drafts after triage, the worker's tasks); one call at a time; a call already
// running is never interrupted. The priority follows the work through its awaits (AsyncLocalStorage), so a background
// job only has to be started inside background(). The resume process uses a short-lived token to restore its context.
import {randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {announce} from './live.ts';

type Pri = 'now' | 'background';
const ctx = new AsyncLocalStorage<{pri: Pri; label: string; act?: number}>();
// What Studio is doing right now, for the dashboard: each piece of work started through background(),
// labelled() or alongside(), with its job, since when, the step it is on, and whether it is waiting for the model.
// Work started inside work for the same job (or for no job) is shown as that work's current step, not a second line.
export type Doing = {label: string; jobId: string | null; since: number; step: string | null; queued: boolean; taskId?: string};
const doing = new Map<number, Doing>(); let nextAct = 0;
export const activity = () => [...doing.values()];
// For the model gateway's cost controls: is this call background work, and for which job.
export const callContext = () => { const c = ctx.getStore(); return {background: c?.pri === 'background', jobId: c?.act !== undefined ? doing.get(c.act)?.jobId ?? null : null}; };
function track<T>(pri: Pri, label: string, jobId: string | undefined, fn: () => Promise<T>, taskId?: string): Promise<T> {
  const outer = ctx.getStore(), parent = outer?.act !== undefined ? doing.get(outer.act) : undefined;
  if (parent && (!jobId || parent.jobId === jobId)) {
    const before = parent.step; parent.step = label; announce('model');
    return ctx.run({pri, label, act: outer!.act}, fn).finally(() => { parent.step = before; announce('model'); });
  }
  const act = nextAct++; doing.set(act, {label, jobId: jobId || null, since: Date.now(), step: null, queued: false, ...(taskId ? {taskId} : {})}); announce('model');
  return ctx.run({pri, label, act}, fn).finally(() => { doing.delete(act); announce('model'); });
}
const waiting: {pri: Pri; label: string; since: number; go: () => void}[] = [];
let running: {pri: Pri; label: string; since: number} | null = null;
const took: number[] = []; // the last calls' durations, for a wait estimate
const outside = new Map<string, number>(); // work running outside the queue (resume writing), by label

export const background = <T>(label: string, fn: () => Promise<T>, jobId?: string, taskId?: string) => track('background', label, jobId, fn, taskId);
export const labelled = <T>(label: string, fn: () => Promise<T>, jobId?: string) => track(ctx.getStore()?.pri || 'now', label, jobId, fn);

// Only a generator started by Studio gets a token. It restores the server's own context across HTTP.
const writers = new Map<string, NonNullable<ReturnType<typeof ctx.getStore>>>();
export async function withResumeWriter<T>(fn: (token: string) => Promise<T>) {
  const token = randomUUID();
  writers.set(token, ctx.getStore() ?? {pri: 'background', label: 'Writing the resume'});
  try { return await fn(token); } finally { writers.delete(token); }
}
export function resumeModelCall<T>(token: unknown, fn: () => Promise<T>) {
  const writer = typeof token === 'string' ? writers.get(token) : undefined;
  const label = 'Polishing the resume';
  return writer ? ctx.run({...writer, label}, fn) : background(label, fn);
}

let interactiveStreak = 0;

function pump() {
  if (running || !waiting.length) return;
  const nextClick = waiting.findIndex(w => w.pri === 'now');
  const nextBackground = waiting.findIndex(w => w.pri === 'background');
  // Let a waiting draft progress even when clicks keep arriving.
  const useBackground = nextBackground >= 0 && (nextClick < 0 || interactiveStreak >= 4);
  const [w] = waiting.splice(useBackground ? nextBackground : nextClick, 1);
  interactiveStreak = w.pri === 'now' && nextBackground >= 0 ? interactiveStreak + 1 : 0;
  running = {pri: w.pri, label: w.label, since: Date.now()}; announce('model'); w.go();
}
export async function queued<T>(fn: () => Promise<T>): Promise<T> {
  const c = ctx.getStore() || {pri: 'now' as Pri, label: 'a draft you asked for'}, d = c.act !== undefined ? doing.get(c.act) : undefined;
  if (d) d.queued = true;
  await new Promise<void>(go => { waiting.push({...c, since: Date.now(), go}); pump(); });
  if (d) d.queued = false;
  const start = Date.now();
  try { return await fn(); }
  finally { took.push(Date.now() - start); if (took.length > 10) took.shift(); running = null; announce('model'); pump(); }
}
export async function alongside<T>(label: string, fn: () => Promise<T>, jobId?: string): Promise<T> {
  outside.set(label, Date.now()); try { return await track(ctx.getStore()?.pri || 'background', label, jobId, fn); } finally { outside.delete(label); }
}
export function modelStatus(now = Date.now()) {
  const avg = took.length ? took.reduce((a, b) => a + b, 0) / took.length : 45000;
  const nowAhead = waiting.filter(w => w.pri === 'now').length;
  return {running: running && {label: running.label, background: running.pri === 'background', seconds: Math.round((now - running.since) / 1000)},
    waiting: waiting.map(w => ({label: w.label, background: w.pri === 'background'})),
    // A new click waits for the call running now and the clicks already waiting, not for background work.
    clickWaitSeconds: Math.round(((running ? avg / 2 : 0) + nowAhead * avg) / 1000),
    alongside: [...outside.keys()]};
}
export const resetModelQueue = () => { interactiveStreak = 0; waiting.length = 0; running = null; took.length = 0; outside.clear(); doing.clear(); };
