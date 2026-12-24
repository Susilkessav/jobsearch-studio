// Decision bench (phase 11): before any model is trusted to pick an answer on a form, replay the questions you have
// already answered and see what each candidate would have picked. A case is a question with options from a form
// Studio read, where your confirmed answer is one of those options. Each candidate decides without seeing your
// answer to that exact wording (it is held out), from your profile and your other confirmed answers.
// Sensitive and demographic questions are not in the bench: no model decides those.
// What matters for filling unseen: of the answers a candidate is very sure of, how many are right.
//
//   node_modules/node/bin/node --import tsx ops/decision-bench.ts                     today's rules and local embeddings
//   ... ops/decision-bench.ts --models qwen3:14b,gemma3:4b                             also these local Ollama models
//   ... ops/decision-bench.ts --json data/bench.json                                  keep every decision
// Reads a copy of the database (nothing in Studio changes); talks only to Ollama on this machine.
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve as path} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {kbText} from '../apps/server/src/studio.ts';
import {norm, resolve, sensitiveByOptions, slotOf, type Field} from '../apps/server/src/answers.ts';

export type Case = {label: string; id: string; options: string[]; truth: string; from: 'job' | 'library'; company?: string};
export type Decision = {choice: string | null; p: number};
export type Candidate = {name: string; decide: (c: Case, library: {q: string; a: string}[]) => Promise<Decision>};
const SURE = 0.9; // at or above this a candidate's answer would be filled without asking

// Every distinct non-sensitive question with options, labelled by the answer you saved on that job or confirmed for
// that wording, when that answer is one of the options.
export function cases(db: Database.Database): Case[] {
  const lib = new Map((db.prepare('SELECT question_key k, answer_text a FROM profile_answers WHERE confirmed=1').all() as {k: string; a: string}[]).map(r => [r.k, r.a]));
  const mine = new Map((db.prepare("SELECT job_id || ':' || field_id k, value v FROM job_answers").all() as {k: string; v: string}[]).map(r => [r.k, r.v]));
  const forms = db.prepare("SELECT job_id, details_json d, max(created_at) FROM job_events WHERE kind='form_schema' GROUP BY job_id").all() as {job_id: string; d: string}[];
  const seen = new Set<string>(), out: Case[] = [];
  for (const f of forms) for (const x of (JSON.parse(f.d).fields || []) as (Field & {section?: string; search?: string})[]) {
    if (!x.options?.length || x.section === 'education' || x.search) continue; // education lists are matched to Greenhouse's own lists
    const slot = slotOf(x.label, x.id) || sensitiveByOptions(x.options); if (slot?.sensitive || slot?.eeo) continue;
    const sig = `${norm(x.label)}|${x.options.map(norm).join('/')}`; if (seen.has(sig)) continue; seen.add(sig);
    const job = mine.get(`${f.job_id}:${x.id}`), saved = [job, lib.get(norm(x.label))].filter(Boolean) as string[];
    const truth = saved.map(a => x.options!.find(o => norm(o) === norm(a))).find(Boolean);
    if (truth) out.push({label: x.label, id: x.id, options: x.options, truth, from: job ? 'job' : 'library'});
  }
  return out;
}
// Your other confirmed answers a model may see: not this wording, and never a sensitive or demographic one.
export function libraryFor(db: Database.Database, c: Case) {
  return (db.prepare('SELECT question_text q, answer_text a FROM profile_answers WHERE confirmed=1 AND question_key<>?').all(norm(c.label)) as {q: string; a: string}[])
    .filter(r => { const s = slotOf(r.q); return !(s?.sensitive || s?.eeo); });
}

export function score(rows: {truth: string; d: Decision}[]) {
  const picked = rows.filter(r => r.d.choice != null), right = picked.filter(r => r.d.choice === r.truth), sure = picked.filter(r => r.d.p >= SURE);
  const brier = picked.length ? picked.reduce((s, r) => s + (r.d.p - Number(r.d.choice === r.truth)) ** 2, 0) / picked.length : null;
  return {cases: rows.length, picked: picked.length, right: right.length, wrong: picked.length - right.length, asks: rows.length - picked.length,
    sure: sure.length, sureRight: sure.filter(r => r.d.choice === r.truth).length, sureWrong: sure.filter(r => r.d.choice !== r.truth).length,
    brier: brier === null ? null : Math.round(brier * 1000) / 1000};
}

// ---- candidates
// Today: the rules in answers.ts (meaning slots, your answers, your profile), with no model. "fill" is sure.
export function rulesToday(store: Store): Candidate {
  return {name: 'rules (today, no model)', decide: async c => {
    let d: Decision = {choice: null, p: 0};
    try { store.db.transaction(() => { // hold out your answer to this wording, decide, then put it back
      store.db.prepare('DELETE FROM profile_answers WHERE question_key=?').run(norm(c.label));
      const r = resolve(store, [{id: c.id, label: c.label, type: 'select', options: c.options, required: true}], {company: c.company})[0];
      if (r.value && c.options.includes(r.value) && (r.status === 'fill' || r.status === 'confirm')) d = {choice: r.value, p: r.status === 'fill' ? 1 : 0.7};
      throw new Error('rollback');
    })(); } catch (e) { if ((e as Error).message !== 'rollback') throw e; }
    return d;
  }};
}
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const post = async (url: string, body: object) => { const r = await fetch(OLLAMA + url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}); if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 200)}`); return r.json() as Promise<any>; };
const cos = (a: number[], b: number[]) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return d / Math.sqrt(x * y); };
// Embeddings: the earlier question closest in meaning lends its answer; the option closest to that answer is picked.
// The confidence is how close both matches were.
export function embedNearest(model: string): Candidate {
  const cache = new Map<string, number[]>();
  const embed = async (texts: string[]) => { const need = texts.filter(t => !cache.has(t));
    if (need.length) (await post('/api/embed', {model, input: need})).embeddings.forEach((v: number[], i: number) => cache.set(need[i], v));
    return texts.map(t => cache.get(t)!); };
  return {name: `embeddings (${model})`, decide: async (c, library) => {
    if (!library.length) return {choice: null, p: 0};
    const [q, ...qs] = await embed([c.label, ...library.map(l => l.q)]);
    const near = qs.map((v, i) => ({i, s: cos(q, v)})).sort((a, b) => b.s - a.s)[0];
    const [a, ...os] = await embed([library[near.i].a, ...c.options]);
    const opt = os.map((v, i) => ({i, s: cos(a, v)})).sort((x, y) => y.s - x.s)[0];
    return {choice: c.options[opt.i], p: Math.max(0, Math.min(1, near.s * opt.s))};
  }};
}
// The decision prompt, the same for a local and a hosted model.
const buildPrompt = (c: Case, library: {q: string; a: string}[], kb: string) => ['Pick the option that is true for me on a job application form. Use only MY PROFILE and MY EARLIER ANSWERS below.',
  'If they do not settle it (a preference only I can state, or a fact they do not contain), the choice is null. Never guess.',
  `QUESTION: ${c.label}`, `OPTIONS:\n${c.options.map(o => `- ${o}`).join('\n')}`,
  'Return JSON {"choice": "<one option copied exactly, or null>", "confidence": <0 to 1, how sure the choice is right>}.',
  `MY EARLIER ANSWERS:\n${library.slice(0, 80).map(l => `Q: ${l.q}\nA: ${l.a}`).join('\n')}`, `MY PROFILE:\n${kb}`].join('\n\n');
// A local chat model asked for a decision, not prose: an option (or none) and how sure it is.
export function localModel(model: string, kb: string): Candidate {
  return {name: `model (${model})`, decide: async (c, library) => {
    const prompt = buildPrompt(c, library, kb);
    const r = await post('/api/chat', {model, stream: false, think: false, format: 'json', options: {temperature: 0}, messages: [{role: 'user', content: prompt}]});
    let out: any = {}; try { out = JSON.parse(r.message?.content || '{}'); } catch { /* not JSON: counts as asking you */ }
    const choice = c.options.find(o => norm(o) === norm(String(out.choice ?? ''))) || null;
    return {choice, p: choice ? Math.max(0, Math.min(1, Number(out.confidence) || 0)) : 0};
  }};
}

// A hosted model through Studio's gateway (Settings → AI models), same prompt as the local one. Its calls count
// against your cap and are logged; one that would fall back to your Mac counts as asking you, so only it is measured.
export function hostedModel(model: string, kb: string): Candidate {
  return {name: `hosted (${model})`, decide: async (c, library) => {
    const {modelChat, withModel} = await import('../apps/server/src/models.ts');
    try {
      const text = await withModel('answers', model, () => modelChat('answers', buildPrompt(c, library, kb), async () => { throw new Error('ran locally'); }, {json: true}));
      const out = JSON.parse(text || '{}'), choice = c.options.find(o => norm(o) === norm(String(out.choice ?? ''))) || null;
      return {choice, p: choice ? Math.max(0, Math.min(1, Number(out.confidence) || 0)) : 0};
    } catch { return {choice: null, p: 0}; }
  }};
}

export async function run(db: Database.Database, candidates: Candidate[], log: (s: string) => void = () => {}) {
  const all = cases(db), results: Record<string, {truth: string; label: string; d: Decision}[]> = {};
  for (const cand of candidates) {
    results[cand.name] = [];
    for (const c of all) { const d = await cand.decide(c, libraryFor(db, c)); results[cand.name].push({truth: c.truth, label: c.label, d}); }
    log(`${cand.name}: done`);
  }
  return {cases: all, results, scores: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, score(v)]))};
}

async function main() {
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : ''; };
  // A copy, so holding an answer out for a moment can never touch the real database.
  const dir = mkdtempSync(join(tmpdir(), 'decision-bench-')), copy = join(dir, 'copy.sqlite');
  const live = new Database(path(process.env.DISCOVERY_DB || 'data/discovery.sqlite'), {readonly: true, fileMustExist: true});
  await live.backup(copy); live.close();
  const db = database(copy), store = new Store(db);
  const kb = kbText('profile.json');
  const candidates = [rulesToday(store), embedNearest(arg('embed') || 'nomic-embed-text'), ...arg('models').split(',').filter(Boolean).map(m => localModel(m, kb))];
  try {
    const out = await run(db, candidates, s => console.error(s));
    console.log(`${out.cases.length} labelled questions (${out.cases.filter(c => c.from === 'job').length} from answers saved on a job, the rest from your answer library)\n`);
    console.table(Object.fromEntries(Object.entries(out.scores).map(([k, s]) => [k, {'picked': s.picked, 'right': s.right, 'wrong': s.wrong, 'asks you': s.asks, [`sure (p>=${SURE})`]: s.sure, 'sure & right': s.sureRight, 'sure & wrong': s.sureWrong, 'Brier': s.brier}])));
    for (const [name, rows] of Object.entries(out.results)) { const bad = rows.filter(r => r.d.choice != null && r.d.choice !== r.truth);
      if (bad.length) console.log(`\n${name}: wrong on\n${bad.map(r => `  [p=${r.d.p.toFixed(2)}] ${r.label.slice(0, 80)} → picked "${String(r.d.choice).slice(0, 40)}", yours "${r.truth.slice(0, 40)}"`).join('\n')}`); }
    if (arg('json')) { writeFileSync(path(arg('json')), JSON.stringify(out, null, 1)); console.log(`\nEvery decision saved to ${arg('json')}`); }
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) void main();
