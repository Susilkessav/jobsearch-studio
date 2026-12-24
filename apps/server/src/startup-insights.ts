// What works with startups (docs/STARTUPS.md phase 8): the startups you first touched (applied or wrote to) in
// the last 30 days, and how many replied or reached interviews, by where they came from, the playbook path, who you
// wrote to and team size, with the ranking's weights beside them, so you can see whether the ranking leans the right
// way. Small groups say so: under 5 is an anecdote, not evidence.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {ROLE_TESTS, WEIGHTS, sourceLabel, startups, type Startup} from './startups.ts';
export {sourceLabel};

const DAY = 86_400_000, SMALL = 5;

const roleOf = (r: Startup) => { const p = r.person; if (!p) return 'No one written to';
  const said = p.role || ''; return ROLE_TESTS.founder.test(said) ? 'Founder or CTO' : ROLE_TESTS.eng.test(said) ? 'Engineering lead' : ROLE_TESTS.recruit.test(said) ? 'Recruiter' : 'Someone else'; };
const sizeOf = (r: Startup) => r.size === null ? 'Size unknown' : r.size < 15 ? 'Under 15' : r.size <= 50 ? '15–50' : r.size <= 500 ? '51–500' : 'Over 500';

export function startupInsights(store: Store, now = Date.now(), days = 30) {
  const firstTouch = (r: Startup) => { const t = r.steps.filter(s => s.done && s.at && s.key !== 'idea').map(s => s.at!); return t.length ? Math.min(...t) : r.lastTouch; };
  const touched = startups(store, now).filter(r => { const t = firstTouch(r); return !!t && now - t <= days * DAY; });
  const count = (list: Startup[]) => ({touched: list.length, replied: list.filter(r => r.replied).length, interviewing: list.filter(r => r.stage === 'interviewing').length,
    // Touched under 5 days ago: an answer may still come.
    recent: list.filter(r => now - (firstTouch(r) || 0) < 5 * DAY && !r.replied).length, tooFew: list.length < SMALL});
  const by = (key: (r: Startup) => string) => { const groups = new Map<string, Startup[]>(); for (const r of touched) groups.set(key(r), [...(groups.get(key(r)) || []), r]);
    return [...groups].map(([label, list]) => ({label, ...count(list)})).sort((a, b) => b.touched - a.touched); };
  return {days, ...count(touched),
    bySource: by(r => r.source),
    byPath: by(r => r.path === 'A' ? 'Had a role: applied, then wrote' : 'No role: wrote to a person'),
    byRole: by(roleOf), bySize: by(sizeOf), weights: WEIGHTS};
}

export function startupInsightRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/startups/tune', async () => tuneSuggestions(store));
  app.post('/api/v1/startups/tune', {schema: {body: {type: 'object', additionalProperties: false, required: ['source', 'points', 'yes'], properties: {source: {type: 'string', maxLength: 60}, points: {enum: [10, -10]}, yes: {type: 'boolean'}}}}},
    async req => { const b = req.body as any; return answerTune(store, b.source, b.points, b.yes); });
  app.get('/api/v1/startups/insights', async () => startupInsights(store));
}

// The Monday tune-up (phase 9, owner's decision: weights change only on your Yes). From the last 30 days by source: one
// that replied at least twice as often as the rest (5+ touched, 2+ replies) may go up 10; one with 8+ touched and no
// reply while others did may go down 10. Each is asked once a week; the answers are kept.
const weekOf = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const get = (store: Store, k: string) => { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(k) as {v: string} | undefined; return r ? JSON.parse(r.v) : {}; };
const put = (store: Store, k: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(k, JSON.stringify(v));
export function tuneSuggestions(store: Store, now = Date.now()) {
  const d = startupInsights(store, now), overall = d.touched ? d.replied / d.touched : 0, answered = get(store, 'tune-answers')[weekOf(now)] || {}, current = get(store, 'weight-overrides');
  const out: {source: string; points: number; why: string}[] = [];
  for (const g of d.bySource) {
    if (answered[g.label]) continue;
    const rest = d.touched - g.touched, restRate = rest ? (d.replied - g.replied) / rest : 0, rate = g.touched ? g.replied / g.touched : 0;
    const pct = (x: number) => `${Math.round(100 * x)}%`;
    if (g.touched >= 5 && g.replied >= 2 && rate >= 2 * restRate && (current[g.label] || 0) < 20)
      out.push({source: g.label, points: 10, why: `${g.label} leads replied ${pct(rate)} of the time (${g.replied} of ${g.touched}), the rest ${pct(restRate)}.`});
    else if (g.touched >= 8 && g.replied === 0 && overall > 0 && (current[g.label] || 0) > -20)
      out.push({source: g.label, points: -10, why: `${g.label} leads got no reply in ${g.touched} tries while others did (${pct(overall)} overall).`});
  }
  return {week: weekOf(now), suggestions: out, overrides: current};
}
export function answerTune(store: Store, source: string, points: number, yes: boolean, now = Date.now()) {
  const all = get(store, 'tune-answers'), w = weekOf(now); all[w] = {...(all[w] || {}), [source]: yes ? 'yes' : 'no'}; put(store, 'tune-answers', all);
  if (yes) { const o = get(store, 'weight-overrides'); o[source] = Math.max(-20, Math.min(20, (o[source] || 0) + points)); if (!o[source]) delete o[source]; put(store, 'weight-overrides', o); }
  return tuneSuggestions(store, now);
}
