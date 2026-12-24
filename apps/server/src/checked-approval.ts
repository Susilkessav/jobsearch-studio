import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';

export function approvalReceipt(store: Store, jobId: string, field: 'reviewToken' | 'decision', value: string) {
  const row = store.db.prepare(`SELECT details_json FROM job_events WHERE job_id=? AND kind='resume_linked'
    AND json_extract(details_json, ?)=? ORDER BY rowid DESC LIMIT 1`)
    .get(jobId, '$.' + field, value) as {details_json: string} | undefined;
  return row ? JSON.parse(row.details_json) : null;
}

// Manual review supplies a proof from its displayed PDF. Explicit bulk and rule approval prepare the proof here.
export async function approveChecked(app: FastifyInstance, jobId: string, texSha256: string,
  options: {decision?: string; reviewVersion?: string; verify?: () => void} = {}) {
  const base = `/api/v1/jobs/${encodeURIComponent(jobId)}/resume`;
  const checked = await app.inject({method: 'POST', url: base + '/check', payload: {texSha256}});
  if (checked.statusCode !== 200) return checked;
  options.verify?.();
  const {token} = checked.json();
  return app.inject({method: 'POST', url: base + '/link', payload: {
    texSha256, reviewToken: token, decision: options.decision, reviewVersion: options.reviewVersion,
  }});
}
