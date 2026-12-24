// Phase 27, form help: what the last Fill on a job left open, grouped by what you do about it, read from the Fill's own
// notes (rules, no model). The side panel writes one note per open field; the same words always mean the same cause.
// Shown in the job's Questions step above its answers, so each says "below" (it used to send you to Today).
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';

const REASONS: [RegExp, string][] = [
  [/answer it under needs you/i, 'Answer it below: it fills on every form that asks'],
  [/your kb says .*ok it|ok it under needs you/i, 'Yours to OK (sensitive): check it below; saving is your OK'],
  [/no option matches|is not an option|not in the site's list|is not in the list/i, "The site's list doesn't have your answer: pick once on the page (it's remembered)"],
  [/checkboxes and radio buttons are left to you|consent|acknowledg/i, 'A tick only you give, on the page'],
  [/upload|attach/i, 'Check the upload on the page'],
  [/page now shows|the page shows/i, 'The page changed what was typed: check the field'],
  [/couldn't open the list|did not open/i, "The list wouldn't open for Studio: choose on the page"],
  [/no answer yet/i, 'Studio has no answer: answer it below, or on the page (Remember my edits keeps it)'],
];
export function fillHelp(store: Store, jobId: string) {
  const r = store.db.prepare("SELECT details_json d, created_at at FROM job_events WHERE job_id=? AND kind='autofill' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as {d: string; at: number} | undefined;
  if (!r) return null;
  const f = JSON.parse(r.d), groups = new Map<string, string[]>();
  for (const o of (f.open || []) as string[]) {
    const [label, ...rest] = String(o).split(': '), note = rest.join(': ');
    const reason = REASONS.find(([re]) => re.test(note || label))?.[1] || 'Other: see the side panel after Fill';
    groups.set(reason, [...new Set([...(groups.get(reason) || []), label.trim()])]);
  }
  return {at: r.at, url: f.url || null, requiredOpen: f.summary?.requiredOpen ?? null, groups: [...groups].map(([reason, fields]) => ({reason, fields}))};
}
export function fillHelpRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/jobs/:id/fill-help', async req => fillHelp(store, (req.params as any).id) || {at: null, groups: []});
}
