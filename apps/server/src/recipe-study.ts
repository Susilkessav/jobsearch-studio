// Recipe study mode: for a page Studio has no recipe for, the local model reads the page's saved layout (Save this
// page's layout in the side panel: no typed values) and proposes a recipe. A proposal is never used: it sits in
// data/recipe-proposals with the validator's problems listed. Only your Approve, after reading its steps and only
// when it passes validateRecipe (references only, no Submit-like press, a stop button), copies it into the reviewed
// recipe book (extension/recipes), where Fill can use it.
import {existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {ollamaJson} from './answers.ts';
import {RECIPE_DIR, validateRecipe} from './recipes.ts';

type Ask = (prompt: string) => Promise<any>;
const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
const SAFE = /^[\w.-]+\.(html|json)$/;
const attr = (tag: string, a: string) => new RegExp(`\\b${a}=["']([^"']*)["']`, 'i').exec(tag)?.[1] || '';
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// The page's outline: headings, labels, fields (id, type, label) and buttons, in order. No values: snapshots have none.
export function outline(html: string) {
  const body = html.replace(/<(script|style|svg|noscript)[\s\S]*?<\/\1>/gi, ' ');
  const labels = new Map<string, string>([...body.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gi)].map(m => [attr(m[1], 'for'), text(m[2])] as [string, string]).filter(([k]) => k));
  const out: string[] = [];
  for (const m of body.matchAll(/<(h[1-5])\b[^>]*>([\s\S]*?)<\/\1>|<(input|select|textarea)\b([^>]*)>|<button\b([^>]*)>([\s\S]*?)<\/button>|<div\b([^>]*role=["']group["'][^>]*)>/gi)) {
    if (m[1]) { const t = text(m[2]); if (t) out.push(`# ${t}`); }
    else if (m[3]) { const a = m[4], type = attr(a, 'type') || m[3].toLowerCase(); if (/hidden|password/.test(type)) continue;
      const fid = attr(a, 'id'), label = labels.get(fid) || attr(a, 'aria-label') || attr(a, 'placeholder');
      out.push(`field ${m[3].toLowerCase()}${type !== m[3].toLowerCase() ? `[${type}]` : ''} id="${fid}"${attr(a, 'data-automation-id') ? ` auto="${attr(a, 'data-automation-id')}"` : ''} label="${label}"`); }
    else if (m[5] !== undefined) { const t = text(m[6]) || attr(m[5], 'aria-label'); if (t) out.push(`button "${t}"${attr(m[5], 'aria-haspopup') ? ` popup=${attr(m[5], 'aria-haspopup')}` : ''}${attr(m[5], 'id') ? ` id="${attr(m[5], 'id')}"` : ''}${attr(m[5], 'data-automation-id') ? ` auto="${attr(m[5], 'data-automation-id')}"` : ''}`); }
    else if (m[7]) { const l = attr(m[7], 'aria-label') || attr(m[7], 'aria-labelledby'); if (l) out.push(`group "${l}"`); }
  }
  return out.join('\n').slice(0, 14000);
}

export function recipeStudy(app: FastifyInstance, opts: {root?: string; recipeDir?: string; ask?: Ask} = {}) {
  const root = opts.root || resolve('.'), snaps = join(root, 'data', 'snapshots'), props = join(root, 'data', 'recipe-proposals'), book = opts.recipeDir || RECIPE_DIR;
  const ask: Ask = opts.ask || (p => ollamaJson(process.env.OLLAMA_URL || 'http://127.0.0.1:11434', process.env.RESUME_MODEL || 'qwen3:14b', p, 'recipe'));
  const example = () => { const f = existsSync(book) ? readdirSync(book).find(x => x.endsWith('.json')) : null; return f ? readFileSync(join(book, f), 'utf8').slice(0, 6000) : '{}'; };
  app.get('/api/v1/recipes/snapshots', async () => ({snapshots: existsSync(snaps) ? readdirSync(snaps).filter(f => f.endsWith('.html')).sort().reverse().slice(0, 40) : []}));
  app.post('/api/v1/recipes/study', {schema: {body: {type: 'object', additionalProperties: false, required: ['snapshot'], properties: {snapshot: {type: 'string', maxLength: 200}, step: {type: 'string', maxLength: 100}}}}}, async req => {
    const b = req.body as any; if (!SAFE.test(b.snapshot) || !existsSync(join(snaps, b.snapshot))) fail('No such saved layout.', 404);
    const page = outline(readFileSync(join(snaps, b.snapshot), 'utf8')), host = b.snapshot.replace(/-\d{4}-\d\d-\d\dT.*$/, '');
    const prompt = [
      'You write a "recipe" for a job application page: a fixed plan of which control to use for each of the candidate\'s profile values. Return ONLY the recipe as JSON, in the exact format of the EXAMPLE.',
      'Rules: every value is a reference like $w.title, $w.company, $w.start|month, $e.institution, $e.degree, $profile.city (never literal text). Presses only for Add / Add Another entry buttons (purpose "add") or list options (purpose "option"); never Submit, Send, Save and Continue, Apply or Confirm. Use targets by idContains (a stable part of the field id) or label, and section for groups. "stopBefore" names the button the candidate presses (e.g. "Save and Continue").',
      `The page: ${host}${b.step ? `, step "${b.step}"` : ''}. Give it an id like "<system>/<step-name>" and version 1.`,
      `EXAMPLE (a reviewed recipe for another page):\n${example()}`, `PAGE OUTLINE (headings, fields with ids and labels, buttons):\n${page}`,
    ].join('\n\n');
    let r: any; try { r = await ask(prompt); } catch (e) { fail(`The model did not answer (${(e as Error).message}).`, 503); }
    if (!r || typeof r !== 'object') fail('The model returned no recipe.', 422);
    const problems = validateRecipe(r), file = `${String(r.id || 'proposal').replace(/[^\w-]+/g, '_')}-${Date.now()}.json`;
    mkdirSync(props, {recursive: true});
    writeFileSync(join(props, file), JSON.stringify({proposal: r, problems, snapshot: b.snapshot, createdAt: Date.now()}, null, 1));
    return {file, problems, recipe: r};
  });
  app.get('/api/v1/recipes/proposals', async () => ({proposals: existsSync(props) ? readdirSync(props).filter(f => f.endsWith('.json')).sort().reverse().map(f => ({file: f, ...JSON.parse(readFileSync(join(props, f), 'utf8'))})) : []}));
  // Approve: only a proposal that passes the validator now (it is checked again), and never over an existing recipe.
  app.post('/api/v1/recipes/proposals/:file/approve', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async req => {
    const file = (req.params as any).file; if (!SAFE.test(file) || !existsSync(join(props, file))) fail('No such proposal.', 404);
    const p = JSON.parse(readFileSync(join(props, file), 'utf8')), problems = validateRecipe(p.proposal);
    if (problems.length) fail(`It can't be approved: ${problems.join('; ')}`, 422);
    const name = `${String(p.proposal.id).replace(/[^\w-]+/g, '-')}.json`;
    if (existsSync(join(book, name))) fail(`A reviewed recipe ${name} already exists; change the proposal's id or remove the old one first.`, 409);
    writeFileSync(join(book, name), JSON.stringify({...p.proposal, note: `${p.proposal.note || ''} Proposed by study mode from ${p.snapshot}, approved ${new Date().toISOString().slice(0, 10)}.`.trim()}, null, 1) + '\n');
    rmSync(join(props, file));
    return {ok: true, recipe: name};
  });
  app.post('/api/v1/recipes/proposals/:file/reject', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async req => {
    const file = (req.params as any).file; if (!SAFE.test(file)) fail('No such proposal.', 404); rmSync(join(props, file), {force: true}); return {ok: true};
  });
}
