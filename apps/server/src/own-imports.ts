// Your imports: every job you imported yourself and where it is now, so none of them just disappears.
// Before, one the fit check skipped or a filter hid was only in All jobs, and nothing said so.
import type {FastifyInstance} from 'fastify';
import {fitSkipped} from './counts.ts';
import {isOwnImport} from './origin.ts';
import {whereJobsAre} from './search.ts';
import {inYourPlaces, type Store} from './store.ts';

type Row = {id: string; entity_id: string; input_key: string; state: string; created_at: number; payload_json: string; error: string | null};
export type OwnImport = {taskId: string; at: number; state: 'waiting' | 'failed' | 'done'; jobId: string | null; title: string; company: string; stage: string; note: string | null; href: string};

export function ownImports(store: Store, opts: {since?: number; taskId?: string} = {}): OwnImport[] {
  const rows = (store.db.prepare(`SELECT id,entity_id,input_key,state,created_at,payload_json,json_extract(last_error_json,'$.message') error FROM tasks
    WHERE kind='import' AND entity_id='manual' AND state<>'cancelled' AND ${opts.taskId ? 'id=?' : 'created_at>=?'} ORDER BY created_at DESC, rowid DESC`)
    .all(opts.taskId ?? opts.since ?? Date.now() - 7 * 86400000) as Row[]).filter(t => isOwnImport(t.entity_id, t.input_key));
  // A job later joined with its duplicate is shown as the one kept.
  const kept = store.db.prepare('SELECT coalesce(merged_into_id,id) id FROM jobs WHERE id=?');
  const jobOf = (p: any): string | null => p.jobIds?.[0] ? (kept.get(p.jobIds[0]) as {id: string} | undefined)?.id ?? null : null;
  const items = rows.map(t => { const p = JSON.parse(t.payload_json); return {t, p, jobId: t.state === 'succeeded' ? jobOf(p) : null}; });
  const ids = [...new Set(items.flatMap(x => x.jobId ? [x.jobId] : []))], jobs = new Map(store.jobs(ids).map(j => [j.id, j]));
  const where = whereJobsAre(store, ids), skipped = ids.length ? fitSkipped(store) : new Set<string>(), seen = new Set<string>();
  return items.flatMap(({t, p, jobId}): OwnImport[] => {
    const j = jobId ? jobs.get(jobId) : null, base = {taskId: t.id, at: t.created_at};
    if (j) {
      if (seen.has(j.id)) return []; seen.add(j.id); // imported twice: one line
      const w = where.get(j.id)!, passed = w.stage === 'To decide' && skipped.has(j.id);
      return [{...base, state: 'done', jobId: j.id, title: j.title, company: j.company, stage: passed ? 'Fit check says skip' : w.stage, href: w.href,
        note: passed ? 'Open it to see why, or apply anyway.' : inYourPlaces(j) || /^(Submitted|Applied|Interview|Offer|Rejected|Withdrawn|Archived|Skipped)/.test(w.stage) ? null : `Location unclear: ${j.location || 'none given'}`}];
    }
    const failed = t.state === 'failed', name = p.posting?.title || [p.company, p.title].filter(Boolean).join(' · ') || p.posting?.url || p.url || 'A job';
    return [{...base, state: failed ? 'failed' : t.state === 'succeeded' ? 'done' : 'waiting', jobId: null, title: name, company: '',
      stage: failed ? 'Import failed' : t.state === 'succeeded' ? 'No job found' : 'Importing', note: failed ? t.error : null, href: `#activity/${encodeURIComponent(t.id)}`}];
  });
}

export function ownImportRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/imports/yours', async () => ({imports: ownImports(store)}));
  // One import, for the extension's "Imported" line.
  app.get('/api/v1/imports/yours/:taskId', async (req, reply) => {
    const one = ownImports(store, {taskId: (req.params as {taskId: string}).taskId})[0];
    return one || reply.code(404).send({error: 'Import not found.'});
  });
}
