// Job -> jd_fit triage -> generated draft (resume/generate.js) -> review page edits -> "Use this resume" links the
// exact passing PDF to the extension and copies it into data/applications/. Knowledge base + checks live in resume/.
import {alongside, background, labelled, withResumeWriter} from './model-queue.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {basename, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import type {FastifyInstance} from 'fastify';
import {id} from './db.ts';
import {placeShown, type Store} from './store.ts';
import {careerOf} from './classify.ts';
import {KB, whole} from './person.ts';
import {checkOwn, draftOwn, ownResume} from './own-resume.ts';
import {BATCH_FIT} from '../../../packages/contracts/src/resume-batch.ts';
import {approvalReceipt} from './checked-approval.ts';
import {stageOf, stagesOf} from './stage.ts';

const run = promisify(execFile);
const requireCjs = createRequire(import.meta.url);
// Tool-like words the skill list doesn't know (acronyms, CamelCase, names with digits: "HL7", "PySpark"), most-mentioned first.
// All-caps words of 7+ letters are headings ("RESPONSIBILITIES").
// ponytail: a shape heuristic, not a parser; anything it misses can still be added to skill_dict.js by hand.
const NOT_TOOLS = new Set('US USA EEO EEOC LLC INC HR CEO CTO PTO FAQ ADA OFCCP II III IV JD PM AM EST PST CST AND THE YOU URL HTTP HTTPS WWW ASAP USD EOE PDF PPE HSA FSA OTE MRI PHD FTE BS MS'.split(' '));
export function otherTerms(jd: string, skillsIn: (t: string) => Set<string>) {
  const n = new Map<string, number>();
  for (const w of jd.replace(/https?:\/\/\S+/g, ' ').match(/\b(?:[A-Z]{3,}[0-9]?|[A-Z][a-z]+[A-Z][A-Za-z]*|[A-Z][A-Za-z]*[0-9]{1,2})\b/g) || [])
    if (!NOT_TOOLS.has(w.toUpperCase()) && !/^[A-Z]{7,}$/.test(w) && !skillsIn(w).size) n.set(w, (n.get(w) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([name, count]) => ({name, count}));
}
// The JD keywords you ticked in the resume studio (the latest pick wins); every draft for the job is written with them.
export const keywordsOf = (store: Store, jobId: string): string[] => {
  const row = store.db.prepare("SELECT details_json FROM job_events WHERE job_id=? AND kind='keywords_picked' ORDER BY rowid DESC LIMIT 1").get(jobId) as {details_json: string} | undefined;
  return row ? JSON.parse(row.details_json).must || [] : [];
};
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
export const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
// RULES: the rule files shipped with Studio. KB: your own files (data/kb; resume/kb/where.js), never beside the code.
export const RULES = join(ROOT, 'resume', 'kb'), CHECKS = join(ROOT, 'resume', 'checks');
export {KB};
// Your KB files, read once and again only when the file changes (its time or size), instead of from disk on every
// call; a facts edit is seen on the next call. kbJson parses a fresh copy each time, so a caller may change it.
const kbCache = new Map<string, {stamp: string; text: string}>();
// Tests set STUDIO_PROFILE to a made-up profile.json, so no test rests on your own details.
export function kbText(...path: string[]) {
  const file = (path.join('/') === 'profile.json' && process.env.STUDIO_PROFILE) || [join(KB, ...path), join(RULES, ...path)].find(f => existsSync(f)) || join(KB, ...path);
  if (file.endsWith('.md') && !existsSync(file)) return ''; // notes about you are optional; your facts and profile aren't
  const st = statSync(file), stamp = `${st.mtimeMs}:${st.size}`, hit = kbCache.get(file);
  if (hit?.stamp === stamp) return hit.text;
  const text = readFileSync(file, 'utf8'); kbCache.set(file, {stamp, text}); return text;
}
export const kbJson = (...path: string[]) => { const v = JSON.parse(kbText(...path)); return path.join('/') === 'profile.json' ? whole(v) : v; };
// A volunteer role always says so: its title on forms and to models (the resume prints
// "<title> -- Volunteer"), and where a fact happened (an employer, or one of your projects).
export const roleTitle = (r: {title: string; volunteer?: boolean}) => r.volunteer ? `${r.title} (Volunteer)` : r.title;
export const factWhere = (roles: Record<string, any>, role: string) => roles[role]
  ? `${roles[role].employer}${roles[role].volunteer ? ' (volunteer)' : ''}` : `your ${String(role || '').replace(/^project:/, '')} project`;
// An approved resume from before that label lists a volunteer role as if it were a paid job.
export function unlabeledVolunteer(tex: string): string | null {
  for (const r of Object.values(kbJson('facts.json').roles) as any[]) {
    if (!r.volunteer) continue;
    const at = tex.indexOf(`\\textbf{${r.employer}}`);
    if (at >= 0 && !tex.slice(at).split('\\begin{itemize}')[0].includes(`\\textit{${r.title}} -- Volunteer`)) return r.employer;
  }
  return null;
}
// Uploads other than the resume (transcripts, a cover letter): PDFs in data/documents/ (not in git), named by what they
// are. One fits an upload when every word of its name is in the field's label (the extension uses the same rule).
export const DOCS = join(ROOT, 'data', 'documents');
export const documentNames = () => existsSync(DOCS) ? readdirSync(DOCS).filter(f => /^[a-z0-9-]+\.pdf$/.test(f)).map(f => f.replace(/\.pdf$/, '')) : [];
export const documentFor = (label: string) => { const words = new Set(label.toLowerCase().match(/[a-z]+/g) || []); return documentNames().find(n => n.split('-').every(w => words.has(w))) || null; };
const slug = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
const MAIN = 'main.tex';
const HASH = '^[0-9a-f]{64}$';
export function draftFilesPresent(dir?: string) {
  return !!dir && existsSync(join(ROOT, dir, MAIN)) && existsSync(join(ROOT, dir, 'main.pdf'));
}

type Fail = Error & {statusCode?: number};
// A check's failure in plain words: drops the "✗ [L-12]" marker and TeX, and says what a repo-link miss means.
export const plainFail = (line: string) => {
  const s = line.replace(/^✗\s*\[[A-Z]-\d\d\]\s*/, ''), repo = /^Project header has no known repo link: .*?\\textbf\{([^}]*)\}/.exec(s);
  return repo ? `${repo[1]}'s GitHub link in this draft doesn't match your facts` : s.replace(/\\[a-zA-Z]+|[{}]/g, '').replace(/\s+/g, ' ').trim();
};
const fail = (msg: string, statusCode = 400): never => { const e: Fail = new Error(msg); e.statusCode = statusCode; throw e; };

// The resume checks (resume/checks): lint the source, compile + fit + keywords, then parse the PDF like an ATS.
// net=false skips the dead-link probe (P-08), which takes up to 10 s per link; the review page saves use it.
export async function gates(texPath: string, jdPath: string, net = true) {
  const own = checkOwn(texPath); if (own) return own; // your own PDF: nothing to compile
  const env = {...process.env, ...(net ? {} : {NO_NET: '1'})};
  const node = async (script: string, ...args: string[]) => {
    try { const r = await run(process.execPath, [join(CHECKS, script), ...args], {cwd: ROOT, timeout: 180000, env}); return {ok: true, out: r.stdout + r.stderr}; }
    catch (e: any) { return {ok: false, out: String((e.stdout || '') + (e.stderr || '') || e.message)}; }
  };
  const lint = await node('resume_lint.js', texPath), gap = await node('keyword_gap.js', texPath, jdPath);
  const ats = await node('ats_parse.js', texPath); // reads the PDF keyword_gap just compiled
  const out = lint.out + gap.out + ats.out;
  // Every failure and warning line carries its rule id from resume/kb/RULES.md, e.g. "✗ [T-04] Number ...".
  const fails = out.split('\n').filter(l => /✗ \[[A-Z]-\d\d\]/.test(l)).map(l => l.trim());
  const warnings = out.split('\n').filter(l => /^\s*!\s*\[[A-Z]-\d\d\]|! \[[A-Z]-\d\d\]/.test(l)).map(l => l.trim());
  const pages = Number(/Pages: (\d+)/.exec(out)?.[1] || 0), pageFill = Number((/Page fill: (\d+)%|Page is (\d+)% full/.exec(out) || []).slice(1).find(Boolean) || 0);
  return {ok: lint.ok && gap.ok && ats.ok, lint: lint.ok, keywordGap: gap.ok, ats: ats.ok, fails, warnings, pages, pageFill};
}

// Employers that forbid AI use in applications: the generator (and its model polish) would break their rule.
// aiBan depends only on the posting's text: it was run again on the same posting for every field, so each result is
// kept for the last 500 postings.
const aiBanMemo = new Map<string, string | null>();
export function aiBan(text: string): string | null {
  const key = text || '';
  if (aiBanMemo.has(key)) return aiBanMemo.get(key)!;
  const out = aiBanOnce(key);
  if (aiBanMemo.size >= 500) aiBanMemo.delete(aiBanMemo.keys().next().value!);
  aiBanMemo.set(key, out); return out;
}
function aiBanOnce(text: string) {
  const ai = String.raw`\b(?:AI|artificial intelligence|ChatGPT|generative|LLMs?)\b`;
  const ban = String.raw`(?:prohibit\w*|not (?:be )?(?:allowed|permitted)|disqualif\w*|forbidden|(?:may|must) not use)`;
  for (const order of [`${ai}[^.\\n]{0,160}?${ban}`, `${ban}[^.\\n]{0,80}?${ai}`]) {
    const m = new RegExp(`[^.\\n]{0,160}${order}[^.\\n]{0,120}`, 'i').exec(text || '');
    if (m) return m[0].trim();
  }
  return null;
}

const jobOf = (store: Store, jobId: string) => store.job(jobId) || fail('Job not found.', 404);
export function writingRevision(store: Store, jobId: string) {
  const version = store.db.prepare('SELECT id FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(jobId) as {id: string} | undefined;
  return sha([version?.id || '', ...['facts.json', 'profile.json', 'profile/dossier_profile.md'].map(f => sha(kbText(f)))].join(':'));
}

const jdText = (j: ReturnType<typeof jobOf>) => `${j.title}\n${j.company}\n${j.location}\n\n${j.description}`;

// Writes the job's JD where the checks and the generator read it.
export function jdFileOf(store: Store, jobId: string, data = join(ROOT, 'data')) {
  const j = jobOf(store, jobId), dir = join(data, 'jds'); mkdirSync(dir, {recursive: true});
  // jd_fit reads the employer from the file name, so it holds the company only (a role word like "University" mis-tiers it).
  const f = join(dir, `${slug(j.company)}_${jobId.slice(0, 8)}_jd.txt`); writeFileSync(f, jdText(j)); return f;
}

// jd_fit verdict; an APPLY / APPLY-WITH-REFERRAL job with no AI ban gets a resume draft queued (rule F-01, F-05).
// asked: you pressed it for this job. Otherwise (background triage) the job is prepared only when the Prepare setting
// is automatic; with "when I ask" the verdict is recorded and nothing else is started.
// scoreOnly: recompute the verdict and priority only (ops/retriage.ts, after the skill dictionary or facts change);
// no resume draft, form read or answer drafts are queued. A job that becomes APPLY still joins the Auto-apply queue,
// where it waits for a resume you approve, as on any triage.
// 'preview' scores a Deck card without enrolling an application the owner hasn't picked.
export async function triage(store: Store, jobId: string, data = join(ROOT, 'data'), asked = false, scoreOnly: boolean | 'preview' = false) {
  const jd = jdFileOf(store, jobId, data);
  const {stdout} = await run(process.execPath, [join(CHECKS, 'jd_fit.js'), jd], {cwd: ROOT, timeout: 60000})
    .catch((e: any) => ({stdout: e.stdout || ''}));
  let fit: any; try { fit = JSON.parse(stdout); } catch { fail('jd_fit.js did not return JSON: ' + String(stdout).slice(0, 300), 502); }
  // 30 cold applications in this role and no interview: a clean fit here still goes referral-first.
  const stalled = fit.verdict === 'APPLY' && fit.role ? await import('./insights.ts').then(m => m.coldInRole(store, fit.role)) : null;
  if (stalled?.stalled) {
    fit.verdict = 'APPLY-WITH-REFERRAL';
    fit.warnings = [...(fit.warnings || []), `${stalled.cold} cold ${String(fit.role).replace(/_/g, ' ')} applications and no interview yet: reach out to someone there first (RULES.md, Measure)`];
    fit.action = 'Cold applications in this role have not reached an interview yet. Find 1-2 people at the company first, then apply.';
  }
  // The employer's H-1B filing record moves it up the queue (sponsors.ts); a blocked job (priority 0) stays at 0.
  const sp = await import('./sponsors.ts'), job = jobOf(store, jobId);
  const sponsorHistory = /^APPLY/.test(fit.verdict) ? (() => { try { return sp.sponsorPoints(store, job.company, job.title); } catch { return null; } })() : null;
  if (sponsorHistory) fit.priority = sp.addPoints(fit.priority, sponsorHistory.points);
  const career = careerOf(job);
  if (career.status === 'out') fit.verdict = 'SKIP';
  const details: Record<string, unknown> = {earlyCareer: career, verdict: fit.verdict, tier: fit.tier, priority: fit.priority, sponsorHistory, action: fit.action, blockers: fit.blockers, warnings: fit.warnings, role: fit.role, topAsks: fit.topAsks, honestGaps: fit.honestGaps, poolCoverage: fit.poolCoverage, aiBan: aiBan(jobOf(store, jobId).description)};
  const prepare = !scoreOnly && (career.status === 'target'
    ? asked || await import('./auto.ts').then(m => m.autoPrepare(store))
    : career.status === 'stretch' && asked && manualCareerPick(store, jobId));
  if (prepare && /^APPLY/.test(fit.verdict) && !details.aiBan) {
    // Same JD + same facts and profile + same mode = same draft, so re-triage doesn't regenerate; a job picked again in another mode
    // (your Deck Apply drafts Truthful) gets its draft in that mode.
    const key = sha(readFileSync(jd)).slice(0, 16) + ':' + sha(kbText('facts.json') + kbText('profile.json')).slice(0, 8) + ':' + resumeMode(store, jobId);
    details.tailorTaskId = store.enqueue('tailor', jobId, key);
  }
  store.event(jobId, 'triage', details);
  // F13: a good fit joins the auto-apply queue (it waits for the approved resume, and for you to reach out first).
  const queued = scoreOnly !== 'preview' && store.db.prepare('SELECT 1 FROM auto_apply WHERE job_id=?').get(jobId);
  if (career.status === 'target' && (prepare || scoreOnly === true || queued)) await import('./auto.ts').then(m => m.enroll(store, jobId, String(fit.verdict || '')));
  // Step 7: read the application form now, so its answers can be reviewed next to the resume.
  // Then draft its open questions in the background, so they're ready when you open the Answers tab.
  if (prepare && /^APPLY/.test(fit.verdict)) await import('./forms.ts').then(async m => { await m.fetchForm(store, jobId); if (!details.aiBan) void background('Drafting form answers', () => m.draftAnswers(store, jobId), jobId).catch(() => null); }).catch(() => null);
  return details;
}

// A linked resume stays linked only while the draft's TeX is the TeX that was linked. Any other version (an edit
// on the review page, or a regenerated draft) unlinks it until "Use this resume" is clicked again (R5).
export function unlinkIfChanged(store: Store, jobId: string, texSha: string) {
  const linked = store.db.prepare('SELECT id, pdf_sha256, tex_sha256 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL').all(jobId) as any[];
  const stale = linked.filter(a => a.tex_sha256 !== texSha);
  if (!stale.length) return false;
  store.db.transaction(() => {
    for (const a of stale) store.db.prepare('UPDATE artifacts SET approved_at=NULL WHERE id=?').run(a.id);
    store.event(jobId, 'resume_unlinked', {pdfSha256: stale.map(a => a.pdf_sha256), reason: 'the draft changed after it was linked'});
  })();
  return true;
}

// How a job's resume is drafted: what you chose for this job, else your default (Settings), else balanced.
export const RESUME_MODES = ['truthful', 'balanced', 'aggressive'] as const;
export function resumeMode(store: Store, jobId?: string): string {
  const mine = jobId ? store.db.prepare("SELECT json_extract(details_json,'$.mode') m FROM job_events WHERE job_id=? AND kind='resume_mode' ORDER BY rowid DESC LIMIT 1").get(jobId) as {m: string} | undefined : undefined;
  const fallback = store.db.prepare("SELECT value_json v FROM app_settings WHERE key='resume_mode'").get() as {v: string} | undefined;
  return mine?.m || (fallback ? JSON.parse(fallback.v) : 'balanced');
}
// "I've used it, here": a posting term your facts don't show is added to one fact's skills, so the generator may
// work it into that fact's bullets (T-05 still checks every bullet against its own fact). Never a term your KB lists
// as one you have not used (KNOWN_GAPS), never an unknown fact or term. Returns the new facts.
export function addSkill(facts: any, term: string, factId: string, dict: {SKILL_DICT: Record<string, unknown>; KNOWN_GAPS: Set<string>}, today = new Date().toISOString().slice(0, 10)) {
  if (!(term in dict.SKILL_DICT)) fail(`"${term}" isn't a skill Studio knows, so it can't be placed.`, 400);
  if (dict.KNOWN_GAPS.has(term)) fail(`Your KB lists "${term}" as a skill you haven't used (skills_only.not_used in entries/_shared.json). Remove it there first if that has changed.`, 409);
  const fact = facts.facts.find((f: any) => f.id === factId) || fail('No such fact in facts.json.', 404);
  if (fact.skills.includes(term)) return facts;
  fact.skills = [...fact.skills, term];
  fact.skills_added = [...(fact.skills_added || []), {term, on: today, by: 'you, keywords tab'}]; // where it came from
  return facts;
}
// Writes the term into the entry file that holds the work item, then rebuilds facts.json from the entries. Each
// file is written to a temporary name first, then moved into place.
export function addSkillToKb(term: string, factId: string, kb = KB) {
  const {build, entries} = requireCjs(join(RULES, 'build.js'));
  const e = (entries(kb).list as any[]).find(x => x.items.some((i: any) => i.id === factId)) || fail('No such fact in the KB.', 404);
  const file = join(kb, 'entries', `${e.key}.json`), entry = JSON.parse(readFileSync(file, 'utf8'));
  addSkill({facts: entry.items}, term, factId, requireCjs(join(RULES, 'skill_dict.js')));
  const put = (f: string, text: string) => { writeFileSync(f + '.tmp', text); renameSync(f + '.tmp', f); };
  put(file, JSON.stringify(entry, null, 2) + '\n');
  put(join(kb, 'facts.json'), JSON.stringify(build(kb), null, 2) + '\n');
}
// Apply/Prepare is an explicit choice of this posting. A fit recheck alone is not.
function manualCareerPick(store: Store, jobId: string) {
  return !!store.db.prepare(`SELECT 1 FROM job_events WHERE job_id=? AND kind='deck_pick' AND rowid>
    coalesce((SELECT max(rowid) FROM job_events WHERE job_id=? AND kind IN ('changed','posting_changed')),0)`)
    .get(jobId, jobId);
}
function careerDraftAllowed(store: Store, job: ReturnType<typeof jobOf>) {
  const career = careerOf(job);
  return career.status === 'target' || career.status === 'stretch' && manualCareerPick(store, job.id);
}

export async function tailor(store: Store, jobId: string, data = join(ROOT, 'data'),
  generate: (input: string, output: string) => Promise<unknown> = async (input, output) => { const own = ownResume(); return own ? draftOwn(own, output) :
    // Its model calls go through Studio's stand-in for Ollama (models.ts): one queue on your Mac, and the Resume polish choice.
    withResumeWriter(token => run(process.execPath, [join(ROOT, 'resume', 'generate.js'), input, output], {cwd: ROOT, timeout: 900000,
      env: {...process.env, OLLAMA_URL: `http://127.0.0.1:${process.env.PORT || 4328}/api/v1/model-proxy`, STUDIO_RESUME_WRITER: token}})); }) {
  const j = jobOf(store, jobId);
  if (!careerDraftAllowed(store, j)) fail('Held by your experience range.', 409);
  if (aiBan(j.description)) fail('Employer restricts AI-assisted applications.', 422);
  const draftRevision = () => {
    const row = store.db.prepare("SELECT rowid,details_json FROM job_events WHERE job_id=? AND kind='resume_drafted' ORDER BY rowid DESC LIMIT 1").get(jobId) as {rowid: number; details_json: string} | undefined;
    const path = row && join(ROOT, JSON.parse(row.details_json).dir, MAIN);
    return row ? `${row.rowid}:${path && existsSync(path) ? sha(readFileSync(path)) : 'missing'}` : null;
  };
  const revision = writingRevision(store, jobId), base = draftRevision();
  const jd = jdFileOf(store, jobId, data), parent = join(data, 'resumes');
  mkdirSync(parent, {recursive: true});
  const staging = mkdtempSync(join(parent, '.draft-')), input = join(staging, basename(jd));
  const dir = join(parent, `${slug(j.company)}_${slug(j.title)}_${jobId.slice(0, 8)}_${id().slice(0, 8)}`);
  try {
    writeFileSync(input, readFileSync(jd));
    const must = keywordsOf(store, jobId); if (must.length) writeFileSync(join(staging, 'must.json'), JSON.stringify(must));
    writeFileSync(join(staging, 'mode.json'), JSON.stringify(resumeMode(store, jobId)));
    // Exit 1 still writes checks.json so a first failed draft can be inspected.
    await alongside('Writing the resume', () => generate(input, staging), jobId).catch(() => null);
    if (!existsSync(join(staging, 'checks.json')) || !existsSync(join(staging, MAIN))) fail('The resume generator did not finish. The previous draft is still available.', 500);
    if (writingRevision(store, jobId) !== revision || draftRevision() !== base) fail('The posting, knowledge base or draft changed during generation. Review the current version before trying again.', 409);
    const c = JSON.parse(readFileSync(join(staging, 'checks.json'), 'utf8'));
    if (!c.ok && base) fail(`The new résumé did not pass its checks. The previous draft was kept. ${(c.fails || []).slice(0, 3).join(' ')}`, 422);
    const details = {dir: relative(ROOT, dir), ok: c.ok, fails: c.fails, warnings: c.warnings, lead: c.lead, roleType: c.roleType,
      pages: c.pages, pageFill: c.pageFill, attempts: c.attempts, polish: {tried: c.polish.tried, accepted: c.polish.accepted, ms: c.polish.ms, skipped: c.polish.skipped}, ms: c.ms,
      writingRevision: revision, claimIds: [...new Set((c.bullets || []).map((b: {id: string}) => b.id))], must: c.must, mode: c.mode || null, coverage: c.coverage || null, texSha256: sha(readFileSync(join(staging, MAIN)))};
    renameSync(staging, dir);
    store.db.transaction(() => { store.event(jobId, 'resume_drafted', details); unlinkIfChanged(store, jobId, details.texSha256); })();
    return details;
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
}

// A resume waiting for your approval: drafted (the file is there), not approved yet, for a job that is still open,
// not dismissed, not submitted or closed, and that triage hasn't since skipped. One rule for Review resumes, Today and
// Pipeline (they said 43, 49 and 174 for "resumes to approve").
const DONE = new Set(['submitted', 'interviewing', 'offer', 'rejected', 'withdrawn', 'archived']);
function waitingDrafts(store: Store, jobIds?: string[]) {
  const subset = jobIds ? 'AND d.job_id IN (SELECT value FROM json_each(?))' : '';
  const candidates = store.db.prepare(`SELECT d.job_id, json_extract(d.details_json,'$.dir') dir FROM job_events d
    WHERE d.kind='resume_drafted' ${subset} AND d.rowid=(SELECT e.rowid FROM job_events e WHERE e.job_id=d.job_id
      AND e.kind='resume_drafted' ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM artifacts a WHERE a.job_id=d.job_id AND a.approved_at IS NOT NULL)
    AND coalesce((SELECT json_extract(t.details_json,'$.verdict') FROM job_events t WHERE t.job_id=d.job_id
      AND t.kind='triage' ORDER BY t.created_at DESC,t.rowid DESC LIMIT 1),'')<>'SKIP'`).all(...(jobIds ? [JSON.stringify(jobIds)] : [])) as {job_id: string; dir: string}[];
  const ids = candidates.map(r => r.job_id), stages = stagesOf(store, ids);
  const jobs = new Map(store.jobs(ids).map(j => [j.id, j]));
  return candidates.flatMap(({job_id, dir}) => {
    const j = jobs.get(job_id);
    if (!j || j.userState === 'dismissed' || ['closed_confirmed', 'not_listed'].includes(j.availability)
      || !placeShown(j) || !careerDraftAllowed(store, j) || DONE.has(stages.get(job_id)!.stage) || !draftFilesPresent(dir)) return [];
    return [{j, dir}];
  });
}
export function resumesToApprove(store: Store, ids?: string[]) {
  return new Set(waitingDrafts(store, ids).map(({j}) => j.id));
}

export const draftReviewVersion = (dir: string, at: number, revision: number) => sha(JSON.stringify([dir, at, revision]));

export function studio(app: FastifyInstance, store: Store, deps = {gates}, root = '.') {
  const data = resolve(root, 'data'), artifacts = resolve(root, 'artifacts');
  const job = (jobId: string) => store.job(jobId) || fail('Job not found.', 404);
  const previousDraft = (jobId: string) => {
    const [cur, prev] = (store.db.prepare("SELECT details_json, created_at FROM job_events WHERE job_id=? AND kind='resume_drafted' ORDER BY rowid DESC LIMIT 2").all(jobId) as any[]).map(r => ({...JSON.parse(r.details_json), at: r.created_at}));
    return prev && prev.mode !== cur.mode && existsSync(join(ROOT, prev.dir, 'main.pdf')) ? {dir: prev.dir, mode: prev.mode || null, coverage: prev.coverage || null, at: prev.at} : null;
  };
  const latest = (jobId: string, kind: string) => {
    const r = store.db.prepare('SELECT details_json, created_at FROM job_events WHERE job_id=? AND kind=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(jobId, kind) as any;
    return r ? {...JSON.parse(r.details_json), at: r.created_at} : null;
  };
  const linkedOf = (jobId: string) => store.db.prepare('SELECT id, pdf_sha256, tex_sha256, approved_at, path FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL ORDER BY approved_at DESC LIMIT 1').get(jobId) as any;

  app.get('/api/v1/jobs/:id/resume', async req => {
    const jobId = (req.params as any).id, j = job(jobId), drafted = latest(jobId, 'resume_drafted');
    const taskOf = (kind: string) => { const t = store.db.prepare('SELECT state, last_error_json, created_at FROM tasks WHERE kind=? AND entity_id=? ORDER BY created_at DESC LIMIT 1').get(kind, jobId) as any;
      return t ? {state: t.state, at: t.created_at, error: t.last_error_json && JSON.parse(t.last_error_json).message} : null; };
    return {mode: resumeMode(store, jobId), triage: latest(jobId, 'triage'), triageTask: taskOf('triage'), drafted, edited: latest(jobId, 'resume_edited'), draftTask: taskOf('tailor'),
      draftMissing: !!drafted && !draftFilesPresent(drafted.dir), dismissed: j.userState === 'dismissed',
      linked: linkedOf(jobId) || null, folder: latest(jobId, 'resume_linked')?.folder || null};
  });

  app.post('/api/v1/jobs/:id/triage', async req => labelled('Checking the fit', () => triage(store, (req.params as any).id, data, true), (req.params as any).id));

  // Review queue: every drafted resume you haven't approved yet, for jobs still open that you haven't dismissed or
  // submitted. Jobs Auto-apply is waiting on come first, then the best fits. texSha256 is what "Use this resume" links.
  const fileHashes = new Map<string, {version: string; hash: string}>();
  function draftHash(path: string) {
    const stat = statSync(path, {bigint: true}), version = [stat.ino, stat.size, stat.ctimeNs].join(':');
    const cached = fileHashes.get(path);
    if (cached?.version === version) return cached.hash;
    const hash = sha(readFileSync(path));
    if (fileHashes.size >= 1024) fileHashes.delete(fileHashes.keys().next().value!);
    fileHashes.set(path, {version, hash});
    return hash;
  }
  app.get('/api/v1/resumes/queue', async req => {
    const {brief, ids} = req.query as {brief?: string; ids?: string};
    const subset = ids?.split(',');
    if (subset && subset.length > 40) fail('Request up to 40 review rows at once.', 400);
    const waiting = new Set((store.db.prepare("SELECT job_id FROM auto_apply WHERE state='waiting_resume'").all() as {job_id: string}[]).map(r => r.job_id));
    const items = waitingDrafts(store, subset).map(({j, dir}) => {
      const jobId = j.id, t = latest(jobId, 'triage') || {};
      const file = join(ROOT, dir, MAIN);
      // The latest redraft, so the queue says when one is being written, or failed and left this draft in place (Nov
      // 28: six failed Plaud redrafts each still read "is being written"). A draft or edit since then is newer news.
      const task = store.db.prepare("SELECT state, created_at at, last_error_json e FROM tasks WHERE kind='tailor' AND entity_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as {state: string; at: number; e: string | null} | undefined;
      const c = lastCheck(jobId), writing = task?.state === 'queued' || task?.state === 'running';
      const redraftError = task?.state === 'failed' && task.at >= c.at ? (task.e && JSON.parse(task.e).message) || 'The redraft failed.' : null;
      const fit = Number((/\((\d+)\/100\)/.exec(t.priority || '') || [])[1]) || 0;
      const earlyCareer = careerOf(j);
      const row = {jobId, company: j.company, title: j.title, fit, userState: j.userState, autoApply: waiting.has(jobId),
        texSha256: draftHash(file), reviewVersion: draftReviewVersion(dir, c.at, j.revision), ok: !!c.ok,
        earlyCareer: {status: earlyCareer.status}, userRevision: j.userRevision, writing, redraftError};
      if (brief === '1') return {...row, summary: true};
      const d = c.kind === 'resume_drafted' ? c : latest(jobId, 'resume_drafted');
      return {...row, url: j.url, verdict: t.verdict || null, earlyCareer, fails: c.fails || [], warnings: c.warnings || [],
        pages: c.pages ?? null, draftedAt: d.at, mode: d.mode || null, coverage: d.coverage || null, prev: previousDraft(jobId)};

    });
    return {items: items.sort((a, b) => Number(b.autoApply) - Number(a.autoApply) || Number(b.ok) - Number(a.ok) || b.fit - a.fit)};
  });

  // ---- Review page (R4): read, edit, recompile and re-check the job's draft ----
  const draftDir = (jobId: string) => {
    const d = latest(jobId, 'resume_drafted') || fail('No draft yet. Triage the job first.', 404), dir = join(ROOT, d.dir);
    if (!existsSync(join(dir, MAIN))) fail('Draft files are no longer available. Prepare a new draft.', 404);
    return dir;
  };
  const lastCheck = (jobId: string) => {
    const r = store.db.prepare("SELECT kind, details_json, created_at FROM job_events WHERE job_id=? AND kind IN ('resume_drafted','resume_edited') ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as any;
    return r && {...JSON.parse(r.details_json), kind: r.kind, at: r.created_at};
  };
  const ruleText = Object.fromEntries([...(kbText('RULES.md') + kbText('COVER_RULES.md')).matchAll(/^\|\s*([A-Z]-\d\d)\s*\|\s*([^|]+?)\s*\|/gm)].map(m => [m[1], m[2]]));
  app.get('/api/v1/rules', async () => ruleText);

  app.get('/api/v1/jobs/:id/draft', async req => {
    const jobId = (req.params as any).id, j = job(jobId) as any, dir = draftDir(jobId), tex = readFileSync(join(dir, MAIN));
    const l = linkedOf(jobId);
    return {job: {id: jobId, title: j.title, company: j.company, url: j.url}, dir: relative(ROOT, dir), tex: tex.toString('utf8'), texSha256: sha(tex), checks: lastCheck(jobId),
      jd: readFileSync(jdFileOf(store, jobId, data), 'utf8'),
      linked: l && l.tex_sha256 === sha(tex) ? {pdfSha256: l.pdf_sha256, at: l.approved_at, folder: latest(jobId, 'resume_linked')?.folder} : null};
  });

  // One save or link at a time per job: a second request waits for the first compile instead of racing it.
  const locks = new Map<string, Promise<unknown>>();
  const serial = async <T>(jobId: string, fn: () => Promise<T>) => {
    const work = (locks.get(jobId) || Promise.resolve()).catch(() => null).then(fn);
    locks.set(jobId, work); try { return await work; } finally { if (locks.get(jobId) === work) locks.delete(jobId); }
  };
  const sameBase = (file: string, base: string) => { if (sha(readFileSync(file)) !== base) fail('The draft changed since you opened it (it was regenerated or saved elsewhere). Reload to get the current version.', 409); };

  app.put('/api/v1/jobs/:id/draft', {schema: {body: {type: 'object', additionalProperties: false, required: ['tex', 'baseSha'], properties: {tex: {type: 'string', maxLength: 200000}, baseSha: {type: 'string', pattern: '^[0-9a-f]{64}$'}}}}}, async req => {
    const jobId = (req.params as any).id, {tex, baseSha} = req.body as any; job(jobId);
    return serial(jobId, async () => {
      const dir = draftDir(jobId), file = join(dir, MAIN); sameBase(file, baseSha);
      writeFileSync(file, tex);
      const unlinked = unlinkIfChanged(store, jobId, sha(tex));
      const t = Date.now(), g = await deps.gates(file, jdFileOf(store, jobId, data), false);
      const details = {texSha256: sha(tex), ok: g.ok, fails: g.fails, warnings: g.warnings, pages: g.pages, pageFill: g.pageFill, ms: Date.now() - t};
      store.event(jobId, 'resume_edited', details);
      return {...details, unlinked};
    });
  });

  app.post('/api/v1/jobs/:id/draft/preview', {schema:{body:{type:'object', additionalProperties:false,
    required:['tex'], properties:{tex:{type:'string', minLength:1, maxLength:200000}}}}}, async (req, reply) => {
    const jobId = job((req.params as {id:string}).id).id;
    return serial(jobId, async () => {
      draftDir(jobId);
      // Preview bytes are never written beside an approved résumé or used as approval evidence.
      const dir = mkdtempSync(join(tmpdir(), 'studio-preview-'));
      try {
        writeFileSync(join(dir, MAIN), (req.body as {tex:string}).tex);
        try { await run('tectonic', ['--untrusted', MAIN], {cwd:dir, timeout:60000}); }
        catch (error) {
          const e = error as {stderr?:string; message?:string};
          fail(`TeX compile failed: ${(e.stderr || e.message || 'Unknown compiler error').trim().slice(0,1000)}`,422);
        }
        return reply.type('application/pdf').header('cache-control','no-store').send(readFileSync(join(dir,'main.pdf')));
      } finally { rmSync(dir,{recursive:true,force:true}); }
    });
  });

  // Check a disposable copy. A checked PDF is the exact document shown by the review queue and saved on approval.
  const checkInputs = [
    'checks/resume_lint.js', 'checks/keyword_gap.js', 'checks/ats_parse.js', 'checks/jd_terms.js',
    'kb/RULES.md', 'kb/skill_dict.js', 'kb/role_profiles.json', 'kb/ROLE_GUIDES.md',
  ];
  function reviewSource(jobId: string, base: string, surface?: 'job') {
    const j = job(jobId), dir = draftDir(jobId), c = lastCheck(jobId);
    if (!careerDraftAllowed(store, j)) fail('Held by your experience range.', 409);
    if (surface !== 'job' && (!placeShown(j) || j.userState === 'dismissed'
      || ['not_listed', 'closed_confirmed'].includes(j.availability) || DONE.has(stageOf(store, jobId).stage)
      || latest(jobId, 'triage')?.verdict === 'SKIP')) fail('This job is no longer in Resume Review.', 409);
    const tex = readFileSync(join(dir, MAIN));
    if (sha(tex) !== base) fail('This draft changed. Reload the current version before approving.', 409);
    const jd = jdText(j);
    const stamp = sha(JSON.stringify([dir, c?.at, base, jd, writingRevision(store, jobId),
      ...checkInputs.map(name => kbText('../' + name))]));
    return {tex, jd, stamp, version: draftReviewVersion(relative(ROOT, dir), c?.at, j.revision)};
  }
  type Checked = {jobId: string; base: string; stamp: string; pdf: Buffer; gates: Awaited<ReturnType<typeof gates>>; expiresAt: number};
  const checked = new Map<string, Checked>(), checking = new Map<string, Promise<{token: string; warnings: string[]}>>();
  let checkTail: Promise<unknown> = Promise.resolve();
  const freshCheck = (token: string, jobId: string) => {
    const proof = checked.get(token);
    if (!proof || proof.jobId !== jobId || proof.expiresAt <= Date.now())
      return fail('The checked preview expired. Check this resume again.', 409);
    return proof;
  };
  app.post('/api/v1/jobs/:id/resume/check', {
    schema: {body: {type: 'object', additionalProperties: false, required: ['texSha256'], properties: {texSha256: {type: 'string', pattern: HASH}, surface: {const: 'job'}}}},
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const {id: jobId} = req.params as {id: string}, {texSha256: base, surface} = req.body as {texSha256: string; surface?: 'job'};
    const src = reviewSource(jobId, base, surface), key = jobId + ':' + src.stamp;
    for (const [token, proof] of checked) {
      if (proof.expiresAt <= Date.now()) checked.delete(token);
      else if (proof.jobId === jobId && proof.stamp === src.stamp) return {token, warnings: proof.gates.warnings, expiresAt: proof.expiresAt};
    }
    const existing = checking.get(key);
    if (existing) return existing;
    if (checking.size >= 4) fail('Resume checks are busy. Try checking this draft again in a moment.', 429);
    const work = checkTail.then(async () => {
      if (reviewSource(jobId, base, surface).stamp !== src.stamp) fail('This draft changed. Reload the current version.', 409);
      const temp = mkdtempSync(join(tmpdir(), 'studio-review-'));
      try {
        const file = join(temp, MAIN), jd = join(temp, 'posting.txt');
        writeFileSync(file, src.tex); writeFileSync(jd, src.jd);
        const g = await deps.gates(file, jd, true);
        if (!g.ok) fail(`Checks failed: ${g.fails.slice(0, 3).map(plainFail).join('; ') || 'the compiler or a resume check could not finish'}. Open the editor or check again.`, 422);
        if (reviewSource(jobId, base, surface).stamp !== src.stamp) fail('This draft changed during checking. Reload the current version.', 409);
        let pdf = readFileSync(join(temp, 'main.pdf')), token = id();
        // Two tabs can span a restart. Show the already approved bytes if every input still matches.
        const receipt = latest(jobId, 'resume_linked');
        if (receipt?.reviewStamp === src.stamp && receipt.reviewToken && linkedOf(jobId)?.pdf_sha256 === receipt.pdfSha256) {
          const saved = readFileSync(join(artifacts, receipt.pdfSha256, 'resume.pdf'));
          if (sha(saved) === receipt.pdfSha256) { pdf = saved; token = receipt.reviewToken; }
        }
        while (checked.size >= 12) checked.delete(checked.keys().next().value!);
        const expiresAt = Date.now() + 10 * 60000;
        checked.set(token, {jobId, base, stamp: src.stamp, pdf, gates: g, expiresAt});
        return {token, warnings: g.warnings, expiresAt};
      } finally { rmSync(temp, {recursive: true, force: true}); }
    });
    checking.set(key, work);
    checkTail = work.catch(() => null);
    try { return await work; } finally { checking.delete(key); }
  });

  // A lost reply can be reconciled after restart, even if a later edit has since unlinked the PDF.
  app.get('/api/v1/jobs/:id/resume/receipt/:token', async (req, reply) => {
    const {id: jobId, token} = req.params as {id: string; token: string};
    reply.header('cache-control', 'no-store');
    await locks.get(jobId)?.catch(() => {});
    return {receipt: approvalReceipt(store, jobId, 'reviewToken', token)};
  });

  // Older callers still run all checks here. The queue can save the exact document it already checked and showed.
  app.post('/api/v1/jobs/:id/resume/link', {
    schema: {body: {type: 'object', additionalProperties: false, required: ['texSha256'], properties: {
      decision: {type: 'string', pattern: '^[a-z0-9:-]{1,100}$'}, reviewVersion: {type: 'string', pattern: HASH},
      surface: {const: 'job'}, texSha256: {type: 'string', pattern: HASH}, reviewToken: {type: 'string', maxLength: 80, minLength: 1},
    }}},
    onError: async (req, _reply, err) => { const jobId = (req.params as any).id; if ((err as Fail).statusCode !== 404 && store.job(jobId)) store.event(jobId, 'link_refused', {reason: err.message.slice(0, 300)}); },
  }, async req => {
    const jobId = (req.params as any).id, j = job(jobId) as any, {
      texSha256: base, reviewToken, surface, decision, reviewVersion,
    } = req.body as {texSha256: string; reviewToken?: string; surface?: 'job'; decision?: string; reviewVersion?: string};
    return serial(jobId, async () => {
      if (decision) {
        const saved = approvalReceipt(store, jobId, 'decision', decision);
        if (saved?.texSha256 === base) return {ok: true, ...saved};
        if (!reviewToken || !reviewVersion || surface) fail('A batch saves a checked queue version.', 409);
        if (linkedOf(jobId)) fail('This resume was already approved.', 409);
        const current = job(jobId), triage = latest(jobId, 'triage');
        const fit = Number((/\((\d+)\/100\)/.exec(triage?.priority || '') || [])[1]);
        if (!lastCheck(jobId)?.ok || fit < BATCH_FIT || !Number.isFinite(fit) || careerOf(current).status !== 'target')
          fail('This resume is no longer eligible for bulk approval.', 409);
      }
      if (!careerDraftAllowed(store, job(jobId))) fail('Held by your experience range.', 409);
      const receipt = reviewToken && latest(jobId, 'resume_linked');
      if (receipt && receipt.reviewToken === reviewToken && receipt.texSha256 === base
        && linkedOf(jobId)?.pdf_sha256 === receipt.pdfSha256) {
        if (receipt.reviewStamp && receipt.reviewStamp !== reviewSource(jobId, base, surface).stamp)
          fail('The posting, draft or checks changed. Check the current resume again.', 409);
        return {ok: true, pdfSha256: receipt.pdfSha256, folder: receipt.folder, file: receipt.file};
      }
      const reviewed = () => {
        const proof = freshCheck(reviewToken!, jobId), src = reviewSource(jobId, base, surface);
        if (proof.base !== base || proof.stamp !== src.stamp || (reviewVersion && reviewVersion !== src.version)) fail('The posting, draft or checks changed. Check the current resume again.', 409);
        return {tex: src.tex, pdf: proof.pdf, jd: src.jd, g: proof.gates};
      };
      const legacy = async () => {
        const dir = draftDir(jobId), file = join(dir, MAIN); sameBase(file, base);
        const jd = jdFileOf(store, jobId, data), g = await deps.gates(file, jd, true);
        if (!g.ok) {
          // In plain words. A draft written before your facts changed can't pass any more (a project gained a
          // GitHub link, say), so a new draft starts by itself rather than leaving you to find out what to press.
          const why = g.fails.slice(0, 3).map(f => plainFail(f) || String(f)).filter(Boolean).join('; ') || 'a check failed without naming itself; open the review page to see the checks', drafted = latest(jobId, 'resume_drafted')?.at || 0;
          if (drafted && statSync(join(KB, 'facts.json')).mtimeMs > drafted && !aiBan(j.description || '')) {
            const writing = store.db.prepare("SELECT 1 FROM tasks WHERE kind='tailor' AND entity_id=? AND state IN ('queued','running')").get(jobId);
            if (!writing) store.enqueue('tailor', jobId, `facts-changed:${Date.now()}`);
            fail(`Your facts changed after this draft was written (${new Date(drafted).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}), so it no longer passes: ${why}. A new draft is being written now; approve that one when it's ready.`, 422);
          }
          fail(`Not approved: ${why}. Fix it on the review page, or write a new draft.`, 422);
        }
        const tex = readFileSync(file), pdf = readFileSync(join(dir, 'main.pdf')), texSha = sha(tex);
        if (texSha !== base) fail('The draft changed while it was being checked. Try again.', 409);
        return {tex, pdf, jd: readFileSync(jd), g};
      };
      const {tex, pdf, jd, g} = reviewToken ? reviewed() : await legacy();
      const texSha = sha(tex), pdfSha = sha(pdf);
      const art = join(artifacts, pdfSha); mkdirSync(art, {recursive: true});
      writeFileSync(join(art, 'resume.pdf'), pdf); writeFileSync(join(art, MAIN), tex);

      // The application folder holds exactly what will be sent: one resume PDF, its TeX, the JD.
      const folder = join(data, 'applications', `${slug(j.company)}_${slug(j.title)}_${jobId}`, pdfSha); mkdirSync(folder, {recursive: true});
      for (const f of readdirSync(folder)) if (/_Resume\.pdf$/.test(f)) rmSync(join(folder, f));
      const pdfName = `${resumeName(store)}_Resume.pdf`;
      writeFileSync(join(folder, pdfName), pdf); writeFileSync(join(folder, MAIN), tex); writeFileSync(join(folder, 'jd.txt'), jd);
      writeFileSync(join(folder, 'link.json'), JSON.stringify({job: {id: jobId, company: j.company, title: j.title, url: j.url}, pdfSha256: pdfSha, texSha256: texSha, linkedAt: new Date().toISOString(), checks: {ok: g.ok, warnings: g.warnings, pages: g.pages, pageFill: g.pageFill}}, null, 2));

      // Edited on the review page after the draft was written = 'manual'; untouched generator output = 'resume2'.
      const edited = latest(jobId, 'resume_edited'), author = edited && edited.at > (latest(jobId, 'resume_drafted')?.at || 0) ? 'manual' : 'resume2';
      const now = Date.now(), rel = relative(ROOT, folder); // ROOT-relative, like a draft's dir
      store.db.transaction(() => {
        store.db.prepare('UPDATE artifacts SET approved_at=NULL WHERE job_id=? AND approved_at IS NOT NULL').run(jobId); // one linked resume per job
        const prior = store.db.prepare('SELECT id FROM artifacts WHERE job_id=? AND pdf_sha256=?').get(jobId, pdfSha) as any;
        if (prior) store.db.prepare('UPDATE artifacts SET approved_at=? WHERE id=?').run(now, prior.id);
        else store.db.prepare('INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,folio_project_id,folio_build_id,gates_json,path,approved_at,created_at) VALUES (?,?,?,?,?,?,NULL,NULL,?,?,?,?)')
          .run(id(), jobId, pdfSha, texSha, sha(readFileSync(join(KB, 'facts.json'))), author, JSON.stringify(g), `artifacts/${pdfSha}/`, now, now);
        store.event(jobId, 'resume_linked', {
          pdfSha256: pdfSha, texSha256: texSha, folder: rel, file: pdfName, author,
          ...(reviewToken ? {reviewToken, reviewStamp: checked.get(reviewToken)?.stamp} : {}), ...(decision ? {decision} : {}),
        });
      })();
      return {ok: true, pdfSha256: pdfSha, folder: rel, file: pdfName, warnings: g.warnings};
    });
  });

  // Every skill term the JD names, ranked the way the generator ranks them. "proven" = a fact in facts.json backs it,
  // so it can be placed truthfully; an unproven term is shown but can't be put on the resume.
  const keywordData = (jobId: string) => {
    job(jobId);
    const {rankTerms, split} = requireCjs(join(CHECKS, 'jd_terms.js')), {skillsIn, KNOWN_GAPS} = requireCjs(join(RULES, 'skill_dict.js'));
    const facts = kbJson('facts.json'), cat = kbJson('skill_categories.json');
    const {weight, ranked} = rankTerms(readFileSync(jdFileOf(store, jobId, data), 'utf8')), {gaps} = split(ranked, facts);
    const d = latest(jobId, 'resume_drafted'), file = d && join(ROOT, d.dir, MAIN);
    const onPage: Set<string> = file && existsSync(file) ? skillsIn(readFileSync(file, 'utf8').replace(/\\[a-zA-Z]+/g, ' ').replace(/[{}]/g, ' ')) : new Set();
    const picked = new Set(keywordsOf(store, jobId));
    // The facts an unproven term can be added to ("I've used it, here"), named by where they happened.
    const where = (role: string) => role.startsWith('project:') ? `Project: ${facts.projects[role.slice(8)]?.name || role.slice(8)}` : `${facts.roles[role]?.employer || role} · ${facts.roles[role] ? roleTitle(facts.roles[role]) : ''}`;
    const factList = facts.facts.map((f: any) => ({id: f.id, where: where(f.role), how: String(f.how).slice(0, 110)}));
    return {hasDraft: !!d, facts: factList, mode: resumeMode(store, jobId), other: otherTerms(readFileSync(jdFileOf(store, jobId, data), 'utf8'), skillsIn),
      terms: ranked.map((t: string) => ({term: t, name: cat.display?.[t] || t, weight: weight[t], proven: !gaps.includes(t), domain: (cat.never || []).includes(t), picked: picked.has(t), inDraft: onPage.has(t), neverUsed: KNOWN_GAPS.has(t)}))};
  };
  app.get('/api/v1/jobs/:id/keywords', async req => keywordData((req.params as any).id));
  app.post('/api/v1/jobs/:id/draft/rewrite-bullet', {schema:{body:{type:'object', additionalProperties:false,
    required:['line','term'], properties:{line:{type:'string',maxLength:3000},term:{type:'string',maxLength:60}}}}}, async req => {
    const {line,term} = req.body as {line:string;term:string};
    const data = keywordData((req.params as any).id);
    const keyword = data.terms.find((x:any)=>x.term===term && x.proven && !x.neverUsed);
    const match = /^([ \t]*\\item[ \t]+)([^\r\n]+?)([ \t]*%\s*f:\s*([\w., -]+))$/.exec(line);
    if (!keyword || !match || /[\r\n]/.test(line)) return fail('Choose a proven job keyword and a tagged bullet.',422);
    const ids = match[4].split(',').map(x=>x.trim()).sort();
    const facts = kbJson('facts.json').facts as any[];
    const bound = ids.map(id=>facts.find(f=>f.id===id));
    if (bound.some(f=>!f) || !bound.some(f=>f.skills.includes(term)) || new Set(bound.map(f=>f.role)).size!==1)
      return fail('This bullet’s facts do not prove that skill. Choose another bullet.',422);
    // Build only from an approved line with the exact binding. Never carry an unverified edit into a suggestion.
    const choices = facts.flatMap(f=>(f.bullets || []).filter((b:any)=>
      (b.tag || f.id).split(',').map((x:string)=>x.trim()).sort().join()===ids.join()).map((b:any)=>String(b.text || b)));
    const {skillsIn} = requireCjs(join(RULES,'skill_dict.js'));
    const has = (s:string)=>skillsIn(s).has(term);
    const source = choices.find(s=>s===match[2]) || choices[0];
    if (!source) return fail('No approved wording for these facts.',422);
    const name = keyword.name.replace(/[%$&#_]/g,'\\$&');
    const text = choices.find(has) || source.replace(/\.?$/, ` (${name}).`);
    if (!has(text) || text===match[2]) return fail('Choose a different keyword. This one is already present or cannot be placed.',422);
    return {line:match[1]+text+match[3], facts:ids, restored:!choices.includes(match[2])};
  });
  app.put('/api/v1/jobs/:id/keywords', {schema: {body: {type: 'object', additionalProperties: false, required: ['must'], properties: {
    must: {type: 'array', maxItems: 40, items: {type: 'string', maxLength: 60}}, generate: {type: 'boolean'}}}}}, async req => {
    const jobId = (req.params as any).id, j = job(jobId), {must, generate} = req.body as {must: string[]; generate?: boolean};
    store.event(jobId, 'keywords_picked', {must: [...new Set(must)]});
    if (!generate) return {saved: must.length};
    if (aiBan(j.description)) fail('Employer restricts AI-assisted applications.', 422);
    return {saved: must.length, taskId: requestDraft(jobId, 'keywords')};
  });

  // A queued writer will read the latest inputs. A running writer may need one follow-up for different inputs.
  const openDraft = (jobId: string) => store.db.prepare(`SELECT id,state,input_key FROM tasks WHERE kind='tailor' AND entity_id=?
    AND state IN ('queued','running') ORDER BY state='queued' DESC LIMIT 1`).get(jobId) as {id: string; state: string; input_key: string} | undefined;
  const requestDraft = (jobId: string, reason: string, open = openDraft(jobId)) => {
    if (open?.state === 'queued') return open.id;
    const version = sha(JSON.stringify([writingRevision(store, jobId), resumeMode(store, jobId), keywordsOf(store, jobId)]));
    const key = `${reason}:${version}:`;
    return open?.input_key.startsWith(key) ? open.id : store.enqueue('tailor', jobId, key + Date.now());
  };

  // Resume mode: your default, and one job's choice (which writes a new draft in that mode).
  const modeBody = {schema: {body: {type: 'object', additionalProperties: false, required: ['mode'], properties: {mode: {enum: [...RESUME_MODES]}}}}};
  app.get('/api/v1/resume/mode', async () => ({mode: resumeMode(store)}));
  app.put('/api/v1/resume/mode', modeBody, async req => {
    store.db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('resume_mode', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify((req.body as any).mode));
    return {mode: resumeMode(store)};
  });
  app.put('/api/v1/jobs/:id/resume/mode', modeBody, async req => {
    const jobId = (req.params as any).id, j = job(jobId), mode = (req.body as any).mode;
    if (aiBan(j.description)) fail('Employer restricts AI-assisted applications.', 422);
    // A second press adds no second draft: one still waiting reads the mode when it starts, and one being written is
    // already this mode unless you just chose another.
    const open = openDraft(jobId);
    const same = resumeMode(store, jobId) === mode;
    if (open && same) return {mode, taskId: open.id};
    store.event(jobId, 'resume_mode', {mode});
    return {mode, taskId: requestDraft(jobId, `mode:${mode}`, open)};
  });
  // "I've used it, here" from the keywords tab: the term joins that work item's skills in its entry file
  // (data/kb/entries/), and facts.json is rebuilt.
  app.post('/api/v1/kb/skill', {schema: {body: {type: 'object', additionalProperties: false, required: ['term', 'factId'], properties: {
    term: {type: 'string', maxLength: 60}, factId: {type: 'string', maxLength: 80}, jobId: {type: 'string', maxLength: 64}}}}}, async req => {
    const {term, factId, jobId} = req.body as {term: string; factId: string; jobId?: string};
    addSkillToKb(term, factId);
    if (jobId && store.job(jobId)) store.event(jobId, 'kb_skill_added', {term, factId});
    return {ok: true, term, factId};
  });

  // Write a fresh draft (e.g. after facts.json changed); the current one is replaced when it finishes.
  // Is a draft being written for this job? The latest tailor task (queued, writing, failed) and when the current draft
  // was written, so the studio can show progress and load the new draft itself instead of asking you to reload.
  app.get('/api/v1/jobs/:id/draft-status', async req => {
    const jobId = (req.params as any).id; job(jobId);
    const t = store.db.prepare("SELECT state, created_at, last_error_json FROM tasks WHERE kind='tailor' AND entity_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as any;
    const d = latest(jobId, 'resume_drafted');
    const state = !t ? 'idle' : t.state === 'queued' ? 'queued' : t.state === 'running' ? 'writing' : t.state === 'failed' ? 'failed' : 'idle';
    return {state, since: t?.created_at ?? null, error: t?.last_error_json ? JSON.parse(t.last_error_json).message : null,
      draftedAt: d?.at ?? null, texSha256: d?.texSha256 ?? null, ok: d ? draftFilesPresent(d.dir) && !!d.ok : null};
  });
  app.post('/api/v1/jobs/:id/draft/regenerate', async req => {
    const jobId = (req.params as any).id;
    if (job(jobId).userState === 'dismissed') fail('Restore this skipped job before preparing a new draft.', 409);
    if (aiBan(job(jobId).description)) fail('Employer restricts AI-assisted applications.', 422);
    return {taskId: requestDraft(jobId, 'regenerate')};
  });

  // ?prev=1: the draft before the current one, when it was written in another mode (to compare them side by side).
  app.get('/api/v1/jobs/:id/draft.pdf', async (req, reply) => {
    const jobId = job((req.params as any).id).id;
    const {checked: token} = req.query as {checked?: string};
    if (token) return reply.type('application/pdf').header('cache-control', 'no-store').send(freshCheck(token, jobId).pdf);
    const d = ((req.query as any).prev ? previousDraft(jobId) : latest(jobId, 'resume_drafted')) || fail('No draft yet.', 404);
    let pdf: Buffer;
    try { pdf = readFileSync(join(ROOT, d.dir, 'main.pdf')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') fail('Draft PDF is no longer available. Prepare a new draft.', 404); throw e; }
    return reply.type('application/pdf').header('cache-control', 'no-store').send(pdf);
  });

  app.get('/api/v1/jobs/:id/linked/:sha/resume.pdf', async (req, reply) => {
    const {id, sha: expected} = req.params as {id: string; sha: string};
    if (!/^[0-9a-f]{64}$/.test(expected) || linkedOf(id)?.pdf_sha256 !== expected) fail('Linked resume changed. Refresh before filling.', 409);
    return reply.type('application/pdf').header('cache-control', 'no-store').send(readFileSync(join(artifacts, expected, 'resume.pdf')));
  });

  app.get('/api/v1/artifacts/:sha/resume.pdf', async (req, reply) => {
    const s = (req.params as any).sha; if (!/^[0-9a-f]{64}$/.test(s)) fail('Bad hash.');
    return reply.type('application/pdf').send(readFileSync(join(artifacts, s, 'resume.pdf')));
  });

}

// First_Last for the uploaded file name: your answers if you've saved them, else the resume header's name.
export function resumeName(store: Store) {
  const a = (k: string) => (store.db.prepare('SELECT answer_text FROM profile_answers WHERE question_key=?').get(k) as any)?.answer_text;
  const name = kbJson('profile.json').name || {}, full = String(name.full || '').trim().split(/\s+/);
  const cap = (w = '') => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  return [a('first name') || cap(name.first || full[0]), a('last name') || cap(name.last || full[full.length - 1])].filter(Boolean).join('_').replace(/\W+/g, '_') || 'Resume';
}
