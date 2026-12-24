// The one posting an automatic run may open, and the proof that a page is that posting's form (UNIVERSAL-APPLYING.md
// §4.5). Two openings can share an employer, title and place, so those three only find possible postings.
// Proof is the job's own saved posting: the same posting id with the same board, tenant or site. Anything else
// waits for the owner. applyUrl (stage.ts) is still what Studio shows and what the owner's own Fill may use.
import type {Store} from './store.ts';
import {postingKey} from './importers.ts';
import {isAd} from './resolve.ts';
import {atsFormPage, claimKey, comparePosting, postingId, postingPage, samePosting} from './posting-match.ts';

export {approvalsSince, postingChanged} from './posting-change.ts';

type Job = {url?: string | null; provider?: {board: string; id: string; ats?: string}};
export type Refusal = {code: 'identity_unknown' | 'identity_conflict'; why: string};
export type Target = {url: string; key: string; how: 'own'} | ({url: null} & Refusal);

// A job's own posting: its link and, when its link is the employer's page for a Greenhouse posting (…?gh_jid=123), the
// board and id its import read, so the Greenhouse form inside that page is the same posting by id.
function ownLinks(j: Job) {
  const p = j.provider, board = p && (p.ats ?? 'greenhouse') === 'greenhouse' ? `https://job-boards.greenhouse.io/${encodeURIComponent(p.board)}/jobs/${encodeURIComponent(p.id)}` : null;
  return [board, j.url].filter(Boolean) as string[];
}
// A page against a job's own posting. One difference is enough to refuse.
export function compareOwn(j: Job | undefined, url: string) {
  const all = (j ? ownLinks(j) : []).map(own => comparePosting(own, url));
  return all.includes('different') ? 'different' : all.includes('same') ? 'same' : 'unknown';
}
// The jobs whose own posting this page is. The address is narrowed in SQL first: comparing every job's link is slow.
export function jobsOfPosting(store: Store, url: string): string[] {
  let u: URL; try { u = new URL(url); } catch { return []; }
  const id = (postingId(url)?.id ?? [...u.pathname.split('/'), u.hostname].reduce((a, b) => b === u.hostname && a ? a : b.length > a.length ? b : a)).toLowerCase();
  return (store.db.prepare(`SELECT j.id, v.normalized_json n FROM jobs j
    JOIN job_versions v ON v.id=(SELECT id FROM job_versions WHERE job_id=j.id ORDER BY version_number DESC LIMIT 1)
    WHERE j.merged_into_id IS NULL AND (instr(lower(json_extract(v.normalized_json,'$.url')),?)>0
      OR lower(json_extract(v.normalized_json,'$.provider.id'))=?)`).all(id, id) as {id: string; n: string}[])
    .filter(r => compareOwn(JSON.parse(r.n), url) === 'same').map(r => r.id);
}

// The same for many pages at once (the review list): every job's own posting, by claim key.
export function ownPostings(store: Store) {
  const jobs = store.jobs() as (Job & {id: string; title: string; company: string})[], by = new Map<string, typeof jobs>();
  for (const j of jobs) for (const key of new Set(ownLinks(j).map(claimKey))) if (key) by.set(key, [...(by.get(key) || []), j]);
  return (url: string) => (by.get(claimKey(url) || '') || []).filter(j => compareOwn(j, url) === 'same');
}

export function autoTarget(store: Store, jobId: string): Target {
  const no = (why: string, code: Refusal['code'] = 'identity_unknown') => ({url: null, code, why});
  const j = (jobId ? store.job(jobId) : undefined) as (Job & {title: string}) | undefined; // store.job('') is the first job there is
  if (!j) return no('this job is no longer in Studio');
  if (!j.url) return no('this job has no link to its own posting');
  // Any employer link saved for an ad was found by name, title and place (or by a name in the address): not proof.
  if (isAd(j.url)) return no("this job is a job board's ad, and nothing proves which of the employer's postings it is. Apply with the employer's own posting instead");
  if (!postingPage(j.url)) return no("the saved link is a sign-in page, a list of jobs or a front page, not this job's own posting");
  const own = ownLinks(j);
  if (compareOwn(j, j.url) === 'different') return no('the saved link and the posting it was read from are different postings', 'identity_conflict');
  // One address saved for two roles (a page that takes every application) doesn't say which of them it is.
  if (!postingId(own[0])) {
    const key = postingKey(j.url), others = store.db.prepare(`SELECT DISTINCT i.job_id id FROM job_identifiers i JOIN jobs o ON o.id=i.job_id
      WHERE i.namespace='posting' AND i.value>=? AND i.value<? AND i.job_id<>? AND o.merged_into_id IS NULL`).all(`${key}|`, `${key}}`, jobId) as {id: string}[];
    const other = others.map(o => store.job(o.id)).find(o => o?.url && claimKey(o.url) === claimKey(j.url!));
    if (other) return no(`"${other.title}" has this same address, so it doesn't say which of the two jobs it is`, 'identity_conflict');
  }
  return {url: j.url, key: claimKey(own[0])!, how: 'own'};
}

// ---- Proof for an automatic run (second safety review) ----
// How Studio got to a form is never proof: a related job's button can open its form at this job's own address. Only the
// document that holds the form is, when it is one posting's own form page on a system Studio knows (atsFormPage), and
// nothing Studio pressed could have changed what it shows: a fresh load, with no press since. An employer's own page
// never is, whatever its address says. Anything not sent is not proof.
const SIMPLE = (url: string) => { try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && !u.port && !isAd(url); } catch { return false; } };
export type Page = {jobId: string; url: string; formUrl?: string; frameUrl?: string; fresh?: boolean}; // url: the tab's page
export function proofFor(store: Store, {jobId, url, formUrl, frameUrl, fresh}: Page): 'id' | null {
  const j = store.job(jobId) as Job | undefined;
  if (fresh !== true || !formUrl || formUrl !== (frameUrl ?? url) || !autoTarget(store, jobId).url || !SIMPLE(url) || !SIMPLE(formUrl) || !atsFormPage(formUrl)) return null;
  const form = compareOwn(j, formUrl), page = compareOwn(j, url);
  if (form === 'different' || page === 'different' || comparePosting(url, formUrl) === 'different') return null;
  // A job saved as its employer's page (…?gh_jid=123, ?ashby_jid=…) doesn't say whose board it is on. Its own page
  // framing that very posting does.
  return form === 'same' || (!!frameUrl && page === 'same' && !!postingId(url) && samePosting(url, formUrl)) ? 'id' : null;
}
// Is this the job's own posting page? Enough to look for its form from, never to fill one.
export const ownPage = (store: Store, jobId: string, url: string) => !!autoTarget(store, jobId).url && SIMPLE(url) && compareOwn(store.job(jobId) as Job, url) === 'same';
// Why proofFor said no, for the owner.
export function unproven(store: Store, {jobId, url}: {jobId: string; url: string}): Refusal {
  const t = autoTarget(store, jobId), owners = jobsOfPosting(store, url), other = !owners.length || owners.includes(jobId) ? null : store.job(owners[0]);
  if (other) return {code: 'identity_conflict', why: `This posting is "${other.title}" at ${other.company}, its own job in Studio. Use that job.`};
  if (t.url === null) return {code: t.code, why: `Not proven: ${t.why}.`};
  return compareOwn(store.job(jobId) as Job, url) === 'different' ? {code: 'identity_conflict', why: "This page is a different posting from this job's own."}
    : {code: 'identity_unknown', why: "Nothing proves this form is this job's own: only its own form page on a system Studio knows, freshly loaded, does. Fill and submit it yourself."};
}
