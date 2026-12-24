// E2: a hiring manager's read of a draft. The model (your local one unless Settings moves "Resume polish") scores each
// bullet 0-2 on five things a reader checks, as the role guide's reader, and the 3 weakest are shown with one plain
// reason each. Advice only: it never edits the draft, and an answer that isn't usable is reported, not guessed at.
// Calibrated on qwen3:14b: three deliberately generic bullets ("Worked on data pipelines…") scored lowest
// among bullets from the four example resumes (see tests/integration/judge.test.ts and the plan's step E2).
import {createRequire} from 'node:module';
import {join} from 'node:path';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {CHECKS} from './studio.ts';
import {ollamaJson} from './answers.ts';
import {labelled} from './model-queue.ts';
import {resumeBullets, resumeTex} from './profile.ts';

const {roleFor, roleGuide} = createRequire(import.meta.url)(join(CHECKS, 'jd_terms.js'));
export const RUBRIC = ['specific', 'hard', 'owned', 'result', 'reader'] as const;
type Scored = {bullet: string; total: number; why: string} & Record<(typeof RUBRIC)[number], number>;
type Ask = (prompt: string) => Promise<any>;

const prompt = (bullets: string[], reader: string[]) => [
  'You are reading a new graduate\'s resume as the hiring manager described below. Score every bullet, 0, 1 or 2 on each:',
  '- specific: names a concrete system, dataset, tool or artifact (2), a category like "pipelines" or "the model" (0)',
  '- hard: says what was difficult, found or decided (2), or only what was done (0)',
  '- owned: the writer\'s own action with a precise verb (2), or "worked on", "helped", "responsible for" (0)',
  '- result: a number in the field\'s units or a clear consequence (2), or none (0)',
  '- reader: this hiring manager would care about it for this role (2), or not (0)',
  'For each bullet add "why": one plain sentence naming its weakest point and what would make it stronger. Judge only',
  'what is written; do not suggest adding numbers or tools that are not there.',
  reader.length ? `The hiring manager:\n${reader.map(l => `- ${l}`).join('\n')}` : '',
  'Answer only JSON: {"bullets": [{"i": 0, "specific": 2, "hard": 1, "owned": 2, "result": 2, "reader": 1, "why": "..."}]}',
  'Bullets:', ...bullets.map((b, i) => `${i}. ${b}`),
].filter(Boolean).join('\n');

// Every bullet scored once, each score an integer 0-2, a reason given; otherwise the answer isn't used.
export function parseJudgement(raw: any, bullets: string[]): Scored[] | null {
  const rows = Array.isArray(raw?.bullets) ? raw.bullets : null;
  if (!rows || rows.length !== bullets.length) return null;
  const out: Scored[] = [];
  for (let i = 0; i < bullets.length; i++) {
    const r = rows.find((x: any) => Number(x?.i) === i);
    if (!r || RUBRIC.some(k => ![0, 1, 2].includes(r[k])) || typeof r.why !== 'string' || !r.why.trim()) return null;
    const s = Object.fromEntries(RUBRIC.map(k => [k, r[k]])) as Record<(typeof RUBRIC)[number], number>;
    out.push({bullet: bullets[i], ...s, total: RUBRIC.reduce((n, k) => n + s[k], 0), why: r.why.trim().slice(0, 240)});
  }
  return out;
}

export async function judge(bullets: string[], role: string, ask: Ask) {
  const reader = (roleGuide(role).general as string[]).filter(l => /^(Evidence|Reader|Their words|Proof):/.test(l));
  let raw: any;
  try { raw = await ask(prompt(bullets, reader)); } catch (e: any) { return {available: false, why: `the model didn't answer (${String(e.message || e).slice(0, 80)})`}; }
  const scored = parseJudgement(raw, bullets);
  if (!scored) return {available: false, why: "the model's answer wasn't a score for every bullet; nothing was changed. Try again."};
  const weakest = [...scored].sort((a, b) => a.total - b.total).slice(0, 3);
  const average = Math.round(scored.reduce((n, s) => n + s.total, 0) / scored.length * 10) / 10;
  return {available: true, role, average, outOf: RUBRIC.length * 2, weakest, scored};
}

export function judgeRoutes(app: FastifyInstance, store: Store) {
  // On your click: one model call for the whole page.
  app.post('/api/v1/jobs/:id/judge', async (req, reply) => {
    const jobId = (req.params as any).id, j = store.job(jobId), tex = resumeTex(store, jobId);
    if (!j || !tex) return reply.code(404).send({error: 'No job or no resume yet.'});
    const bullets = resumeBullets(tex).map(b => b.text), role = roleFor(j.title, j.description || '');
    const ollama = process.env.OLLAMA_URL || 'http://127.0.0.1:11434', model = process.env.RESUME_MODEL || 'qwen3:14b';
    return labelled('Reading the resume as a hiring manager', () => judge(bullets, role, p => ollamaJson(ollama, model, p, 'resume')), jobId);
  });
}
