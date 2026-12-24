// Cover letter, one per job, under the rules in resume/kb/COVER_RULES.md. The local model drafts it from the facts
// that best fit this job (the same JD-term ranking the resume and the form answers use). Every save runs the checked
// rules: a broken truth rule (numbers, skills, employers, work authorization) or fit rule blocks approval. You edit it on the review page
// and approve it; approval compiles a PDF under your resume's header. The extension attaches that exact PDF to
// "Cover letter" uploads, and only while the text is still the text you approved.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative, resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {approvalsSince} from './posting-change.ts';
import type {Store} from './store.ts';
import {labelled, modelStatus} from './model-queue.ts';
import {announce} from './live.ts';
import {createRequire} from 'node:module';
import {CHECKS, DOCS, kbJson, kbText, ROOT, aiBan, documentNames, resumeName, writingRevision} from './studio.ts';
import {family} from './classify.ts';
import {CLICHES, factBacked, factOwners, jobPrompt, norm, ollamaJson, reviewDraft, skillsIn, topFacts, wordsOf} from './answers.ts';

const run = promisify(execFile);
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
type Fail = Error & {statusCode?: number};
const fail = (msg: string, statusCode = 400): never => { const e: Fail = new Error(msg); e.statusCode = statusCode; throw e; };
type Job = {id: string; title: string; company: string; description: string};
// The bank's letters, one per role family (classify.ts; "other" titles use the software one).
const FAMILIES: [string, string][] = [['data', 'Data engineering'], ['ai', 'AI / ML'], ['backend', 'Software'], ['analytics', 'Analytics']];
// A bank letter is drafted for this made-up employer and the family's usual title; both become placeholders after.
const STANDIN = 'Northwind Labs', ROLE_OF: Record<string, string> = {data: 'Data Engineer', ai: 'Machine Learning Engineer', backend: 'Software Engineer', analytics: 'Data Analyst'};

const kbAll = () => [kbText('facts.json'), kbText('profile.json'), kbText('profile', 'dossier_profile.md')].join('\n\n');
const {rankTerms} = createRequire(import.meta.url)(join(CHECKS, 'jd_terms.js'));
// The rules in resume/kb/COVER_RULES.md, by id: what the drafter is told and what the studio shows next to a check.
export const coverRules = () => [...kbText('COVER_RULES.md').matchAll(/^\|\s*(C-\d\d)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/gm)].map(m => ({id: m[1], rule: m[2], by: m[3]}));

const AUTH = /\b(sponsor\w*|visas?|h-?1b|opt|cpt|citizen\w*|green card|work authori[sz]ation|authori[sz]ed to work)\b/i;
const OPENING = /^(i am|i'm) (writing|applying|reaching out)|^i would like to apply|^my name is|^to whom it may concern|^dear sir/i;
const HEDGE = /\b(i think|i feel|i believe|i am confident|i'm confident|i would love|i'd love)\b/gi;
const SELF = /\b(opportunity to (grow|learn|develop)|help me (grow|learn|develop)|gain (experience|exposure)|grow my (skills|career)|advance my career)\b/gi;
const LINKING = /\b(this (shows|demonstrates|highlights|proves)|these (efforts|experiences|skills|results) (directly )?(address|align|demonstrate|show|meet)|which makes me an? (great|strong|perfect|ideal) fit)\b/gi;
const STOP = new Set(['inc', 'llc', 'ltd', 'co', 'corp', 'corporation', 'company', 'technologies', 'technology', 'group', 'the', 'and', 'holdings', 'labs', 'via', 'client', 'staffing', 'vendor', 'recruiter', 'senior', 'technical']);
const grams = (t: string) => { const w = norm(t).split(' ').filter(Boolean); return new Set(w.slice(0, -2).map((_, i) => w.slice(i, i + 3).join(' '))); };
const has = (text: string, term: string) => new RegExp(`(^| )${norm(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(norm(text));
// What the posting tells you to put in the letter ("In your cover letter, tell us…").
export const letterRequest = (jd: string) => /(?:in|with) your cover letter[^.\n]{0,200}|cover letters? (?:should|must|that)[^.\n]{0,200}/i.exec(jd || '')?.[0].trim() || null;

// The posting's top terms that a fact or your listed skills back: the ones a letter can honestly use (C-07).
export const backedTerms = (jd: string) => { const b = factBacked(); return (rankTerms(jd).ranked as string[]).filter(t => b.has(t)).slice(0, 8); };

// Every problem carries its rule id: "✗ [C-01] …" blocks approval, "! [C-07] …" is a warning (COVER_RULES.md).
export function checkLetter(text: string, jd: string, company = '', title = '') {
  const fails: string[] = [], warnings: string[] = [], bad = (id: string, m: string) => fails.push(`✗ [${id}] ${m}`), warn = (id: string, m: string) => warnings.push(`! [${id}] ${m}`);
  const body = text.trim(), words = body ? body.split(/\s+/).length : 0;
  if (!body) return {fails, warnings, words};
  const paras = body.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean), sentences = body.split(/(?<=[.!?])\s+/).filter(s => s.trim());
  // Truth: the same checks the written form answers get.
  const ctx = {known: new Set(norm(`${kbAll()} ${jd}`).match(/\d+/g) || []), backed: factBacked(), jdSkills: skillsIn(jd) as Set<string>, owners: factOwners(), kb: norm(kbAll()),
    jd, company, kbWords: wordsOf(kbAll()), claims: true};
  // Naming the employer or the role isn't a claim: "Payment Acceptance" in the title is not fintech experience
  // (one employer's letter was held for it), so the truth checks read the letter without those names. Whole words
  // only: applying to "Copper" must not turn your employer "Copperfern" into "the companyfern", which hid a wrong claim.
  const whole = (n: string) => new RegExp(`(?<!\\w)${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`, 'g');
  const claims = [title, company].filter(n => n.trim().length > 2).reduce((t, n) => t.replace(whole(n), n === company ? 'the company' : ' '), body);
  for (const f of reviewDraft(claims, ctx).facts) {
    const id = /numbers/.test(f) ? 'C-01' : /skills/.test(f) ? 'C-02' : /overclaims/.test(f) ? 'C-05'
      : /no fact of yours backs|posting's words/.test(f) ? 'C-28' : 'C-03';
    bad(id, f.replace(/^it /, 'It ').replace(/^no fact of yours backs /,
      'The wording could not be matched to a supporting fact. Use the recorded wording or remove the unsupported part: '));
  }
  const auth = AUTH.exec(body); if (auth) bad('C-04', `It mentions "${auth[0]}": your applications never volunteer visa or work-authorization status`);
  // Fit
  const names = norm(company).split(' ').filter(w => w.length >= 3 && !STOP.has(w));
  if (names.length && !names.some(w => has(paras[0], w))) warn('C-06', `The opening paragraph doesn't name ${company}: a letter that could go to any employer is a generic letter`);
  const top = backedTerms(jd), used = top.filter(t => has(body, t) || (skillsIn(body) as Set<string>).has(t)), need = Math.min(3, top.length);
  if (used.length < need) warn('C-07', `Uses ${used.length} of the posting's top terms your facts back (${top.join(', ')}); name at least ${need}`);
  const ask = letterRequest(jd); if (ask) warn('C-08', `The posting asks: "${ask}". Make sure the letter answers it`);
  // Structure and length
  if (paras.length < 3 || paras.length > 5) warn('C-11', `${paras.length} paragraph${paras.length === 1 ? '' : 's'}; use 3 to 5, separated by blank lines`);
  // Style and length only warn: the truth checks and the one-page PDF limit are what stop a letter.
  if (words > 450) warn('C-12', `${words} words: it can't be read in a minute. Cut it to 380 or fewer`);
  else if (words < 200 || words > 380) warn('C-12', `${words} words; 200 to 380 reads complete without running long`);
  if (sentences.filter(s => /\d/.test(s)).length < 2) warn('C-14', 'Fewer than 2 results with numbers; give the two that best answer the job');
  const facts = kbJson('facts.json').facts as any[];
  const sources = facts.flatMap(f => [f.how, ...(f.bullets || []).map((b: any) => String(b.text || b).replace(/\\textbf\{([^}]*)\}/g, '$1').replace(/\\%/g, '%'))]).filter(Boolean).map(grams);
  const copied = sentences.filter(s => { const g = grams(s); return g.size >= 5 && sources.some(src => [...g].filter(x => src.has(x)).length / g.size >= 0.8); });
  if (copied.length > 2) warn('C-15', `${copied.length} sentences repeat your resume nearly word for word; keep the result and say what the bullet can't (the decision, why it mattered here)`);
  const last = paras[paras.length - 1], close = [!/\b(talk|conversation|discuss|chat|interview|call|speak|meet)\w*\b/i.test(last) && 'ask for a conversation', !/\bthank/i.test(last) && 'thank the reader'].filter(Boolean);
  if (close.length) warn('C-16', `The closing doesn't ${close.join(' or ')}`);
  const long = sentences.filter(s => s.split(/\s+/).length > 40).length, fat = paras.filter(p => p.split(/\s+/).length > 120).length;
  if (long || fat) warn('C-17', [long && `${long} sentence${long > 1 ? 's' : ''} over 40 words`, fat && `${fat} paragraph${fat > 1 ? 's' : ''} over 120 words`].filter(Boolean).join(', '));
  // Wording
  if (OPENING.test(body)) warn('C-18', `It opens with "${OPENING.exec(body)![0]}". Open with what draws you to this job`);
  const list = (re: RegExp) => [...new Set((body.match(re) || []).map(x => x.toLowerCase()))].join(', ');
  const cl = list(CLICHES); if (cl) warn('C-19', `Stock phrases: ${cl}`);
  const hedge = list(HEDGE); if (hedge) warn('C-20', `Hedges: ${hedge}`);
  const self = list(SELF); if (self) warn('C-21', `About what the job gives you: ${self}`);
  const link = list(LINKING); if (link) warn('C-22', `Template linking lines: ${link}`);
  return {fails, warnings, words};
}

// The model's draft, told every rule in COVER_RULES.md; one that breaks any is rewritten once with them named.
export async function draftLetter(job: Job, ollama = process.env.OLLAMA_URL || 'http://127.0.0.1:11434', model = process.env.RESUME_MODEL || 'qwen3:14b', extra: string[] = []): Promise<{
  text: string; checks: ReturnType<typeof checkLetter>; facts: string[]; fallback?: boolean;
}> {
  const facts = topFacts(job.description, 8), ask = letterRequest(job.description);
  const rules = coverRules().filter(r => !/template|approve/.test(r.by));
  const prompt = [
    `Write the body of a cover letter for the candidate in the KNOWLEDGE BASE, applying to ${job.title} at ${job.company}. No greeting, date or sign-off: they are added separately.`,
    "You are the candidate's advocate: the goal is the interview. Choose the facts that best answer what this JOB DESCRIPTION asks for most, and state each with its number and with confidence (they built it, so never \"helped with\").",
    'Plan: paragraph 1 names the company and the specific thing in the JOB DESCRIPTION that draws the candidate, then who they are in one line and their strongest matching result. Paragraph 2: two more facts that answer the top requirements, each with what was decided or why it mattered (not the resume bullet word for word). Paragraph 3: a direct close asking for a conversation, and thanks.',
    `Follow every rule:\n${rules.map(r => `${r.id}: ${r.rule}`).join('\n')}`,
    `Aim for about 280 words. Use at least 3 of these terms from the posting, which the candidate's facts back, each tied to the fact that proves it: ${backedTerms(job.description).join(', ') || '(none)'}.`,
    'Keep each factual sentence about one source fact. Keep the recorded wording for the result and method; put why it matters to this role in a separate sentence about what you would bring. Do not add severity, customer impact, or duties the fact does not record.',
    ...(ask ? [`The posting asks: "${ask}". Answer it.`] : []),
    ...extra,
    'Return JSON: {"letter": "paragraph one\\n\\nparagraph two\\n\\nparagraph three"}',
  ];
  // You, then the posting, then this task (jobPrompt): the same start as the job's form answers, so Ollama reuses it.
  const write = async (extra: string[] = []) => String((await ollamaJson(ollama, model, jobPrompt(job, [`FACTS THAT FIT THIS JOB:\n${facts.map(f => `- [${f.id}] ${f.text}`).join('\n')}`, ...prompt, ...extra]), 'cover'))?.letter || '').trim();
  let text = await write().catch(e => { console.error('Cover letter draft failed:', (e as Error).message); return ''; }); if (!text) fail('The model returned no letter. Check Settings → AI models, or that Ollama is running.', 502);
  let c = checkLetter(text, `${job.title}\n${job.description}`, job.company, job.title);
  const fixable = (x: typeof c) => [...x.fails, ...x.warnings.filter(w => !w.includes('[C-08]'))];
  // Up to two rewrites, each told the rules the current best draft breaks; the draft breaking the fewest wins.
  for (let round = 0; round < 2 && fixable(c).length; round++) {
    const again = await write([`Your previous draft:\n${text}`, `It breaks these rules. Rewrite the whole letter fixing every one, keeping what already works:\n${fixable(c).join('\n')}`]).catch(() => '');
    const c2 = again ? checkLetter(again, `${job.title}\n${job.description}`, job.company, job.title) : null;
    if (c2 && (c2.fails.length < c.fails.length || c2.fails.length === c.fails.length && c2.warnings.length < c.warnings.length)) { text = again; c = c2; }
  }
  // A failed rewrite is not a usable draft. Recorded wording offers a reviewable starting point without relaxing checks.
  if (c.fails.length) return recordedLetter(job, facts.map(f => f.id));
  return {text, checks: c, facts: facts.map(f => f.id)};
}

export function recordedLetter(job: Job, factIds: string[]): {
  text: string; checks: ReturnType<typeof checkLetter>; facts: string[]; fallback: boolean;
} {
  const kb = kbJson('facts.json'), selected: {id: string; text: string}[] = [];
  for (const id of factIds) {
    const f = kb.facts.find((f: any) => f.id === id); if (!f) continue;
    const role = kb.roles[f.role], project = kb.projects?.[String(f.role).replace('project:', '')];
    for (const b of f.bullets || []) {
      const line = String(b.text || b).replace(/\\textbf\{([^}]*)\}/g, '$1').replace(/\\([%&$#_])/g, '$1');
      const where = role ? `${role.volunteer ? 'As a volunteer at' : 'At'} ${role.employer}`
        : `In my ${project?.name || String(f.role).replace('project:', '')} project`;
      const text = `${where}, I ${line[0].toLowerCase()}${line.slice(1)}`;
      if (!checkLetter(text, job.description, job.company, job.title).fails.some(f => !f.includes('[C-06]'))) {
        selected.push({id, text}); break;
      }
    }
    if (selected.length === 2) break;
  }
  if (selected.length < 2) fail('The draft could not pass its factual checks. No replacement was saved. Try again or write the letter using your recorded facts.', 422);
  const text = [`I would welcome the opportunity to contribute as ${job.title} at ${job.company}. ${selected[0].text}`,
    selected[1].text, 'I would welcome a conversation about the role. Thank you for considering my application.'].join('\n\n');
  const checks = checkLetter(text, `${job.title}\n${job.description}`, job.company, job.title);
  if (checks.fails.length) fail('The draft could not pass its checks. No replacement was saved.', 422);
  return {text, checks, facts: selected.map(f => f.id), fallback: true};
}

const tex = (s: string) => s.replace(/\\/g, '\\textbackslash{}').replace(/([&%$#_{}])/g, '\\$1').replace(/~/g, '\\textasciitilde{}').replace(/\^/g, '\\textasciicircum{}');
// The posting's requisition or reference number, if its text gives one (C-26).
export const requisition = (jd: string) => /\b(?:req(?:uisition)?|job|posting|reference|ref)\.?\s*(?:id|#|no\.?|number|code)\s*[:#]?\s*([A-Z0-9][A-Z0-9_-]{2,19})\b/i.exec(jd || '')?.[1] || null;
// Layout rules C-24–C-27: your resume's header, date, company, Re: line, salutation, sign-off.
export function letterTex(text: string, job: {company: string; title: string; description?: string}, name: string, to: string | null = null, today = new Date()) {
  const header = /\\begin\{center\}[\s\S]*?\\end\{center\}/.exec(kbText('template.tex'))?.[0].replace(/\\footnotesize/g, '\\scriptsize') || `\\begin{center}{\\Large\\textbf{${tex(name)}}}\\end{center}`;
  const body = text.trim().split(/\n\s*\n/).map(p => tex(p.replace(/\s+/g, ' ').trim())).join('\n\n'), req = requisition(job.description || '');
  return `\\documentclass[letterpaper,11pt]{article}
\\usepackage[top=0.7in,bottom=0.7in,left=0.75in,right=0.75in]{geometry}\\usepackage{xcolor}\\usepackage{hyperref}\\usepackage{iftex}
\\ifXeTeX\\usepackage{fontspec}\\setmainfont{texgyretermes}[Extension=.otf,UprightFont=*-regular,BoldFont=*-bold,ItalicFont=*-italic,BoldItalicFont=*-bolditalic,Ligatures=NoCommon]\\else\\usepackage[T1]{fontenc}\\usepackage{mathptmx}\\fi
\\hypersetup{colorlinks=true,linkcolor=blue,urlcolor=blue}\\pagestyle{empty}\\setlength{\\parindent}{0pt}\\setlength{\\parskip}{9pt}
\\begin{document}
${header}
\\vspace{14pt}
${today.toLocaleDateString('en-US', {month: 'long', day: 'numeric', year: 'numeric'})}

${to ? `${tex(to)}\\\\\n` : ''}${tex(job.company)}

\\textbf{Re: ${tex(job.title)}${req ? `, Req. ${tex(req)}` : ''}}

Dear ${to ? tex(to) : 'Hiring Manager'},

${body}

Sincerely,\\\\
${tex(name)}
\\end{document}
`;
}

export function cover(app: FastifyInstance, store: Store, deps: {draft: (job: Job, ollama?: string, model?: string, extra?: string[]) => ReturnType<typeof draftLetter>} = {draft: draftLetter}, root = '.') {
  const data = resolve(root, 'data');
  const job = (jobId: string) => (store.job(jobId) as unknown as Job) || fail('Job not found.', 404);
  const dir = (jobId: string) => join(data, 'covers', jobId);
  const current = (jobId: string) => existsSync(join(dir(jobId), 'cover.txt')) ? readFileSync(join(dir(jobId), 'cover.txt'), 'utf8') : null;
  const latest = (jobId: string, kind: string) => { const r = store.db.prepare('SELECT details_json, created_at FROM job_events WHERE job_id=? AND kind=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(jobId, kind) as any; return r ? {...JSON.parse(r.details_json), at: r.created_at} : null; };
  const name = () => (kbJson('profile.json').name?.full as string) || resumeName(store).replace(/_/g, ' ');
  const fileName = () => `${resumeName(store)}_Cover_Letter.pdf`;
  const approved = (jobId: string) => approvedCover(store, jobId, root);
  // Does this job's form ask for a cover letter? From the form Studio read (Greenhouse): 'required', 'optional' (an
  // upload you may skip: 57 of 89 forms read, only 1 required), 'no'; 'unknown' when no form was read.
  const asked = (jobId: string) => coverRequirement(store, jobId);
  const save = (jobId: string, text: string, kind: 'cover_drafted' | 'cover_edited', extra: object = {}) => {
    mkdirSync(dir(jobId), {recursive: true}); writeFileSync(join(dir(jobId), 'cover.txt'), text);
    const j = job(jobId), checks = checkLetter(text, `${j.title}\n${j.description}`, j.company, j.title);
    store.event(jobId, kind, {textSha: sha(text), checks, ...extra});
    return {text, textSha: sha(text), checks};
  };

  // One model draft at a time per job (it takes about a minute when the model is free).
  const drafting = new Set<string>();
  app.get('/api/v1/jobs/:id/cover', async req => {
    // brief=1: where the letter stands, without its checks or the AI-ban scan (In progress asks for every job it shows
    // on each change; the checks made it take 4 seconds and held up every other request).
    const jobId = (req.params as any).id, j = job(jobId), text = current(jobId), a = approved(jobId), brief = (req.query as any)?.brief === '1';
    return {text, textSha: text === null ? null : sha(text), checks: text === null || brief ? null : checkLetter(text, `${j.title}\n${j.description}`, j.company, j.title), aiBan: brief ? null : aiBan(j.description),
      approved: a && {pdfSha: a.pdfSha, at: a.at, file: a.file}, drafted: latest(jobId, 'cover_drafted')?.at || null, asked: asked(jobId),
      // Being written right now, wherever you look from, and how long: the model's wait for anything you click.
      writing: drafting.has(jobId), waitSeconds: drafting.has(jobId) ? modelStatus().clickWaitSeconds : null};
  });

  app.post('/api/v1/jobs/:id/cover/draft', async req => {
    const jobId = (req.params as any).id, j = job(jobId);
    if (aiBan(j.description)) fail('This employer forbids AI tools in applications: write the letter yourself. The checks still run when you save.', 422);
    if (drafting.has(jobId)) fail('A draft is already being written for this job.', 409);
    const base = current(jobId), revision = writingRevision(store, jobId);
    drafting.add(jobId); announce('cover_writing', jobId); // open panels show it is being written
    try {
      const d = await labelled('Writing the cover letter', () => deps.draft(j), jobId);
      if (current(jobId) !== base || writingRevision(store, jobId) !== revision) fail('The letter, posting or knowledge base changed during drafting. Review the current version before trying again.', 409);
      if (base && checkLetter(d.text, `${j.title}\n${j.description}`, j.company, j.title).fails.length) fail('The new letter did not pass its checks. The previous letter was kept.', 422);
      return {...save(jobId, d.text, 'cover_drafted', {facts: d.facts, fallback: !!d.fallback, writingRevision: revision}), fallback: !!d.fallback};
    } finally { drafting.delete(jobId); announce('cover_writing', jobId); }
  });

  app.put('/api/v1/jobs/:id/cover', {schema: {body: {type: 'object', additionalProperties: false, required: ['text', 'baseSha'], properties: {text: {type: 'string', maxLength: 12000}, baseSha: {type: ['string','null'], maxLength: 64}}}}}, async req => {
    const jobId = (req.params as any).id; job(jobId);
    const prior=current(jobId);
    if ((prior===null?null:sha(prior)) !== (req.body as any).baseSha) fail('The letter changed in another session. Your text was not saved; reload and merge your edits.',409);
    return save(jobId, (req.body as any).text, 'cover_edited');
  });

  // The job editor, combined review, and bank all publish through the same version check.
  const approving = new Map<string, Promise<{ok: boolean; pdfSha: string; file: string; warnings: string[]}>>();
  const approveText = async (jobId: string, text: string, extra: object = {}) => {
    const hash = sha(text), revision = writingRevision(store, jobId), key = jobId + ':' + hash + ':' + revision;
    const existing = approving.get(key);
    if (existing) return existing;
    const work = async () => {
      const old = approved(jobId);
      if (old?.textSha === hash && old.writingRevision === revision)
        return {ok: true, pdfSha: old.pdfSha, file: old.file, warnings: old.warnings || []};
      const j = job(jobId), c = checkLetter(text, `${j.title}\n${j.description}`, j.company, j.title);
      if (c.fails.length) fail(`Not approved: ${c.fails.join(' | ')}`, 422);
      // Keep a compile in progress away from the currently approved attachment.
      const temp = mkdtempSync(join(tmpdir(), 'studio-letter-')), d = dir(jobId);
      try {
        const to = (store.db.prepare("SELECT name FROM contacts WHERE job_id=? AND relationship='hiring_manager' ORDER BY created_at DESC LIMIT 1").get(jobId) as any)?.name || null;
        const tex = letterTex(text, j, name(), to);
        writeFileSync(join(temp, 'cover.tex'), tex);
        await run('tectonic', ['cover.tex'], {cwd: temp, timeout: 120000}).catch((e: any) =>
          fail(`The letter did not compile: ${String(e.stderr || e.message).slice(0, 300)}`, 422));
        const pages = Number(/Pages:\s+(\d+)/.exec((await run('pdfinfo', [join(temp, 'cover.pdf')]).catch(() => ({stdout: ''}))).stdout)?.[1] || 1);
        if (pages > 1) fail('Not approved: ✗ [C-13] The letter runs to more than one page. Cut it to one.', 422);
        if (current(jobId) !== text || writingRevision(store, jobId) !== revision)
          fail('The letter, posting or knowledge base changed. Review the current letter before approving.', 409);
        const pdf = readFileSync(join(temp, 'cover.pdf')), file = fileName(), pdfSha = sha(pdf);
        const folder = latest(jobId, 'resume_linked')?.folder;
        mkdirSync(d, {recursive: true});
        writeFileSync(join(d, 'cover.tex'), tex);
        writeFileSync(join(d, 'cover.pdf'), pdf);
        if (folder && existsSync(join(ROOT, folder))) copyFileSync(join(d, 'cover.pdf'), join(ROOT, folder, file));
        store.event(jobId, 'cover_approved', {textSha: hash, pdfSha, file, folder: folder || relative(ROOT, d),
          warnings: c.warnings, writingRevision: revision, ...extra});
        return {ok: true, pdfSha, file, warnings: c.warnings};
      } finally { rmSync(temp, {recursive: true, force: true}); }
    };
    const pending = work();
    approving.set(key, pending);
    try { return await pending; } finally { approving.delete(key); }
  };
  app.post('/api/v1/jobs/:id/cover/approve', {schema: {body: {type: 'object', additionalProperties: false, required: ['textSha'], properties: {textSha: {type: 'string', pattern: '^[0-9a-f]{64}$'}}}}}, async req => {
    const jobId = (req.params as any).id, text = current(jobId) ?? fail('Write or draft the letter first.', 404);
    if (sha(text) !== (req.body as any).textSha) fail('The letter changed since you opened it. Reload to get the current version.', 409);
    return approveText(jobId, text);
  });

  // ---- The letter bank (docs/archive/STEADY-APPLYING.md phase 4): one letter per role family, written by the model from
  // your facts and that family's recent postings, with {{Company}} and {{Role}} where the names go, fact-checked like
  // every letter, and approved by you once. A job whose form accepts a letter then gets the bank letter with its own
  // names: every other word is one you approved, so it is approved with it and Fill attaches it. A letter written for
  // the job (Draft with the model) stays available and still needs your approval.
  const bank = (): Record<string, {text: string; approvedSha: string | null; at: number}> => JSON.parse((store.db.prepare("SELECT value_json v FROM app_settings WHERE key='letter_bank'").get() as {v: string} | undefined)?.v || '{}');
  const saveBank = (b: object) => store.db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('letter_bank', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify(b));
  const familyOf = (title: string) => { const f = family(title); return f === 'other' ? 'backend' : f; };
  const fill = (text: string, j: {company: string; title: string}) => text.replaceAll('{{Company}}', j.company).replaceAll('{{Role}}', j.title);
  // Checked as a letter to a stand-in employer, so a rule about naming the company is checked on real words.
  const bankChecks = (text: string) => checkLetter(fill(text, {company: 'Acme Robotics', title: 'Data Engineer'}), '', 'Acme Robotics');
  app.get('/api/v1/letter-bank', async () => {
    const b = bank();
    return {families: FAMILIES.map(([f, label]) => { const e = b[f]; return {family: f, label, text: e?.text || '', textSha: e?.text ? sha(e.text) : null, approved: !!e && e.approvedSha === sha(e.text), at: e?.at || null, checks: e?.text ? bankChecks(e.text) : null}; })};
  });
  app.post('/api/v1/letter-bank/draft', {schema: {body: {type: 'object', additionalProperties: false, required: ['family'], properties: {family: {enum: FAMILIES.map(f => f[0])}}}}}, async req => {
    const f = (req.body as any).family as string;
    // That family's latest postings you could apply to stand in for "the job": what such roles ask for most.
    const recent = store.jobs().filter(j => j.userState !== 'dismissed' && familyOf(j.title) === f).slice(0, 5);
    const jd = recent.map(j => j.description.slice(0, 3000)).join('\n\n---\n\n') || `${FAMILIES.find(x => x[0] === f)![1]} roles`;
    // The local model rewrites "{{Company}}" (all four drafts lost it), so it writes to a made-up employer and
    // role, and those names become the placeholders afterwards.
    const title = ROLE_OF[f] || 'Software Engineer';
    // The first drafts each took one posting's product or mission ("spectroscopy with liquid-handling robotics") into a
    // letter meant for every employer: the postings here only show what such roles ask for.
    const generic = [`This letter goes to MANY employers hiring a ${title}, not to one: never name a product, mission, customer, industry or technology that belongs to one posting. The first paragraph names ${STANDIN} and says what kind of ${title} work draws the candidate, in words true for any such employer. The JOB DESCRIPTION is several postings, only to show what these roles ask for most.`];
    const d = await labelled('Writing a cover letter for the bank', () => deps.draft({id: `bank-${f}`, title, company: STANDIN, description: jd}, undefined, undefined, generic));
    // "Northwind Labs’ goals" becomes "{{Company}}’s goals", not "{{Company}}’ goals".
    const text = d.text.replace(/\bNorthwind Labs([’'])s?(?=\s)/g, '{{Company}}$1s').replace(/\bNorthwind Labs\b|\bNorthwind\b/g, '{{Company}}').replaceAll(title, '{{Role}}');
    if (!text.includes('{{Company}}')) fail("The draft doesn't name the company, so it can't take each employer's name. Draft again, or write it yourself with {{Company}} and {{Role}}.", 422);
    const b = bank(); b[f] = {text, approvedSha: null, at: Date.now()}; saveBank(b);
    return {text, checks: bankChecks(text)};
  });
  app.put('/api/v1/letter-bank', {schema: {body: {type: 'object', additionalProperties: false, required: ['family', 'text'], properties: {family: {enum: FAMILIES.map(f => f[0])}, text: {type: 'string', maxLength: 12000}}}}}, async req => {
    const {family: f, text} = req.body as {family: string; text: string}, b = bank();
    if (!text.includes('{{Company}}')) fail('Keep {{Company}} in the first paragraph: it becomes each employer\'s name.', 422);
    b[f] = {text, approvedSha: null, at: Date.now()}; saveBank(b); // an edit needs your approval again
    return {text, checks: bankChecks(text)};
  });
  app.post('/api/v1/letter-bank/approve', {schema: {body: {type: 'object', additionalProperties: false, required: ['family', 'textSha'], properties: {family: {enum: FAMILIES.map(f => f[0])}, textSha: {type: 'string', pattern: '^[0-9a-f]{64}$'}}}}}, async req => {
    const {family: f, textSha} = req.body as {family: string; textSha: string}, b = bank(), e = b[f] || fail('Draft or write this letter first.', 404);
    if (sha(e.text) !== textSha) fail('The letter changed since you opened it. Reload it.', 409);
    const c = bankChecks(e.text); if (c.fails.length) fail(`Not approved: ${c.fails.join(' | ')}`, 422);
    b[f] = {...e, approvedSha: textSha, at: Date.now()}; saveBank(b);
    // Your applications in that family get it now, in the background (each compiles a PDF).
    const ids = (store.db.prepare("SELECT job_id FROM auto_apply WHERE state NOT IN ('removed','submitted')").all() as {job_id: string}[]).map(r => r.job_id).filter(id => { const j = store.job(id); return j && familyOf(j.title) === f; });
    void (async () => { for (const id of ids) await fromBank(id).catch(() => null); })();
    return {ok: true, applying: ids.length};
  });
  // A job's letter from the bank: only when its form takes a letter (or wasn't read yet), it has no letter of its own,
  // the posting allows AI help, and its family's letter is approved. Says why not otherwise.
  const fromBank = async (jobId: string) => {
    const j = job(jobId), e = bank()[familyOf(j.title)];
    if (aiBan(j.description)) return {ok: false, why: 'This employer forbids AI tools in applications: write the letter yourself.'};
    if (asked(jobId) === 'no') return {ok: false, why: "This form doesn't take a cover letter."};
    // A bank letter already written for this job but held (below) is checked again; a letter of the job's own is left alone.
    if (approved(jobId) || (current(jobId) !== null && !latest(jobId, 'cover_drafted')?.fromBank)) return {ok: false, why: 'This job already has its own letter.'};
    if (!e || e.approvedSha !== sha(e.text)) return {ok: false, why: `No approved bank letter for ${FAMILIES.find(x => x[0] === familyOf(j.title))![1]} roles yet (Settings → Auto-apply → Cover letters).`};
    // The job's title is part of its posting: "New Grad 2027" in {{Role}} is the posting's number, not a claim of yours
    // (9 of 63 bank letters were held for "2027").
    const text = fill(e.text, j), c = checkLetter(text, `${j.title}\n${j.description}`, j.company, j.title);
    if (current(jobId) !== text) save(jobId, text, 'cover_drafted', {fromBank: familyOf(j.title)});
    if (c.fails.length) return {ok: false, why: `Written from the bank, but it needs your look: ${c.fails.join(' | ')}`};
    return {...await approveText(jobId, text, {fromBank: familyOf(j.title)}), fromBank: true};
  };
  app.post('/api/v1/jobs/:id/cover/bank', async req => fromBank((req.params as any).id));

  app.get('/api/v1/jobs/:id/cover.pdf', async (req, reply) => {
    const a = approved(job((req.params as any).id).id) || fail('No approved cover letter for this job.', 404);
    const bytes = readFileSync(a.path), expected = (req.query as {sha?: string}).sha;
    if (expected !== undefined && expected !== sha(bytes)) fail('The cover letter changed. Refresh the packet before reviewing.', 409);
    return reply.type('application/pdf').header('cache-control', 'no-store').send(bytes);
  });

  // Uploads other than the resume: PDFs you put in data/documents/ (transcript-undergraduate.pdf …), plus, for a
  // job, its approved cover letter, which replaces a generic data/documents/cover-letter.pdf. The extension attaches
  // one where a file field's label contains every word of its name.
  app.get('/api/v1/documents', async req => {
    const jobId = (req.query as any).jobId, a = typeof jobId === 'string' && store.job(jobId) ? approved(jobId) : null;
    const docs = documentNames().filter(n => !(a && n === 'cover-letter')).map(n => ({name: n, base64: readFileSync(join(DOCS, `${n}.pdf`)).toString('base64')}));
    if (!a) return {documents: docs};
    const bytes = readFileSync(a.path);
    return {documents: [...docs, {name: 'cover-letter', base64: bytes.toString('base64'), pdfSha: sha(bytes), note: 'Your approved cover letter for this job'}]};
  });
}

// Approved = the text on disk is the text you approved, and the PDF is the one built from it. Editing unapproves.
export function approvedCover(store: Store, jobId: string, root = '.') {
  const d = join(resolve(root, 'data'), 'covers', jobId), txt = join(d, 'cover.txt'), pdf = join(d, 'cover.pdf');
  const r = store.db.prepare("SELECT details_json, created_at, rowid AS row FROM job_events WHERE job_id=? AND kind='cover_approved' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as any;
  // Approved for an earlier posting (1.13): the file stays, but it isn't approved for this one.
  if (!r || r.row <= approvalsSince(store, jobId).row || !existsSync(txt) || !existsSync(pdf)) return null;
  const a = JSON.parse(r.details_json);
  return sha(readFileSync(txt, 'utf8')) === a.textSha && sha(readFileSync(pdf)) === a.pdfSha ? {...a, at: r.created_at, path: pdf} : null;
}

export function coverRequirement(store: Store, jobId: string) {
  const r = store.db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='form_schema' ORDER BY rowid DESC LIMIT 1").get(jobId) as {d: string} | undefined;
  if (!r) return 'unknown';
  const f = (JSON.parse(r.d).fields || []).find((x: any) => x.type === 'file' && /cover letter/i.test(x.label));
  return !f ? 'no' : f.required ? 'required' : 'optional';
}
