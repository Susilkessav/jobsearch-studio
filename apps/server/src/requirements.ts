// F02: the requirements card. What the posting requires and prefers, line by line, with your evidence (KB facts that
// back each skill), real gaps (skills your KB has no exposure to) and constraints a skill list can't settle (years,
// degree, clearance, location, authorization). Rule-based and traceable: every line is the posting's own words and
// every match names the fact behind it. You can correct any line (you have it, it's a gap, or it doesn't matter).
// Also: a warning when the posting changed after your resume was drafted, with the lines added and removed.
// With a resume (the approved one, else the draft): the bullet that shows each line on the page, and a recruiter's
// 30-second check on the page's top third.
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {CHECKS, factWhere, kbJson} from './studio.ts';
import {factBacked, skillsIn, withImplied} from './answers.ts';
import {plain, resumeBullets, resumeTex} from './profile.ts';
const {rankTerms, CONTEXT, titleCore, hookHit} = createRequire(import.meta.url)(join(CHECKS, 'jd_terms.js'));

// Headings that open the asks, in the words postings use (curly apostrophes too: "What you’ll bring" was missed, and
// with "What we look for", "About you" and "You're our person if" half of drafted jobs showed no asks).
const REQUIRED = /\b(require(d|ments)?|minimum|basic|must[- ]have|qualifications|what you(['’]ll)? (need|bring)|you have|who you are|about you|what we(['’]re)? look(ing)? for|you['’]re our person|ideal candidate|skills (and|&) experience|your (background|experience|skills))\b/i;
const PREFERRED = /\b(preferred|nice[- ]to[- ]have|bonus|plus|desired|ideally|extra credit|pluses)\b/i;
// The posting's closing boilerplate ends the qualifications: equal opportunity, pay, benefits, legal notices.
const BOILERPLATE = /\b(equal (opportunity|employment)|e-?verify|salary|compensation|pay range|base pay|benefits|unlawful|lie detector|diverse|inclusive|accommodation|thank you|learn more|we encourage|privacy|recruitment fraud|disability|veteran|401\(?k|paid time off)\b/i;
// A line reads as a requirement even without a known skill ("Strong problem-solving skills", "3+ years of …").
const REQUIREMENT_LIKE = /^(experience|proficien|familiar|understanding|knowledge|ability|able to|strong|solid|excellent|demonstrated|proven|working knowledge|hands-on|exposure|interest in|passion for|comfort|degree|bachelor|master|ph\.?d|currently|pursuing|must|\d+\s*\+?\s*years?)/i;
const lineKey = (t: string) => createHash('sha256').update(t.trim().toLowerCase()).digest('hex').slice(0, 16);
// Lines: newlines, sentences, bullets, and wide gaps (some boards run headings into the text with spaces).
const linesOf = (d: string) => d.split(/\n|\s{3,}|(?<=[.;])\s+(?=[A-Z•\-*])|•/).map(l => l.replace(/^[\s\-*·]+/, '').trim()).filter(l => l.length >= 8 && l.length <= 400);

// Things a skill list can't settle: you decide whether they hold.
const CONSTRAINT: [RegExp, string][] = [
  [/(\d+)\s*\+?\s*(?:-\s*\d+\s*)?years?/i, 'years of experience'], [/\b(bachelor|master|ph\.?d|degree|bs\/ms|b\.s\.|m\.s\.)\b/i, 'degree'],
  [/\b(clearance|ts\/sci|secret|polygraph)\b/i, 'security clearance'], [/\b(us citizen|u\.s\. citizen|citizenship|green card|permanent resident)\b/i, 'citizenship'],
  [/\b(sponsor|visa|authori[sz]ed to work|work authorization)\b/i, 'work authorization'], [/\b(on[- ]?site|in[- ]office|relocat|reside in|located in|hybrid)\b/i, 'location'],
];

const summaries = new WeakMap<object, Map<string, {stamp: string; result: any}>>();
export function requirements(store: Store, jobId: string, summaryOnly = false) {
  const j = store.job(jobId); if (!j) return null;
  const facts = (kbJson('facts.json').facts as any[]), roles = kbJson('facts.json').roles;
  const backed = factBacked() as Set<string>;
  const tex = summaryOnly ? null : resumeTex(store, jobId), page = tex ? pageOf(tex) : null;
  const notes = new Map((store.db.prepare('SELECT line_key, verdict, note FROM requirement_notes WHERE job_id=?').all(jobId) as any[]).map(r => [r.line_key, r]));
  const stamp = summaryOnly ? JSON.stringify([j.description, facts, roles, [...backed], [...notes]]) : '';
  let cache = summaries.get(store.db);
  if (!cache) { cache = new Map(); summaries.set(store.db, cache); }
  if (summaryOnly && cache.get(jobId)?.stamp === stamp) return cache.get(jobId)!.result;
  let section: 'required' | 'preferred' | 'other' = 'other';
  const out: any[] = [];
  for (const line of linesOf(j.description || '')) {
    const heading = line.length < 80 && /:$|^[A-Z][A-Z &/]+$/.test(line.trim());
    if (BOILERPLATE.test(line)) { section = 'other'; continue; }
    if (heading || line.length < 60) { if (PREFERRED.test(line)) section = 'preferred'; else if (REQUIRED.test(line)) section = 'required'; else if (heading) section = 'other'; /* any other heading (Responsibilities, Purpose, Benefits) ends the section */ if (heading) continue; }
    // A line can say it itself ("… is a plus", "Required: …").
    const kind = PREFERRED.test(line) && section !== 'preferred' && /\b(plus|bonus|preferred|nice to have)\b/i.test(line) ? 'preferred' : section;
    // One-letter skills (R, C) only when the line writes them as a word in capitals: "R" hides in ordinary text.
    const skills = [...(skillsIn(line) as Set<string>)].filter(k => k.length > 1 || new RegExp(`(^|[\\s,(/])${k.toUpperCase()}([\\s,)/.]|$)`).test(line)), have = skills.filter(s => backed.has(s)), gaps = skills.filter(s => !backed.has(s));
    const constraints = CONSTRAINT.filter(([re]) => re.test(line)).map(([, name]) => name);
    if (kind === 'other' && !constraints.length) continue;
    if (kind !== 'other' && !skills.length && !constraints.length && !REQUIREMENT_LIKE.test(line)) continue;
    const evidence = summaryOnly ? [] : facts.filter(f => (f.skills || []).some((s: string) => have.includes(s))).slice(0, 2).map(f => ({fact: f.id, where: factWhere(roles, f.role), text: f.how}));
    const n = notes.get(lineKey(line));
    // On the page: a bullet names one of the line's skills (or a skill that implies it), only the SKILLS list does, or
    // your facts back it and this resume doesn't say it.
    const named = (b: {skills: Set<string>}) => have.filter(s => b.skills.has(s)).length; // the bullet naming most of the line first
    const proof = page ? page.bullets.filter(named).sort((a, b) => named(b) - named(a)).slice(0, 2).map(b => b.text) : [];
    const resume = !page || !have.length ? null : proof.length ? 'shown' : have.some(s => page.listed.has(s)) ? 'listed' : 'missing';
    out.push({key: lineKey(line), kind, line, skills, have, gaps, constraints, evidence, proof, resume, yours: n ? {verdict: n.verdict, note: n.note} : null,
      status: n?.verdict === 'ignore' ? 'ignored' : n?.verdict === 'have' ? 'met' : n?.verdict === 'gap' ? 'gap' : gaps.length ? (have.length ? 'partial' : 'gap') : constraints.some(c => c !== 'location' || kind !== 'other') && constraints.length ? 'check' : skills.length ? 'met' : 'check'}); // years, degree, clearance: yours to judge
  }
  const count = (k: string, s: string) => out.filter(r => r.kind === k && r.status === s).length;
  const onPage = (s: string) => out.filter(r => r.kind === 'required' && r.resume === s).length;
  // Outside the qualifications, one line per kind of constraint (a location policy can run ten lines).
  const seen = new Set<string>(), constraints = out.filter(r => r.kind === 'other' && r.constraints.some((c: string) => !seen.has(c) && (r.constraints.forEach((x: string) => seen.add(x)), true)));
  const result = {required: out.filter(r => r.kind === 'required'), preferred: out.filter(r => r.kind === 'preferred'), constraints,
    summary: {requiredMet: count('required', 'met'), requiredGaps: count('required', 'gap') + count('required', 'partial'), requiredCheck: count('required', 'check'), preferredMet: count('preferred', 'met'),
      required: out.filter(r => r.kind === 'required').length, resume: page ? {shown: onPage('shown'), listed: onPage('listed'), missing: onPage('missing')} : null},
    glance: tex ? glance(tex, j) : null, jdChange: summaryOnly ? null : jdChange(store, jobId)};
  if (summaryOnly) cache.set(jobId, {stamp, result});
  return result;
}

// The page's bullets with the skills each names (and those they imply: a FastAPI bullet shows REST APIs), and the
// skills its SKILLS list names.
function pageOf(tex: string) {
  const skills = /\\section\{SKILLS\}([\s\S]*?)\\section/.exec(tex)?.[1] || '';
  return {bullets: resumeBullets(tex).map(b => ({...b, skills: withImplied([...skillsIn(b.text)]) as Set<string>})),
    listed: skillsIn(skills.split('\n').map(plain).join(' ')) as Set<string>};
}

// A recruiter's 30-second check on the top third of the page, scored out of 6: the posting's title in its own words,
// its top asks, a number, a scale (beside the first employer) someone can place, a first bullet that opens on its
// fact's hook (the problem, not a duty), and a link on the first project a reader can click. Reported, never
// enforced: your facts decide what the page can say. Drafts carry no headline (L-16), so the title
// counts only when a title you held says it.
// ponytail: the top third is the first third of the visible text, not of the printed height; measure on the PDF if
// the two ever disagree.
const METRIC = /\d[\d,.]*\s?(%|\+|x\b|[kmb]\b)|\b\d{2,}[\d,]*\b/i;
const SCALE = /\b\d{1,3}(,\d{3})+\+?|\b\d+(\.\d+)?\s?(k|m|b|tb|gb|pb)\b\+?|\b(million|billion|thousands)\b/i;
export function glance(tex: string, job: {title: string; description?: string}) {
  const body = tex.slice(Math.max(0, tex.indexOf('\\begin{document}')));
  const lines = body.split('\n').filter(l => !/^\s*\\(begin|end|vspace|setlist|hypersetup|pagestyle)\b/.test(l))
    .map(l => ({item: /^\s*\\item\b/.test(l), text: plain(l)})).filter(l => l.text.length > 1);
  const total = lines.reduce((n, l) => n + l.text.length, 0);
  let seen = 0; const top = lines.filter(l => (seen += l.text.length) - l.text.length < total / 3);
  const text = top.map(l => l.text).join(' '), here = withImplied([...skillsIn(text)]) as Set<string>, bullets = top.filter(l => l.item).map(l => l.text);
  const title = titleCore(job.title) as string;
  const asks = (rankTerms(job.description || '').ranked as string[]).filter(t => !CONTEXT.has(t)).slice(0, 3);
  const entry = /\\section\{(?:WORK EXPERIENCE|EXPERIENCE|PROJECTS)\}[\s\S]*?\\textbf\{([^}]*)\}/.exec(body)?.[1] || '';
  const firstTitle = /\\section\{(?:WORK EXPERIENCE|EXPERIENCE)\}[\s\S]*?^\\textit\{([^}]*)\}/m.exec(body)?.[1] || '';
  const number = bullets.map(b => METRIC.exec(b)?.[0]).find(Boolean), scale = bullets.map(b => SCALE.exec(b)?.[0]).find(Boolean);
  const hasTitle = !!title && text.toLowerCase().includes(title.toLowerCase());
  const afterSkills = body.slice(Math.max(0, body.search(/\\section\{(?:WORK EXPERIENCE|EXPERIENCE|PROJECTS)\}/)));
  const first = /^\s*\\item\s+(.*?)\s*(?<!\\)%\s*f:([\w.,-]+)/m.exec(afterSkills);
  const facts = kbJson('facts.json').facts as {id: string}[];
  const hooked = !!first && hookHit(plain(first[1]), first[2].split(',').map(id => facts.find(f => f.id === id)).filter(Boolean));
  const projectHead = /\\section\{PROJECTS\}[\s\S]*?^(\\textbf\{.*)$/m.exec(body)?.[1] || '';
  const projectLink = /\\href\{[^}]+\}\{[^\n]*?(GitHub|Demo|Live)/i.exec(projectHead)?.[1];
  const checks = [
    {name: "The posting's title", ok: hasTitle, detail: hasTitle ? title : `"${title}" isn't there${firstTitle ? `; the first title read is "${plain(firstTitle)}"` : ''}`},
    {name: 'Its top asks', ok: asks.length > 0 && asks.every(t => here.has(t)), detail: asks.map(t => `${t} ${here.has(t) ? '✓' : '✗'}`).join(', ') || 'none found in the posting'},
    {name: 'A number', ok: !!number, detail: number ? `${number.trim()} in a top bullet` : 'no number in the top bullets'},
    {name: 'A scale or employer someone can place', ok: !!scale, detail: [plain(entry), scale && `${scale.trim()} in a top bullet`].filter(Boolean).join(', ') || 'no employer or scale read'},
    {name: 'A story first', ok: hooked, detail: !first ? 'no first bullet read' : hooked ? 'the first bullet opens on its problem or decision' : `the first bullet reads as a duty: "${plain(first[1]).slice(0, 70)}…"`},
    {name: 'A link to click', ok: !!projectLink, detail: projectLink ? `${projectLink} on ${plain(/\\textbf\{([^}]*)\}/.exec(projectHead)?.[1] || 'the first project')}` : projectHead ? 'the first project has no link' : 'no project on the page'},
  ];
  return {top: text, score: `${checks.filter(c => c.ok).length}/${checks.length}`, checks};
}

// C: the bullet closest in meaning to each required line, from a local embedding model (Ollama nomic-embed-text;
// nothing leaves the Mac). It finds proof that shares no keyword ("Azure Synapse" for "cloud data warehouses") and
// lines no bullet comes near. Advice only: AI match scores are opaque, so this never blocks or changes a draft.
// Bands from real drafts: good matches scored 0.65-0.74, boilerplate and off-topic controls (forklift
// certification, Mandarin and retail) 0.39-0.57.
export const MEANING = {model: 'nomic-embed-text', close: 0.65, some: 0.6};
type Embed = (texts: string[]) => Promise<number[][]>;
const ollamaEmbed: Embed = async texts => {
  const r = await fetch(`${process.env.OLLAMA_URL || 'http://127.0.0.1:11434'}/api/embed`, {method: 'POST', signal: AbortSignal.timeout(60000),
    headers: {'content-type': 'application/json'}, body: JSON.stringify({model: MEANING.model, input: texts})});
  if (!r.ok) throw new Error(`Ollama ${r.status}`);
  return (await r.json()).embeddings;
};
// ponytail: an in-memory cache keyed by text, never evicted; a restart empties it. Bound it if the server runs for months.
const vectors = new Map<string, number[]>();
const cosine = (a: number[], b: number[]) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return d / Math.sqrt(x * y || 1); };
export async function meaning(lines: string[], bullets: string[], embed: Embed = ollamaEmbed) {
  // nomic-embed-text reads a question and a passage best with these prefixes.
  const keys = [...lines.map(l => `search_query: ${l}`), ...bullets.map(b => `search_document: ${b}`)];
  const need = [...new Set(keys)].filter(k => !vectors.has(k));
  if (need.length) (await embed(need)).forEach((v, i) => vectors.set(need[i], v));
  return lines.map(line => {
    const q = vectors.get(`search_query: ${line}`)!;
    const best = bullets.map(b => ({bullet: b, score: cosine(q, vectors.get(`search_document: ${b}`)!)})).sort((a, b) => b.score - a.score)[0];
    const score = best ? Math.round(best.score * 100) / 100 : 0;
    return {key: lineKey(line), line, bullet: best?.bullet || null, score, band: score >= MEANING.close ? 'close' : score >= MEANING.some ? 'some' : 'far'};
  });
}
export async function meaningOf(store: Store, jobId: string, embed?: Embed) {
  const r = requirements(store, jobId), tex = resumeTex(store, jobId);
  if (!r || !tex) return null;
  const lines = r.required.filter((x: any) => x.status !== 'ignored').map((x: any) => x.line), bullets = resumeBullets(tex).map(b => b.text);
  if (!lines.length || !bullets.length) return {available: true, ...MEANING, lines: []};
  try { return {available: true, ...MEANING, lines: await meaning(lines, bullets, embed)}; }
  catch (e: any) { return {available: false, why: `the local embedding model isn't reachable (${String(e.message || e).slice(0, 80)}); run: ollama pull ${MEANING.model}`, lines: []}; }
}

// The posting changed after your resume was drafted: the version it was drafted against, and the lines added/removed.
export function jdChange(store: Store, jobId: string) {
  const db = store.db;
  const drafted = db.prepare("SELECT created_at FROM job_events WHERE job_id=? AND kind IN ('resume_drafted','resume_linked') ORDER BY created_at DESC LIMIT 1").get(jobId) as {created_at: number} | undefined;
  if (!drafted) return null;
  const versions = db.prepare('SELECT version_number n, normalized_json j, created_at FROM job_versions WHERE job_id=? ORDER BY version_number').all(jobId) as any[];
  const at = [...versions].reverse().find(v => v.created_at <= drafted.created_at), latest = versions.at(-1);
  if (!at || !latest || latest.n === at.n) return null;
  const a = new Set(linesOf(JSON.parse(at.j).description || '')), b = new Set(linesOf(JSON.parse(latest.j).description || ''));
  const added = [...b].filter(l => !a.has(l)), removed = [...a].filter(l => !b.has(l));
  if (!added.length && !removed.length) return null; // only metadata changed
  return {draftedAgainst: at.n, latest: latest.n, changedAt: latest.created_at, added: added.slice(0, 20), removed: removed.slice(0, 20)};
}

export function requirementRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/jobs/:id/requirements', async (req, reply) => requirements(store, (req.params as any).id) ?? reply.code(404).send({error: 'Job not found.'}));
  app.get('/api/v1/jobs/:id/meaning', async (req, reply) => await meaningOf(store, (req.params as any).id) ?? reply.code(404).send({error: 'No job or no resume yet.'}));
  // Your correction for one line: you have it, it's a real gap, or it doesn't matter for you. null clears it.
  app.put('/api/v1/jobs/:id/requirements/:key', {schema: {body: {type: 'object', additionalProperties: false, required: ['verdict'], properties: {verdict: {enum: ['have', 'gap', 'ignore', null]}, note: {type: 'string', maxLength: 500}}}}}, async req => {
    const {id: jobId, key} = req.params as any, b = req.body as any;
    if (!/^[0-9a-f]{16}$/.test(key)) throw Object.assign(new Error('Bad line key.'), {statusCode: 400});
    if (b.verdict === null) store.db.prepare('DELETE FROM requirement_notes WHERE job_id=? AND line_key=?').run(jobId, key);
    else store.db.prepare('INSERT INTO requirement_notes (job_id,line_key,verdict,note,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(job_id,line_key) DO UPDATE SET verdict=excluded.verdict, note=excluded.note, updated_at=excluded.updated_at').run(jobId, key, b.verdict, b.note || null, Date.now());
    return {ok: true};
  });
}
