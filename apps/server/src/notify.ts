// Mac notifications for what needs you (backlog item 10): every 5 minutes, anything new since the last check (an
// application Auto-apply left for you or that is ready to submit, a reply, a follow-up due today) becomes one notification
// that sums it up, never one per item and never the same item twice. Read from the database only (no network). On by
// default; Today has the switch. Shown by macOS (osascript), on this Mac only.
import {execFile} from 'node:child_process';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {startupDay} from './startups.ts';

const setting = (store: Store, key: string) => { const r = store.db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(key) as {value_json: string} | undefined; return r ? JSON.parse(r.value_json) : null; };
const save = (store: Store, key: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key, JSON.stringify(v));
export const notificationsOn = (store: Store) => setting(store, 'notifications') !== false;

// Everything waiting on you now, each with a stable key and the words for its kind.
export function waiting(store: Store, now = Date.now()) {
  const db = store.db, end = new Date(now); end.setHours(23, 59, 59, 999);
  const items: {key: string; kind: 'application' | 'reply' | 'followup'; company: string}[] = [];
  for (const r of db.prepare("SELECT job_id, state FROM auto_apply WHERE state IN ('left_for_you','would_submit')").all() as any[])
    items.push({key: `auto:${r.job_id}:${r.state}`, kind: 'application', company: (store.job(r.job_id) as any)?.company || 'a job'});
  for (const m of db.prepare("SELECT m.id, m.job_id, coalesce(c.company_key, '') co FROM messages m LEFT JOIN contacts c ON c.id=m.contact_id WHERE m.direction='in' AND m.created_at>=?").all(now - 14 * 86400000) as any[])
    items.push({key: `reply:${m.id}`, kind: 'reply', company: (m.job_id && (store.job(m.job_id) as any)?.company) || m.co || 'someone'});
  for (const f of db.prepare("SELECT id, job_id FROM followups WHERE state='pending' AND due_at<=?").all(end.getTime()) as any[])
    items.push({key: `follow:${f.id}`, kind: 'followup', company: (f.job_id && (store.job(f.job_id) as any)?.company) || 'a contact'});
  return items;
}

// One line for what's new: "2 replies (one employer, Adyen) · 1 application to finish (Bioscope AI)".
export function summary(items: ReturnType<typeof waiting>) {
  const words = {reply: ['reply', 'replies'], application: ['application to finish', 'applications to finish'], followup: ['follow-up due', 'follow-ups due']} as const;
  return (['reply', 'application', 'followup'] as const).map(k => { const xs = items.filter(i => i.kind === k); if (!xs.length) return '';
    const names = [...new Set(xs.map(x => x.company))]; return `${xs.length} ${words[k][xs.length === 1 ? 0 : 1]} (${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''})`; })
    .filter(Boolean).join(' · ');
}

export type Notifier = (title: string, text: string) => void;
const clean = (s: string) => s.replace(/["\\]/g, "'").replace(/\s+/g, ' ').slice(0, 240);
export const macNotify: Notifier = (title, text) => { execFile('osascript', ['-e', `display notification "${clean(text)}" with title "${clean(title)}"`], () => {}); };

// The first check only remembers what is already waiting (no burst of old news when Studio starts).
export function notifyTick(store: Store, notify: Notifier = macNotify, now = Date.now()) {
  if (!notificationsOn(store)) return null;
  const items = waiting(store, now), seen = setting(store, 'notified_keys') as string[] | null;
  const fresh = seen ? items.filter(i => !seen.includes(i.key)) : [];
  save(store, 'notified_keys', [...new Set([...(seen || []), ...items.map(i => i.key)])].slice(-500));
  if (!fresh.length) return null;
  const text = summary(fresh); notify('JobSearch Studio needs you', text); return text;
}

// The startup nudges (docs/archive/STARTUP-FLOW.md phase 9, owner: 8 AM and 5 PM). At 8 AM on weekdays, one line for
// today's session; at 5 PM, only if today's minimum isn't met. Each at most once a day; off with the same switch.
export function startupNudge(store: Store, notify: Notifier = macNotify, now = Date.now()) {
  if (!notificationsOn(store)) return null;
  const at = new Date(now), h = at.getHours(), wd = at.getDay(), today = at.toISOString().slice(0, 10);
  if (wd === 0 || wd === 6) return null;
  const slot = h >= 17 ? 'pm' : h >= 8 ? 'am' : null; if (!slot) return null;
  const sent = (setting(store, 'startup-nudges') || {}) as Record<string, string>; if (sent[slot] === today) return null;
  const d = startupDay(store, now), open = d.today.filter((r: any) => r.stage === 'today').length;
  const replies = [...d.followups, ...d.today, ...d.inMotion].filter((r: any, i, all) => r.awaiting && all.findIndex((x: any) => x.key === r.key) === i).length;
  const minutes = replies * 3 + d.followups.length * 2 + open * 3;
  let text: string | null = null;
  if (slot === 'am' && (open || replies || d.followups.length))
    text = [replies && `${replies} ${replies === 1 ? 'reply' : 'replies'} to answer`, d.followups.length && `${d.followups.length} follow-up${d.followups.length === 1 ? '' : 's'}`, open && `${open} startup${open === 1 ? '' : 's'}`].filter(Boolean).join(', ') + ` · about ${minutes} min. Startups → Start today's session.`;
  if (slot === 'pm' && d.done < d.perDay && open) text = `${d.done} of ${d.perDay} startups worked today: ${open} left, about ${open * 3} min.`;
  save(store, 'startup-nudges', {...sent, [slot]: today});
  if (text) notify(slot === 'am' ? "Today's startups" : 'Startups: still time today', text);
  return text;
}

export function notifyRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/notifications', async () => ({on: notificationsOn(store)}));
  app.put('/api/v1/notifications', {schema: {body: {type: 'object', additionalProperties: false, required: ['on'], properties: {on: {type: 'boolean'}}}}}, async req => {
    save(store, 'notifications', (req.body as any).on); return {on: notificationsOn(store)};
  });
}
