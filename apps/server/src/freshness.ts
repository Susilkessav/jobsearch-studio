// How fresh a posting is (backlog item 9): its age from the board's own published date (else when Studio first saw
// it), and whether it is a repost (the same title at the same company first seen 14+ days earlier under another
// listing: often an evergreen or hard-to-fill opening). Over 30 days is "old": a common rule of thumb, not a measured
// one, so Insights compares your own replies by posting age to check it.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {companyKey} from './briefs.ts';
import {norm} from './answers.ts';

const DAY = 86400000;
export const ageBucket = (days: number | null) => days === null ? 'unknown' : days <= 7 ? 'a week or less' : days <= 30 ? '8–30 days' : 'over 30 days';
const sameRole = (t: string) => norm(t).replace(/\b(i|ii|iii|iv|1|2|3|new grad|entry level|junior|remote|hybrid|onsite)\b/g, ' ').replace(/\s+/g, ' ').trim();

export function postingAge(store: Store, job: any, now = Date.now(), jobs = store.jobs()) {
  const from = job.publishedAt || job.firstSeenAt || null, days = from ? Math.max(0, Math.floor((now - from) / DAY)) : null;
  const key = companyKey(job.company || ''), role = sameRole(job.title || '');
  const earlier = jobs.filter(j => j.id !== job.id && companyKey(j.company || '') === key && sameRole(j.title || '') === role && (j.firstSeenAt || now) <= (job.firstSeenAt || now) - 14 * DAY)
    .sort((a, b) => (a.firstSeenAt || 0) - (b.firstSeenAt || 0))[0];
  return {postedAt: from, days, bucket: ageBucket(days), old: days !== null && days > 30, fromBoard: !!job.publishedAt,
    repostOf: earlier ? {jobId: earlier.id, firstSeenAt: earlier.firstSeenAt} : null};
}

export function freshnessRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/jobs/:id/freshness', async req => {
    const j = store.job((req.params as any).id); if (!j) throw Object.assign(new Error('Job not found.'), {statusCode: 404});
    return postingAge(store, j);
  });
}
