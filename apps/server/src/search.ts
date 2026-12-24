import {jobPersonHref, personHref, postHref} from '../../../packages/contracts/src/studio-links.ts';
import {tableRevision} from './db-revision.ts';
// Full-text search over what Studio holds: jobs (title, company, location, the posting), messages you sent or got,
// captured hiring posts, the people you added, company briefs and your interview notes. The index is a copy, rebuilt
// whenever searchable data changes. A full rebuild of a few thousand rows takes well under a second.
// ponytail: whole rebuild on change; per-row triggers if the tables grow past ~50k rows.
import type {FastifyInstance} from 'fastify';
import {placeShown, relevantJob, type Store} from './store.ts';
import {careerOf} from './classify.ts';
import {needsVisa} from './person.ts';
import type {Job} from '../../../packages/contracts/src/index.ts';
import {norm} from './answers.ts';
import {inboxSections} from './stage.ts';
import {startedJobs} from './pipeline.ts';
import {applicationStates} from './application-state.ts';

type Hit = {kind: 'job' | 'message' | 'post' | 'person' | 'brief' | 'note' | 'company' | 'startup' | 'answer' | 'resume'; ref: string; title: string; snippet: string; meta: string; href?: string; stage?: string};
const stamps = new WeakMap<object, string>();

const searchRevision = tableRevision('studio_search_revision',
  ['job_versions', 'jobs', 'job_user_state', 'messages', 'hiring_posts', 'contacts', 'company_briefs', 'interview_notes', 'targets', 'profile_answers', 'artifacts']);
// Not `sources`: every board check updates it, and a rebuild takes ~2 s; a new board brings jobs, which rebuild it anyway.

export function reindex(store: Store) {
  const stamp = searchRevision(store.db); if (stamps.get(store.db) === stamp) return false;
  const db = store.db, ins = db.prepare('INSERT INTO search_index (kind, ref, title, body, meta, weight) VALUES (?,?,?,?,?,?)');
  db.transaction(() => {
    db.exec('DELETE FROM search_index');
    // Weight multiplies the match score: jobs first, then your messages, people, posts; a job you dismissed still
    // turns up (you may look for it), below the ones you haven't.
    const newestAt = new Map<string, string>(); // company → its newest job (the list is newest first), where a brief opens
    for (const r of db.prepare(`SELECT j.id, v.title, v.normalized_json n, u.state FROM jobs j JOIN job_versions v ON v.id = (SELECT id FROM job_versions
      WHERE job_id = j.id ORDER BY version_number DESC LIMIT 1) LEFT JOIN job_user_state u ON u.job_id = j.id WHERE j.merged_into_id IS NULL ORDER BY j.first_seen_at DESC`).all() as any[]) {
      const n = JSON.parse(r.n || '{}'); const co = norm(n.company || ''); if (co && !newestAt.has(co)) newestAt.set(co, r.id);
      ins.run('job', r.id, `${r.title || n.title || ''} ${n.company || ''}`, `${n.location || ''}\n${n.description || ''}`,
        [n.company, n.location, r.state === 'dismissed' ? 'dismissed' : ''].filter(Boolean).join(' · '), r.state === 'dismissed' ? 1 : 2);
    }
    for (const m of db.prepare(`SELECT m.id, m.job_id, m.contact_id, m.channel, m.direction, m.subject, m.body, c.name, ifnull(c.company_name, '') company
      FROM messages m LEFT JOIN contacts c ON c.id = m.contact_id WHERE m.body IS NOT NULL OR m.subject IS NOT NULL`).all() as any[])
      ins.run('message', JSON.stringify([m.job_id || `people:${m.company}`, m.contact_id ? personHref(m.contact_id, m.id)
        : m.job_id ? jobPersonHref(m.job_id, m.id) : '#people']), `${m.subject || ''} ${m.name || ''}`.trim() || 'Message', m.body || '',
        `${m.direction === 'in' ? 'from' : 'to'} ${m.name || 'someone'}${m.company ? ` at ${m.company}` : ''} · ${m.channel}`, 1.6);
    // Posts Studio set aside (not hiring, copied agency text) are left out, as in Jobs → Hiring posts.
    for (const p of db.prepare("SELECT id, site, author, headline, text FROM hiring_posts WHERE status NOT IN ('not_hiring', 'copy')").all() as any[])
      ins.run('post', p.id, `${p.author || ''} ${p.headline || ''}`.trim() || 'Hiring post', p.text, `${p.site === 'x' ? 'X' : p.site === 'bluesky' ? 'Bluesky' : 'LinkedIn'} post`, 1);
    for (const c of db.prepare("SELECT id, name, role, ifnull(company_name, company_key) company, notes FROM contacts").all() as any[])
      ins.run('person', JSON.stringify([c.company || '', personHref(c.id)]), `${c.name} ${c.role || ''} ${c.company || ''}`, c.notes || '', [c.role, c.company].filter(Boolean).join(' · '), 1.3);
    // A company brief opens on the Fit step of your newest job there (where Company research is shown).
    for (const b of db.prepare('SELECT company, brief_json, notes FROM company_briefs WHERE brief_json IS NOT NULL').all() as any[]) {
      const at = newestAt.get(norm(b.company || '')); if (!at) continue;
      const d = JSON.parse(b.brief_json || '{}'), facts = Object.values(d.facts || {}).map((f: any) => f?.value).filter(Boolean);
      const body = [...facts, (d.stack || []).map((x: any) => x?.term ?? x?.value ?? x).join(', '), ...(d.interviewQuestions || []).map((x: any) => x?.question ?? x?.value ?? x),
        ...(d.askThem || []).map((x: any) => x?.value ?? x), b.notes || ''].filter(x => typeof x === 'string' && x).join('\n');
      ins.run('brief', at, `${b.company} company brief`, body, 'company research', 1.4);
    }
    for (const n of db.prepare(`SELECT i.job_id, i.round, i.note, v.title, json_extract(v.normalized_json, '$.company') company FROM interview_notes i
      JOIN job_versions v ON v.id = (SELECT id FROM job_versions WHERE job_id = i.job_id ORDER BY version_number DESC LIMIT 1)`).all() as any[])
      ins.run('note', n.job_id, `Interview notes, ${n.title || ''} ${n.company || ''}`.trim(), n.note || '', `interview${n.round ? `, round ${n.round}` : ''}`, 1.6);
    // One search (phase 4): companies you follow or are deciding on, your saved answers, and approved resumes.
    // The ref is the link itself, after a '#'.
    // Startups have their own section (docs/STARTUPS.md) and are found here too, by name, note or the hiring
    // signal's words ("Rust", "founding engineer"); each opens on its own row there.
    for (const t of db.prepare("SELECT company_key, company, status, note, signal_text FROM targets WHERE status != 'skip'").all() as any[])
      ins.run('startup', `#startups/${encodeURIComponent(t.company_key)}`, t.company, [t.note, t.signal_text].filter(Boolean).join('\n'),
        String(t.status).replace('_', ' '), 3);
    for (const b of store.sources() as any[]) if (b.connector !== 'manual' && b.company)
      ins.run('company', `#sources/${b.id}`, `${b.company} job board`, '', `followed board · ${b.access_state === 'enabled' ? 'checked' : b.access_state}`, 2.5);
    for (const a of db.prepare('SELECT question_text, answer_text FROM profile_answers WHERE confirmed=1').all() as any[])
      ins.run('answer', '#answers', a.question_text, a.answer_text, 'saved answer', 1.5);
    for (const r of db.prepare(`SELECT DISTINCT a.job_id, v.title, json_extract(v.normalized_json,'$.company') company FROM artifacts a JOIN job_versions v ON v.id=(SELECT id FROM job_versions
      WHERE job_id=a.job_id ORDER BY version_number DESC LIMIT 1) WHERE a.approved_at IS NOT NULL`).all() as any[])
      ins.run('resume', `#application/${r.job_id}/resume`, `Approved resume: ${r.title || ''} ${r.company || ''}`.trim(), '', 'resume', 1.1);
  })();
  stamps.set(store.db, stamp); return true;
}

// Every word you typed is required; the last one, which you may still be typing, also matches as a word start
// ("pyth" finds Python), the others as whole words ("h-1b" doesn't find "#HorizonsOfTech"). Quotes make each word a
// plain term, so FTS5's own syntax (AND, NEAR, column filters, *) in what you type is never interpreted.
export const ftsQuery = (q: string) => { const w = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).slice(0, 8);
  return w.map((x, i) => i === w.length - 1 && x.length > 1 ? `"${x}"*` : `"${x}"`).join(' '); };

export function search(store: Store, q: string, limit = 20): Hit[] {
  const query = ftsQuery(q); if (!query) return [];
  reindex(store);
  // Title matches weigh five times the text; the snippet is from the body, where the words are found in context.
  return withStage(store, (store.db.prepare(`SELECT kind, ref, title, meta, snippet(search_index, 3, '[', ']', '…', 14) snippet FROM search_index
    WHERE search_index MATCH ? ORDER BY bm25(search_index, 0, 0, 5, 1, 0, 0) * weight LIMIT ?`).all(query, 300) as Hit[]).filter(bestOfEach(limit)).map(h => {
      const [ref, href] = (h.kind === 'message' || h.kind === 'person') && h.ref.startsWith('[')
        ? JSON.parse(h.ref) as [string, string] : h.ref.startsWith('#') ? [h.ref, h.ref] : [h.ref, h.kind === 'post' ? postHref(h.ref) : undefined];
      return {...h, ref, href, title: h.title.replace(/\s+/g, ' ').trim()};
    }));
}
// The best match of each kind is always shown (a company or a saved answer isn't crowded out by twenty jobs), then the
// rest by score, in score order.
const bestOfEach = (limit: number) => { let picked: Set<number> | undefined;
  return (h: Hit, i: number, all: Hit[]) => {
    if (!picked) { const kinds = new Set<string>(); picked = new Set(all.flatMap((x, j) => kinds.has(x.kind) ? [] : (kinds.add(x.kind), [j])).slice(0, limit));
      for (let j = 0; j < all.length && picked.size < limit; j++) picked.add(j); }
    return picked.has(i); }; };
// Why a job isn't among those to decide, in a few words: relevantJob's rules, the first that fails.
const notOffered = (j: Job) => !placeShown(j) ? 'outside your countries' : j.sponsorship === 'explicit_no' && needsVisa() ? 'says no sponsorship'
  : ['not_listed', 'closed_confirmed'].includes(j.availability) ? 'posting closed' : careerOf(j).status === 'out' ? 'not your level'
  : j.family === 'other' ? 'not one of your role families' : 'outside your filters';
// A job found says where it stands, in Pipeline's words, and opens at the step it waits on: not started (to decide),
// a Pipeline stage, or applied from the old ledger (you had to open each section to see where a job was).
function withStage(store: Store, hits: Hit[]): Hit[] {
  const where = whereJobsAre(store, hits.filter(h => h.kind === 'job').map(h => h.ref));
  return hits.map(h => { const w = h.kind === 'job' ? where.get(h.ref) : undefined;
    return h.kind !== 'job' ? h : {...h, stage: w?.stage || '', href: w?.href || `#application/${encodeURIComponent(h.ref)}`, meta: [w?.stage, h.meta].filter(Boolean).join(' · ')}; });
}
export function whereJobsAre(store: Store, ids: string[]): Map<string, {stage: string; href: string}> {
  if (!ids.length) return new Map();
  const started = startedJobs(store), sections = inboxSections(store), all = store.jobs(ids), states = applicationStates(store, all.filter(j => started.has(j.id) || sections.has(j.id)));
  return new Map(all.map(j => { const w = states.get(j.id), applied = sections.get(j.id);
    return [j.id, {stage: w ? w.label : applied ? applied.label : j.userState === 'dismissed' ? 'Skipped' : relevantJob(j) ? 'To decide' : `Not offered: ${notOffered(j)}`,
      href: `#application/${encodeURIComponent(j.id)}${w ? `/${w.next.section}` : ''}`}]; }));
}

export function searchRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/search', {schema: {querystring: {type: 'object', required: ['q'], properties: {q: {type: 'string', maxLength: 200}, limit: {type: 'integer', minimum: 1, maximum: 50}}}}},
    async req => { const {q, limit} = req.query as any; return {hits: search(store, q, limit || 20)}; });
}
