// Recipe book, server side. A recipe is a reviewed plan for one page
// type ("workday/my-experience"): which control to use and where each value comes from. It is fixed before the page is
// read, so page text can't change what it does. This file checks recipes (validateRecipe) and turns one plus your
// profile into concrete steps (expandRecipe); extension/recipes.js locates, runs and verifies them on the page.
// Off by default: nothing here runs unless the recipes setting is on.

import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {buildProfile} from './profile.ts';
import {kbJson, ROOT} from './studio.ts';

export const OPS = ['press', 'text', 'select', 'search', 'checkbox', 'date', 'multiselect'] as const;
export type Op = typeof OPS[number];
export type Target = {id?: string; idContains?: string; label?: string; section?: string; entry?: 'last' | number};
export type Step = {op: Op; target: Target; value?: string | string[]; values?: string; optional?: boolean; button?: string; alt?: string; purpose?: 'add' | 'option'; expect?: {more?: Target}; unless?: string; part?: 'month' | 'year'; say?: string};
export type Block = Step | {forEach: 'work' | 'education'; as: string; limit?: number; do: Step[]};
// covers: patterns for the page's field ids this recipe fills, so the regular fill leaves them alone.
export type Recipe = {id: string; version: number; system: string; match: {host: string; has?: string[]; step?: string}; blocks: Block[]; stopBefore: string; covers?: string[]; note?: string};
// A concrete step for the page: values filled in, loops unrolled.
export type Planned = {group?: string; skipIf?: {target: Target; value: string; also?: {target: Target; values: string[]; employer: boolean}}; optional?: boolean; choices?: string[]; op: Op; target: Target; value?: string | boolean; values?: string[]; button?: string; alt?: string; purpose?: 'add' | 'option'; expect?: {more?: Target}; part?: 'month' | 'year'; remember?: string; say: string};

// The same words the click guard refuses (extension/filler.js STUDIO_IRREVERSIBLE): a recipe can't even name them.
const IRREVERSIBLE = /\b(submit|send|finish|complete (my |your )?application|confirm|withdraw|pay|purchase|sign and|e-?sign|accept offer|delete (my |your )?(account|application|profile)|apply now)\b/i;
const REF = /^\$(\w+)(?:\.(\w+))?(?:\|(month|year|monthName|bool|degree))?$/;

// Problems that block approval. A value must be a reference ($w.title, $e.gpa, $profile.city …), never typed text:
// fixed text in a recipe would fill the same words for everyone (LedgerLift: unreviewed literals block approval).
export function validateRecipe(r: any): string[] {
  const out: string[] = [];
  if (!r || typeof r !== 'object') return ['not a recipe'];
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(r.id || '')) out.push('id must look like system/page');
  if (!Number.isInteger(r.version) || r.version < 1) out.push('version must be a positive whole number');
  if (!r.match?.host) out.push('match.host is required');
  if (typeof r.stopBefore !== 'string' || !r.stopBefore) out.push('stopBefore is required (the button you press yourself)');
  if (!Array.isArray(r.blocks) || !r.blocks.length) out.push('no steps');
  const loopVars = new Set<string>();
  const checkStep = (s: any, where: string) => {
    if (!OPS.includes(s?.op)) { out.push(`${where}: unknown step "${s?.op}"`); return; }
    if (!s.target || typeof s.target !== 'object' || !(s.target.id || s.target.idContains || s.target.label || (s.op === 'press' && s.target.section))) out.push(`${where}: needs a target (id, idContains or label)`);
    if (s.op === 'press') {
      if (!['add', 'option'].includes(s.purpose)) out.push(`${where}: a press needs purpose add or option`);
      if (!s.button || IRREVERSIBLE.test(s.button.replace(/[\\^$()|]/g, ' '))) out.push(`${where}: press "${s.button}" is not allowed`);
      try { new RegExp(s.button || ''); if (s.alt) new RegExp(s.alt); } catch { out.push(`${where}: button is not a valid pattern`); }
      if (s.alt && IRREVERSIBLE.test(s.alt.replace(/[\\^$()|]/g, ' '))) out.push(`${where}: press "${s.alt}" is not allowed`);
    } else if (s.op === 'multiselect') {
      if (typeof s.values !== 'string' || !REF.test(s.values)) out.push(`${where}: values must be a reference like $skills`);
    } else {
      // One reference, or alternatives tried in order on a list ("Master of Science", then "Master's Degree").
      const vals = Array.isArray(s.value) ? s.value : [s.value];
      if (!vals.length || vals.some((v: any) => typeof v !== 'string' || !REF.test(v))) out.push(`${where}: value "${s.value}" must be a reference like $w.title, not typed text`);
      else for (const v of vals) { const src = REF.exec(v)![1]; if (!['profile', 'skills', ...loopVars].includes(src)) out.push(`${where}: unknown source $${src}`); }
      if (Array.isArray(s.value) && !['select', 'search'].includes(s.op)) out.push(`${where}: alternatives are for list steps only`);
    }
  };
  (r.blocks || []).forEach((b: any, i: number) => {
    if (b && 'forEach' in b) {
      if (!['work', 'education'].includes(b.forEach)) out.push(`block ${i + 1}: forEach must be work or education`);
      if (!/^\w+$/.test(b.as || '')) out.push(`block ${i + 1}: forEach needs "as"`);
      loopVars.add(b.as); (b.do || []).forEach((s: any, j: number) => checkStep(s, `block ${i + 1} step ${j + 1}`)); loopVars.delete(b.as);
    } else checkStep(b, `block ${i + 1}`);
  });
  if (r.covers && (!Array.isArray(r.covers) || r.covers.some((c: any) => { try { new RegExp(c); return false; } catch { return true; } }))) out.push('covers must be a list of patterns');
  if (r.stopBefore && !IRREVERSIBLE.test(r.stopBefore) && !/save and continue|next|continue|review/i.test(r.stopBefore)) out.push('stopBefore should name the page\'s own next/submit button');
  return out;
}

type Profile = {work: any[]; education: any[]};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function valueOf(ref: string, vars: Record<string, any>, profile: any, skills: string[]): string | boolean | null {
  const m = REF.exec(ref); if (!m) return null;
  const [, src, key, fmt] = m;
  // The value itself; your saved "site list choice" only when there is no value (the picks come after it: altsOf).
  const raw = src === 'skills' ? skills.join(', ') : src === 'profile' ? (key ? profile.location?.[key] ?? profile[key] ?? null : null) : key ? vars[src]?.[key] ?? vars[src]?.[`${key}Choice`] ?? null : null;
  if (raw == null || raw === '') return null;
  if (fmt === 'bool') return raw === true || raw === 'true';
  if (fmt === 'degree') return /degree$/i.test(String(raw)) ? String(raw) : `${raw} Degree`; // "Master's" → "Master's Degree"
  if (fmt === 'month' || fmt === 'year' || fmt === 'monthName') {
    const d = /^(\d{4})-(\d{2})$/.exec(String(raw)); if (!d) return null;
    return fmt === 'year' ? d[1] : fmt === 'month' ? d[2] : MONTHS[Number(d[2]) - 1];
  }
  return typeof raw === 'boolean' ? raw : String(raw);
}

// After a list value: its other names (a degree's "MS", "Master's Degree"), then each pick you made on a site's list,
// oldest first; a new pick is saved under the last one (remember), so none replaces another.
function altsOf(ref: string, vars: Record<string, any>) {
  const m = REF.exec(ref); if (!m || m[3] || !m[2] || !vars[m[1]]) return {names: [] as string[], remember: undefined as string | undefined};
  const e = vars[m[1]], picks: string[] = e[`${m[2]}Choices`] || (e[`${m[2]}Choice`] ? [e[`${m[2]}Choice`]] : []);
  return {names: [...(e[`${m[2]}Names`] || []), ...picks], remember: picks.at(-1) ?? (typeof e[m[2]] === 'string' ? e[m[2]] : undefined)};
}

// The recipe with your values in it, loops unrolled ("Add Work Experience, then Copperfern — Data Platform Co-op …").
// A step whose value you don't have (no end date for a current job, no GPA) is left out, never guessed.
export function expandRecipe(r: Recipe, profile: Profile, extra: {location?: any; skills?: string[]; [k: string]: any} = {}) {
  const problems = validateRecipe(r); if (problems.length) throw Object.assign(new Error(`Recipe ${r?.id} is not valid: ${problems.join('; ')}`), {statusCode: 422});
  const steps: Planned[] = [], skipped: string[] = [], skills = extra.skills || [];
  const one = (s: Step, vars: Record<string, any>, label: string) => {
    if (s.unless && valueOf(s.unless.replace(/(\|\w+)?$/, '|bool'), vars, extra, skills) === true) { skipped.push(`${label}: ${s.say || s.op} (not needed)`); return; }
    if (s.op === 'press') { steps.push({op: 'press', target: s.target, button: s.button, ...(s.alt ? {alt: s.alt} : {}), purpose: s.purpose, expect: s.expect, say: s.say || `Press ${s.button}`}); return; }
    if (s.op === 'multiselect') { const vs = skills.filter(Boolean); if (vs.length) steps.push({op: 'multiselect', target: s.target, values: vs, say: s.say || 'Skills'}); else skipped.push(`${label}: no skills`); return; }
    const refs = Array.isArray(s.value) ? s.value : [s.value!], more = altsOf(refs[0], vars);
    const alts = refs.flatMap((ref, i) => [valueOf(ref, vars, extra, skills), ...(i ? [] : more.names)]).filter((x): x is string | boolean => x != null);
    const v = alts[0];
    if (v == null) { skipped.push(`${label}: ${s.say || s.target.id || s.target.label} (no value in your profile)`); return; }
    const choices = [...new Set(alts.filter(x => typeof x === 'string'))] as string[];
    steps.push({op: s.op, target: s.target, value: v, ...(choices.length > 1 ? {choices} : {}), ...(s.optional ? {optional: true} : {}), ...(s.part ? {part: s.part} : {}), ...((s.op === 'select' || s.op === 'search') && more.remember ? {remember: more.remember} : {}), say: `${label}${s.say ? ` · ${s.say}` : ''}: ${typeof v === 'boolean' ? (v ? 'yes' : 'no') : v}`});
  };
  for (const b of r.blocks) {
    if ('forEach' in b) {
      const list = (b.forEach === 'work' ? profile.work : profile.education).slice(0, b.limit ?? 10);
      list.forEach((item, i) => {
        const label = b.forEach === 'work' ? `${item.company} — ${item.title}` : `${item.institution} (${item.degreeLevel || item.degree})`;
        const from = steps.length, vars = {[b.as]: {...item, n: i}};
        for (const s of b.do) one(s, vars, label);
        // Fill pressed twice: an entry already on the page (same job title / school) is skipped, never added again.
        const group = `${b.forEach}-${i}`, key = b.do.find(s => s.op === 'text' || s.op === 'search');
        const keyValue = key && valueOf([key.value!].flat()[0], vars, extra, skills);
        // What else must agree (6.4): a job's employer, a school's degree in any of its names. Two jobs can share a title.
        const second = b.do.find(s => s !== key && 'value' in s && [s.value].flat()[0] === `$${b.as}.${b.forEach === 'work' ? 'company' : 'degree'}`);
        const at = second && steps.slice(from).find(p => p.op === second.op && p.target === second.target);
        const also = at && {target: {...at.target, entry: undefined}, values: at.choices || [String(at.value)], employer: b.forEach === 'work'};
        steps.slice(from).forEach(p => { p.group = group; if (p.op === 'press' && key && typeof keyValue === 'string') p.skipIf = {target: {...key.target, entry: undefined}, value: keyValue, ...(also ? {also} : {})}; });
      });
    } else one(b, {}, 'Page');
  }
  return {id: r.id, version: r.version, steps, skipped, stopBefore: r.stopBefore, covers: r.covers || []};
}

// A recipe applies when the page is on its system and shows its step ("My Experience"); the page decides with these.
export const matcherOf = (r: Recipe) => ({id: r.id, version: r.version, host: r.match.host, has: r.match.has || [], step: r.match.step || null});

// ---- Dashboard routes. The feature is off until you turn it on (app_settings recipes_enabled); while off, the panel
// never loads recipes and these routes say so.

export const RECIPE_DIR = join(ROOT, 'extension', 'recipes');
export function loadRecipes(dir = RECIPE_DIR): Recipe[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Recipe).filter(r => !validateRecipe(r).length);
}
const enabled = (store: Store) => { const r = store.db.prepare("SELECT value_json FROM app_settings WHERE key='recipes_enabled'").get() as {value_json: string} | undefined; return r ? JSON.parse(r.value_json) === true : false; };

export function recipesApi(app: FastifyInstance, store: Store, dir = RECIPE_DIR) {
  app.get('/api/v1/recipes', async () => ({enabled: enabled(store), recipes: loadRecipes(dir).map(matcherOf)}));
  app.put('/api/v1/recipes/enabled', {schema: {body: {type: 'object', additionalProperties: false, required: ['enabled'], properties: {enabled: {type: 'boolean'}}}}}, async req => {
    store.db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run('recipes_enabled', JSON.stringify((req.body as any).enabled));
    return {enabled: enabled(store)};
  });
  // The plan for one job: the recipe with your values in, for the panel to show and the page to run.
  app.post('/api/v1/recipes/:id/plan', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobId'], properties: {jobId: {type: 'string', maxLength: 64}}}}}, async req => {
    const fail = (msg: string, code: number): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
    if (!enabled(store)) fail('Recipes are off. Turn them on in the dashboard first.', 409);
    const id = decodeURIComponent((req.params as any).id), r = loadRecipes(dir).find(x => x.id === id) || fail('No reviewed recipe with that id.', 404);
    const jobId = (req.body as any).jobId; if (!store.job(jobId)) fail('Job not found.', 404);
    const p = kbJson('profile.json');
    return expandRecipe(r, buildProfile(store, jobId), {location: p.location, linkedin: p.links?.linkedin});
  });
}
