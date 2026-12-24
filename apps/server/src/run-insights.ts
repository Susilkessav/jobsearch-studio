// The four measures of automatic applying, by site (docs/UNIVERSAL-APPLYING.md §2 and 2.5): reached the right form,
// correct on your first check, needed you, confirmed. Counted by job, never by event: copies of one posting are one job,
// every number has its jobs, and what isn't known is said, never counted as good.
import type {FastifyInstance} from 'fastify';
import {companyKey} from './briefs.ts';
import {pauseSite, runSite, siteKey, SUPPORT} from './auto.ts';
import {stagesOf, type Run} from './auto-dispatch.ts';
import {stopKind} from '../../../packages/contracts/src/run-codes.ts';
import type {Store} from './store.ts';

type Review = {job_id: string; attempt: string; checked: number; wrong_json: string; at: number};
type FillField = {label: string; required: boolean; status?: string; state?: string};

// What you check on a filled form: the newest Fill's fields, by name.
export function fieldCheck(store: Store, jobId: string) {
  const review = store.db.prepare('SELECT * FROM field_reviews WHERE job_id=?').get(jobId) as Review | undefined;
  const row = store.db.prepare(`SELECT details_json d, created_at at FROM job_events WHERE job_id=? AND kind='autofill'
    AND json_type(details_json,'$.summary.fields')='array' ORDER BY rowid DESC LIMIT 1`).get(jobId) as {d: string; at: number} | undefined;
  const fill = row && JSON.parse(row.d), fields: FillField[] = (fill?.summary.fields || []).map((f: any) => ({label: f.label, required: f.required, status: f.status, state: f.state}));
  return {url: (fill?.url as string) ?? null, attempt: (fill?.attempt as string) ?? null, at: row?.at ?? null, fields,
    review: review ? {at: review.at, checked: review.checked, wrong: JSON.parse(review.wrong_json) as string[]} : null};
}

// One job, or several that are copies of one posting, with its automatic runs in order.
type Group = {jobs: string[]; site: string; runs: Run[]};
function groups(store: Store): Group[] {
  const platforms = SUPPORT().platforms, runs = store.db.prepare('SELECT * FROM auto_runs ORDER BY started_at, rowid').all() as Run[];
  const byJob = new Map<string, Group>(), byKey = new Map<string, Group>(), all = new Set<Group>();
  for (const r of runs) {
    const a = byJob.get(r.job_id), b = r.posting_key ? byKey.get(r.posting_key) : undefined;
    const g: Group = a || b || {jobs: [], site: runSite(r.posting_key, platforms), runs: []};
    if (a && b && a !== b) { a.jobs.push(...b.jobs); a.runs.push(...b.runs); all.delete(b); for (const j of b.jobs) byJob.set(j, a); for (const [k, v] of byKey) if (v === b) byKey.set(k, a); }
    if (!g.jobs.includes(r.job_id)) g.jobs.push(r.job_id);
    g.runs.push(r); all.add(g); byJob.set(r.job_id, g); if (r.posting_key) byKey.set(r.posting_key, g);
  }
  for (const g of all) g.runs.sort((x, y) => x.started_at - y.started_at);
  return [...all].sort((x, y) => x.runs[0].started_at - y.runs[0].started_at);
}
// The form was found and proven to be this job's. Unknown for a run from before that was kept.
const reached = (r: Run): boolean | null => r.stages_json === null ? null : !!stagesOf(r).form && !['identity_conflict', 'identity_unknown'].includes(r.code || '');
const codesOf = (r: Run): string[] => [...new Set([...(r.code ? [r.code] : []), ...(JSON.parse(r.codes_json || '[]') as string[])])];
type Counts = Record<string, string[]>;
const put = (c: Counts, key: string, job: string) => { if (!(c[key] ||= []).includes(job)) c[key].push(job); };

export function runMeasures(store: Store, now = Date.now(), days = 30) {
  const db = store.db, reviews = new Map((db.prepare('SELECT * FROM field_reviews').all() as Review[]).map(r => [r.job_id, r]));
  const dispatch = db.prepare('SELECT state FROM auto_dispatches WHERE id=?').pluck();
  const submitted = db.prepare("SELECT json_extract(details_json,'$.evidence') FROM job_events WHERE job_id=? AND kind='submitted' ORDER BY rowid DESC LIMIT 1").pluck();
  const names: Record<string, {company: string; title: string}> = {};
  const name = (id: string) => { const j = store.job(id); names[id] = {company: j?.company || 'a job no longer in Studio', title: j?.title || ''}; return id; };
  const reviewOf = (g: Group) => g.jobs.map(j => reviews.get(j)).filter(r => !!r).sort((a, b) => a.at - b.at)[0];
  const checked = (g: Group) => { const r = reviewOf(g); return !r ? 'unchecked' : (JSON.parse(r.wrong_json) as string[]).length ? 'wrong' : 'correct'; };
  const everyGroup = groups(store), since = now - days * 86400000;
  const measure = (site: string, list: Group[]) => {
    const jobs: string[] = [], first: Counts = {yes: [], no: [], unknown: []}, final: Counts = {yes: [], no: [], unknown: []}, check: Counts = {correct: [], wrong: [], unchecked: []};
    const needed = {first: {} as Counts, every: {} as Counts, rule: {} as Counts, details: {} as Counts}, sent: Counts = {confirmed: [], reported: [], unknown: [], notSent: [], yours: []};
    for (const g of list) {
      const id = name(g.jobs[0]), a = g.runs[0], z = g.runs.at(-1)!, say = (v: boolean | null) => v === null ? 'unknown' : v ? 'yes' : 'no';
      jobs.push(id); put(first, say(reached(a)), id); put(final, g.runs.some(r => reached(r)) ? 'yes' : say(reached(z)), id);
      // Only a form that was filled can be checked.
      if (reviewOf(g) || g.runs.some(r => stagesOf(r).filled)) put(check, checked(g), id);
      // The first reason is the first run's own; every reason is over all of its runs. A step your rules leave to you is apart.
      const lead = codesOf(a).find(c => stopKind(c) === 'help'); if (lead) put(needed.first, lead, id);
      for (const r of g.runs) { for (const c of codesOf(r)) { const k = stopKind(c); if (k === 'help') put(needed.every, c, id); else if (k === 'rule') put(needed.rule, c, id); } if (r.detail) put(needed.details, r.detail, id); }
      // Submit was or may have been pressed: it stays counted until a page or an email confirms it.
      const pressed = g.runs.filter(r => r.submit === 'yes' || r.submit === 'maybe');
      if (pressed.length) { const states = pressed.map(r => r.dispatch_id ? dispatch.get(r.dispatch_id) as string : 'unknown');
        put(sent, states.includes('confirmed') ? 'confirmed' : states.some(s => s === 'pending' || s === 'unknown') ? 'unknown' : states.includes('reported') ? 'reported' : 'notSent', id); }
      else if (g.jobs.some(j => submitted.get(j) !== undefined)) put(sent, 'yours', id);
    }
    return {site, jobs, employers: new Set(jobs.map(j => companyKey(names[j].company))).size, reached: {first, final}, check, needed, sent};
  };
  const recent = everyGroup.filter(g => g.runs.some(r => r.started_at >= since)), by = new Map<string, Group[]>();
  for (const g of recent) by.set(g.site, [...(by.get(g.site) || []), g]);
  // The next 20 jobs a run starts on, in order and stops included, from when a run's details were first kept (§2).
  const next = everyGroup.filter(g => g.runs.some(r => r.stages_json !== null)).map(g => ({g, r: g.runs.find(r => r.stages_json !== null)!}))
    .sort((a, b) => a.r.started_at - b.r.started_at).slice(0, 20).map(({g, r}) => ({id: name(g.jobs[0]), site: g.site, code: r.code, detail: r.detail, check: checked(g)}));
  return {days, all: measure('All sites', recent), sites: [...by].map(([s, g]) => measure(s, g)).sort((a, b) => b.jobs.length - a.jobs.length),
    next20: {of: 20, employers: new Set(next.map(n => companyKey(names[n.id].company))).size, jobs: next}, names};
}

export function runInsightRoutes(app: FastifyInstance, store: Store, now = () => Date.now()) {
  app.get('/api/v1/insights/runs', async () => runMeasures(store, now()));
  app.get('/api/v1/jobs/:id/field-review', async req => fieldCheck(store, (req.params as any).id));
  // Your first check of a filled form. It stands: a later one never replaces it, since it measures the Fill, not the fix.
  app.post('/api/v1/jobs/:id/field-review', {schema: {body: {type: 'object', additionalProperties: false, required: ['attempt', 'wrong'], properties: {attempt: {type: 'string', maxLength: 100},
    wrong: {type: 'array', maxItems: 150, uniqueItems: true, items: {type: 'integer', minimum: 0}}}}}}, async req => {
    const jobId = (req.params as any).id, b = req.body as {attempt: string; wrong: number[]}, no = (m: string) => { throw Object.assign(new Error(m), {statusCode: 409}); };
    const c = fieldCheck(store, jobId);
    if (c.review) no('Your first check of this form is already saved.');
    if (!c.fields.length || c.attempt !== b.attempt) no('The form was filled again since this list was shown. Check it again.');
    if (b.wrong.some(i => i >= c.fields.length)) no('That field is not on this list.');
    store.db.prepare('INSERT OR IGNORE INTO field_reviews VALUES (?,?,?,?,?)').run(jobId, b.attempt, c.fields.length, JSON.stringify(b.wrong.map(i => c.fields[i].label)), now());
    // A wrong answer Studio put there pauses automatic Submit on that site, as a No on the morning sample does (phase 9).
    // A field left empty is a missing answer, not a wrong one, and pauses nothing.
    const bad = b.wrong.map(i => c.fields[i]).filter(f => f.state !== 'empty' && f.status !== 'needs_you'), j = store.job(jobId);
    if (bad.length && c.url) pauseSite(store, siteKey(c.url), `${j?.company} · ${j?.title}: you marked ${bad.length === 1 ? 'an answer' : `${bad.length} answers`} wrong (${bad.map(f => f.label).join(', ').slice(0, 200)})`);
    return {...fieldCheck(store, jobId), paused: bad.length && c.url ? siteKey(c.url) : null};
  });
}
