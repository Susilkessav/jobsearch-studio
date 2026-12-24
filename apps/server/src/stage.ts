// Where an application stands, read from its own events (nothing stored, so it can't drift from them). Three separate
// things, all of which can be true at once: the stage, whether the posting is still listed, and the evidence behind
// the stage. Your own status (Interviewing, Offer, Rejected, Withdrawn, Archived) wins over anything inferred; a
// finished Fill is never "submitted": only a recorded submission is.
import {titleKey, type Store} from './store.ts';
import {comparePosting, postingBucket, postingPage, samePosting} from './posting-match.ts';

// The newest employer link saved for a job that can be a posting at all: never a sign-in page, a list of jobs or a
// front page (Amazon's and ADP's sign-in pages were saved), nor another posting than the job's own.
export function savedLink(store: Store, jobId: string): string | null {
  const links = store.db.prepare("SELECT json_extract(details_json,'$.url') u FROM job_events WHERE job_id=? AND kind='employer_link' ORDER BY rowid DESC").all(jobId) as {u: string | null}[];
  if (!links.length) return null;
  const own = store.job(jobId)?.url;
  return links.find(l => l.u && postingPage(l.u) && !(own && comparePosting(own, l.u) === 'different'))?.u || null;
}
// The link Studio shows and your own Fill uses: the employer's posting saved for an ad, else the job's own link. Not
// proof of which job it is: an automatic run opens only its autoTarget (target.ts).
export function applyUrl(store: Store, jobId: string): string | null {
  return savedLink(store, jobId) || store.job(jobId)?.url || null;
}

// Only a LinkedIn ad or job-board link, no employer form Studio can fill (auto.ts siteOf's block): Pipeline's Apply
// yourself list. Kept as "left for you" with that reason, the convention the resolver already reads.
export const applyYourself = (a?: {state?: string | null; reason?: string | null} | null) => a?.state === 'left_for_you' && /^Apply yourself/.test(a.reason || '');

export type Stage = 'discovered' | 'saved' | 'preparing' | 'ready' | 'submitted' | 'interviewing' | 'offer' | 'rejected' | 'withdrawn' | 'archived';
export const STAGE_LABEL: Record<Stage, string> = {discovered: 'Discovered', saved: 'Saved', preparing: 'Preparing', ready: 'Ready for review', submitted: 'Submitted',
  interviewing: 'Interviewing', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn', archived: 'Archived'};
const PREPARING = new Set(['prepare_queued', 'triage', 'resume_drafted', 'resume_edited', 'resume_imported', 'cover_drafted', 'cover_edited', 'answers_saved', 'answer_drafts', 'autofill', 'form_schema']);

export function stageOf(store: Store, jobId: string): {stage: Stage; label: string; since: number | null; evidence: string; posting: 'listed' | 'removed'} {
  const events = store.db.prepare('SELECT kind, details_json, created_at FROM job_events WHERE job_id=? ORDER BY created_at, rowid').all(jobId) as {kind: string; details_json: string; created_at: number}[];
  const saved = store.db.prepare('SELECT state, updated_at FROM job_user_state WHERE job_id=?').get(jobId) as Saved | undefined;
  return stageFrom(events, saved);
}
type Saved = {state: string; updated_at: number};
type StageEvent = {kind: string; details_json: string; created_at: number};
function stageFrom(events: StageEvent[], saved?: Saved) {
  let status: {stage: Stage; at: number} | null = null, submitted: number | null = null, linked: number | null = null, preparing: number | null = null, posting: 'listed' | 'removed' = 'listed';
  for (const e of events) {
    if (e.kind === 'status') status = {stage: JSON.parse(e.details_json).status, at: e.created_at};
    else if (e.kind === 'status_cleared') status = null;
    else if (e.kind === 'submitted') submitted = e.created_at;
    else if (e.kind === 'submission_undone') submitted = null;
    // Applying again: a new attempt starts (the earlier one is history); work done before it doesn't count.
    else if (e.kind === 'reapply') { submitted = null; preparing = e.created_at; status = null; } // the approved resume can be used again
    else if (e.kind === 'resume_linked') linked = e.created_at;
    else if (e.kind === 'resume_unlinked') linked = null;
    else if (PREPARING.has(e.kind)) preparing ??= e.created_at;
    if (e.kind === 'not_listed') posting = 'removed'; else if (['discovered', 'changed', 'listed_again'].includes(e.kind)) posting = 'listed';
  }
  const pick = (stage: Stage, since: number | null, evidence: string) => ({stage, label: STAGE_LABEL[stage], since, evidence, posting});
  if (status) return pick(status.stage, status.at, 'you set it');
  if (submitted) return pick('submitted', submitted, 'recorded submission');
  if (linked) return pick('ready', linked, 'resume approved and linked');
  if (preparing) return pick('preparing', preparing, 'work started on documents or the form');
  if (saved?.state === 'saved') return pick('saved', saved.updated_at, 'you saved it');
  return pick('discovered', null, 'found by discovery');
}

// Summaries use the same stage rules, with two reads for the whole list instead of two per job.
export function stagesOf(store: Store, jobIds?: string[]) {
  const events = new Map<string, StageEvent[]>();
  const where = jobIds ? 'WHERE job_id IN (SELECT value FROM json_each(?))' : '';
  const params = jobIds ? [JSON.stringify(jobIds)] : [];
  for (const e of store.db.prepare(`SELECT job_id, kind, CASE WHEN kind='status' THEN details_json ELSE '{}' END details_json,
    created_at FROM job_events ${where}
    ORDER BY created_at, rowid`).all(...params) as (StageEvent & {job_id: string})[]) {
    const list = events.get(e.job_id) || []; list.push(e); events.set(e.job_id, list);
  }
  const saved = new Map((store.db.prepare(`SELECT job_id,state,updated_at FROM job_user_state ${where}`).all(...params) as (Saved & {job_id: string})[]).map(r => [r.job_id, r]));
  return new Map([...new Set([...events.keys(), ...saved.keys()])].map(id => [id, stageFrom(events.get(id) || [], saved.get(id))]));
}

// Jobs → Inbox sections, from stageOf (one copy of the stage rules). Only jobs past applying are in the map; anything
// else relevant is "To apply". Applied = submitted, waiting; In review = interviewing, or a reply after submitting;
// Closed = offer, rejected, withdrawn or archived. The old Resume 2 ledger's "applied" (unverified) counts as Applied,
// as Today already treats it, so those jobs stop asking to be applied to.
export type InboxSection = 'applied' | 'in_review' | 'closed';
export function inboxSections(store: Store): Map<string, {section: InboxSection; label: string}> {
  const rows = store.db.prepare("SELECT job_id, kind, max(created_at) at FROM job_events WHERE kind IN ('submitted','status','legacy_ledger','reply_received') GROUP BY job_id, kind").all() as {job_id: string; kind: string; at: number}[];
  const seen = new Map<string, Record<string, number>>();
  for (const r of rows) seen.set(r.job_id, {...seen.get(r.job_id), [r.kind]: r.at});
  const out = new Map<string, {section: InboxSection; label: string}>();
  const stages = stagesOf(store, [...seen.keys()]);
  for (const [jobId, at] of seen) {
    if (!at.submitted && !at.status && !at.legacy_ledger) continue; // a reply alone (an outreach answer) isn't an application
    const s = stages.get(jobId)!;
    if (['offer', 'rejected', 'withdrawn', 'archived'].includes(s.stage)) out.set(jobId, {section: 'closed', label: s.label});
    else if (s.stage === 'interviewing') out.set(jobId, {section: 'in_review', label: s.label});
    else if (s.stage === 'submitted') out.set(jobId, at.reply_received >= s.since! ? {section: 'in_review', label: 'Reply received'} : {section: 'applied', label: s.label});
    else if (at.legacy_ledger && !at.submitted) out.set(jobId, {section: 'applied', label: 'Applied (old ledger)'});
  }
  return out;
}

// The same role at the same employer that you already applied to under another posting: LinkedIn
// gives each city its own listing, so Tenex's role you'd applied to came back as a new, unread job. This only warns;
// it never merges, because one employer's Remote Canada posting of the same title is a real, separate requisition.
const SUFFIX = new Set(['inc', 'llc', 'ltd', 'corp', 'corporation', 'co', 'company', 'ai', 'io', 'hq', 'labs', 'technologies', 'group']);
// "TENEX.AI", "Tenex" and "Tenex, Inc." are one employer; a parenthetical ("(Bertram Labs)") is dropped.
export const employerKey = (c: string) => c.toLowerCase().replace(/\(.*?\)/g, ' ').split(/[^a-z0-9]+/).filter(w => w && !SUFFIX.has(w)).join('');
export type AppliedTwin = {id: string; title: string; location: string; label: string; since: number | null};
// What you applied to, looked up once per sections map (the queue check asks for every queued job).
// Every link that may be a job's posting: what Studio shows, its own, and what the resolver found for an ad. A found
// posting may be the same opening, so it counts here, where it can only hold an application back.
const anyLink = (store: Store, jobId: string) => [applyUrl(store, jobId), store.job(jobId)?.url,
  ...(store.db.prepare("SELECT json_extract(details_json,'$.url') u FROM job_events WHERE job_id=? AND kind='employer_candidate'").all(jobId) as {u: string}[]).map(r => r.u)].filter(Boolean) as string[];
const indexes = new WeakMap<object, {byRole: Map<string, AppliedTwin>; urls: [string, string[]][]; buckets: Map<string, [number, string, string][]>}>();
function appliedIndex(store: Store, sections: Map<string, {section: InboxSection; label: string}>) {
  let ix = indexes.get(sections); if (ix) return ix;
  ix = {byRole: new Map(), urls: [], buckets: new Map()};
  for (const id of sections.keys()) {
    const j = store.job(id); if (!j) continue;
    ix.byRole.set(`${employerKey(j.company)}|${titleKey(j.title)}`, {id, title: j.title, location: j.location, label: sections.get(id)!.label, since: stageOf(store, id).since});
    const links = anyLink(store, id); ix.urls.push([id, links]);
    for (const u of links) { const b = postingBucket(u); if (b) ix.buckets.set(b, [...ix.buckets.get(b) || [], [ix.urls.length - 1, id, u]]); }
  }
  indexes.set(sections, ix); return ix;
}
export function appliedTwins(store: Store, jobIds: string[], sections = inboxSections(store)): Map<string, AppliedTwin> {
  const {byRole} = appliedIndex(store, sections), out = new Map<string, AppliedTwin>();
  for (const id of jobIds) {
    if (sections.has(id)) continue; // a job you applied to is its own record, not a twin's
    const j = store.job(id), twin = j && employerKey(j.company) ? byRole.get(`${employerKey(j.company)}|${titleKey(j.title)}`) : undefined;
    if (twin && twin.id !== id) out.set(id, twin);
  }
  return out;
}

// Another posting of a role you already sent (Machina Cognita's Android role was sent while two of its postings
// still asked for answers in Needs you). It may be a separate opening, so it isn't dismissed: it waits in its own stage
// until you mark it a different opening (Review possible duplicates) or apply again.
export function sentRoleTwins(store: Store, jobIds: string[], sections = inboxSections(store)) {
  const twins = appliedTwins(store, jobIds, sections), db = store.db;
  const again = db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='reapply' LIMIT 1");
  const different = db.prepare("SELECT 1 FROM duplicate_decisions WHERE left_id=? AND right_id=? AND decision='different'");
  for (const [id, t] of twins) if (again.get(id) || different.get(...[id, t.id].sort())) twins.delete(id);
  return twins;
}
// Already applied (one posting was applied to 3 times): this job submitted, another job
// whose employer form is the same posting (two LinkedIn ads of one role, one Ashby form), or the same role at
// the same employer under another listing. The first two are the same application: Fill and Auto-apply stop. The
// third may be a separate opening, so it waits for your word. Applying again ('reapply') clears the job's own.
export type Applied = AppliedTwin & {how: 'this job' | 'same posting' | 'same role'};
export function alreadyApplied(store: Store, jobId: string, sections = inboxSections(store)): Applied | null {
  const twin = (id: string, how: Applied['how']): Applied => { const j = store.job(id)!; return {id, title: j.title, location: j.location, label: sections.get(id)!.label, since: stageOf(store, id).since, how}; };
  if (sections.has(jobId) && sections.get(jobId)!.label !== 'Applied (old ledger)') return twin(jobId, 'this job');
  const mine = anyLink(store, jobId);
  // The earliest applied job that matches, as when every applied job was compared in order.
  const {buckets} = appliedIndex(store, sections);
  let first: [number, string] | null = null;
  for (const a of mine) for (const [at, id, b] of buckets.get(postingBucket(a) || '') || [])
    if (id !== jobId && (!first || at < first[0]) && samePosting(a, b)) first = [at, id];
  if (first) return twin(first[1], 'same posting');
  const t = appliedTwins(store, [jobId], sections).get(jobId);
  return t ? {...t, how: 'same role'} : null;
}
// What to say about it, one wording everywhere.
export const appliedSay = (a: Applied) => a.how === 'this job' ? `already ${a.label.toLowerCase()}${a.since ? ` (${new Date(a.since).toLocaleDateString()})` : ''}`
  : `you already applied to ${a.how === 'same posting' ? 'this same posting' : 'the same role'} as "${a.title}"${a.location ? ` (${a.location})` : ''}, ${a.label.toLowerCase()}`;
