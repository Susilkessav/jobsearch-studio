import {tableRevision} from './db-revision.ts';
import {inboxSections, stagesOf} from './stage.ts';
// Step 7: know the form before you open the page. For Greenhouse jobs (job boards, company pages with gh_jid,
// embeds) the public Job Board API returns every question with the page's field ids, types, required flags and
// options; its education lists (schools, degrees, disciplines) are public too. The dashboard answers the whole
// form here, you review it in the studio next to the resume, and the extension applies the approved sheet by id.
import type {FastifyInstance} from 'fastify';
import {careerOf} from './classify.ts';
import {inYourPlaces, type Store} from './store.ts';
import {labelled} from './model-queue.ts';
import {atsIdentity, greenhouseIdentity, safeFetch} from './fetch.ts';
import {FIELD_ID_MAX, FIELD_LABEL_MAX, silentLabel, allowConflict, answerLimit, approvalKey, isWritten, OPINION, optIn, OPINION_NOTE, jobAnswerHeld, jobAnswers, modelMay, OLD_ANSWER, norm, pickOption, placeQuestions, PREVIOUS, resolve, sensitiveQuestion, slotOf, suggest, unbackedClaims, unlabeledMention, type Field, type Resolved} from './answers.ts';
import {hash, id} from './db.ts';
import {readFileSync} from 'node:fs';
import {aiBan, documentFor, kbJson, resumesToApprove, writingRevision} from './studio.ts';
import {pipelineTab} from './pipeline.ts';
import {applyUrl} from './stage.ts';
import {NO_WORKDAY, WORKDAY_HOST, openCareerPage} from './careers-browser.ts';
import {checkSite} from './poll.ts';
import {approvedCover} from './cover.ts';
import {accountKey} from './accounts.ts';
import {announce} from './live.ts';

const GH = 'https://boards-api.greenhouse.io/v1/boards';
type Fail = Error & {statusCode?: number};
const fail = (msg: string, statusCode = 400): never => { const e: Fail = new Error(msg); e.statusCode = statusCode; throw e; };
const text = (s: string) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const human = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()); // VeteranStatus -> Veteran Status
export type FormField = Field & {section: 'question' | 'education' | 'eeo' | 'location'; search?: 'school' | 'discipline'};
const formRevision = (s: {board: string; ghId: string; fields: FormField[]; education: unknown}) => hash(JSON.stringify([s.board, s.ghId, s.fields, s.education]));
type Fetcher = (url: string) => Promise<any>;
// Ashby's application form, read the way its own job page reads it: one public request any visitor's browser makes.
// Only the form is asked for; nothing about you is sent.
type Poster = (url: string, body: unknown) => Promise<any>;
const ASHBY = 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting';
const ASHBY_QUERY = 'query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { id applicationForm { sections { isHidden fieldEntries { ... on FormFieldEntry { id field isRequired isHidden } } } } } }';
const postJson: Poster = async (url, body) => JSON.parse((await safeFetch(url, undefined, undefined,
  {'apollographql-client-name': 'frontend_non_user'}, JSON.stringify(body))).body);
// Ashby's fields as the answer sheet's: the id is the field's path, which is also its id on the page.
export function ashbyFields(posting: any): Field[] {
  const out: Field[] = [];
  for (const s of posting?.applicationForm?.sections || []) if (!s.isHidden) for (const e of s.fieldEntries || []) {
    const f = e?.field; if (!f?.path || e.isHidden) continue;
    const options = (f.selectableValues || []).map((v: any) => text(String(v.label ?? v.value ?? ''))).filter(Boolean);
    const type = ({LongText: 'textarea', File: 'file', Boolean: 'select', ValueSelect: 'select', MultiValueSelect: 'multiselect'} as Record<string, string>)[f.type] || 'text';
    out.push({id: f.path, label: text(String(f.title || f.path)), type, required: !!e.isRequired, ...(options.length ? {options} : f.type === 'Boolean' ? {options: ['Yes', 'No']} : {})});
  }
  return out;
}
// The job's application is on the employer's form when the resolver found one for an ad (employer_link: CVS's
// Workday, one employer's Ashby…), else on the job's own link (every LinkedIn ad's form went unread).
const employerLink = (store: Store, jobId: string) => { const u = applyUrl(store, jobId); return u && u !== store.job(jobId)?.url ? u : null; };
const ashbyOf = (store: Store, jobId: string) => {
  const r = store.db.prepare('SELECT normalized_json n FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(jobId) as any;
  const e = employerLink(store, jobId), a = e ? atsIdentity(e) : r && JSON.parse(r.n).url ? atsIdentity(JSON.parse(r.n).url) : null; return a?.ats === 'ashby' ? a : null;
};
const getJson: Fetcher = async url => JSON.parse((await safeFetch(url)).body);

export function ghOf(store: Store, jobId: string) {
  const r = store.db.prepare('SELECT normalized_json n FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(jobId) as any;
  if (!r) return null; const n = JSON.parse(r.n), e = employerLink(store, jobId);
  if (e) return greenhouseIdentity(e) as {board: string; id: string} | null;
  return (n.provider?.board && n.provider?.id && !n.provider.ats ? n.provider : null) || (n.url ? greenhouseIdentity(n.url) : null) as {board: string; id: string} | null;
}

// The resume upload on any site: Greenhouse "resume", Ashby "_systemfield_resume", Lever "resume-upload-input" (the
// filler's own list), or a file field labelled Resume / CV / Resume/CV on any other form. The linked resume fills it.
export const isResumeUpload = (id: string, label: string) =>
  ['resume', '_systemfield_resume', 'resume-upload-input'].includes(id) || /^\s*((upload|attach|submit|add)\s+)?(your\s+|a\s+)?(resume|cv|curriculum vitae)(\s*(\/|or|&)\s*(cv|resume))?(\s+here)?\s*\*?\s*$/i.test(label);

// Any other site (universal filling, step 4): the form as the extension's own scan reads it, from the job's page in a
// hidden browser, or from your last Fill there (pageSchema). Reading only: nothing is typed or pressed; a "Apply" link on
// the same site is followed by its address, never clicked. A site that blocks it falls back to your next Fill.
export type PageScan = (url: string) => Promise<{url: string; fields: any[]} | null>;
// Never Workday (careers-browser.ts): its questions are behind its sign-in anyway, and Fill reads them on the page.
export const scanInBrowser: PageScan = async url => {
  if (WORKDAY_HOST.test(new URL(url).hostname)) return null;
  checkSite(new URL(url).hostname);
  const {chromium} = await import('playwright'), browser = await chromium.launch({args: NO_WORKDAY});
  try {
    const page = await browser.newPage(), filler = readFileSync('extension/filler.js', 'utf8');
    // "load", then 2 s for scripts that build the form; captcha and analytics keep the network busy, so never "networkidle".
    const open = async (u: string) => { await openCareerPage(page, u, 'load'); await page.waitForTimeout(2000); };
    const scan = async () => { await page.addScriptTag({content: filler}).catch(() => null); return (await page.evaluate(() => (globalThis as any).studioScan?.()).catch(() => null))?.fields || []; };
    await open(url);
    let fields = await scan();
    if (!fields.length) {
      const apply = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => ({t: (a as HTMLElement).innerText.trim(), h: (a as HTMLAnchorElement).href}))
        .find(a => /^(apply( now| for this (job|position|role))?|i'?m interested)$/i.test(a.t.replace(/[’]/g, "'")) && new URL(a.h).host === location.host)?.h); // SmartRecruiters says "I'm interested"
      if (apply) { await open(apply); fields = await scan(); }
    }
    return fields.length ? {url: page.url(), fields} : null;
  } finally { await browser.close(); }
};
export function pageSchema(url: string, fields: any[]) {
  const u = new URL(url);
  return {ats: 'page', board: u.host, ghId: u.pathname, url: u.origin + u.pathname, fetchedAt: Date.now(), education: null,
    fields: fields.filter(f => f?.id && f?.label && !f.pageOnly).map(f => ({id: String(f.id), label: String(f.label), type: f.type || 'text', required: !!f.required,
      ...(f.options?.length ? {options: f.options.slice(0, 200)} : {}), ...(f.maxLength ? {maxLength: f.maxLength} : {}), section: 'question' as const}))};
}

// The Greenhouse form, normalized to the fields the page renders (ids match the DOM: first_name, question_123, school--0 …).
export async function fetchForm(store: Store, jobId: string, get: Fetcher = getJson, post: Poster = postJson, scanPage: PageScan = scanInBrowser) {
  const gh = ghOf(store, jobId);
  if (!gh) {
    const a = ashbyOf(store, jobId);
    if (!a) {
      const url = applyUrl(store, jobId); if (!url || !/^https:/.test(url)) return null;
      const r = await scanPage(url).catch(() => null); if (!r?.fields.length) return null;
      const schema = pageSchema(r.url, r.fields); if (!schema.fields.length) return null;
      store.event(jobId, 'form_schema', schema); return schema;
    }
    const r = await post(ASHBY, {operationName: 'ApiJobPosting', variables: {organizationHostedJobsPageName: a.board, jobPostingId: a.id}, query: ASHBY_QUERY});
    const fields = ashbyFields(r?.data?.jobPosting).map(f => ({...f, section: 'question' as const}));
    if (!fields.length) fail('Ashby returned no application form for this posting (it may be closed).', 502);
    const schema = {ats: 'ashby', board: a.board, ashbyId: a.id, fetchedAt: Date.now(), fields};
    store.event(jobId, 'form_schema', schema);
    return schema;
  }
  const r = await get(`${GH}/${gh.board}/jobs/${gh.id}?questions=true`);
  const fields: FormField[] = [];
  for (const q of r.questions || []) for (const f of q.fields || []) {
    if (f.type === 'input_hidden') continue;
    // "Resume/CV" offers a file OR pasted text (resume_text); the file is the answer, so the text box is not a question.
    if ((q.fields || []).some((x: any) => x.type === 'input_file') && f.type !== 'input_file') continue;
    const type = ({input_text: 'text', textarea: 'textarea', input_file: 'file', multi_value_single_select: 'select', multi_value_multi_select: 'multiselect', boolean: 'select'} as any)[f.type] || 'text';
    const options = (f.values || []).map((v: any) => text(v.label)).filter(Boolean);
    const rawLimit = f.max_length ?? q.max_length;
    const maxLength = typeof rawLimit === 'number' && Number.isSafeInteger(rawLimit) && rawLimit >= 0 ? rawLimit : undefined;
    fields.push({id: String(f.name).replace(/\[\]$/, ''), label: text(q.label), type, required: !!q.required, section: 'question',
      ...(maxLength === undefined ? {} : {maxLength}), ...(options.length ? {options} : f.type === 'boolean' ? {options: ['Yes', 'No']} : {})});
  }
  for (const q of r.location_questions || []) for (const f of q.fields || []) if (f.type !== 'input_hidden') fields.push({id: f.name, label: 'Location (City)', type: 'text', required: !!q.required, section: 'location'});
  if (r.education && !/hidden/.test(String(r.education))) {
    const req = /required/.test(String(r.education));
    const degrees = ((await get(`${GH}/${gh.board}/education/degrees`).catch(() => ({items: []}))).items || []).map((i: any) => i.text);
    fields.push({id: 'school--0', label: 'School', type: 'select', required: req, section: 'education', search: 'school'},
      {id: 'degree--0', label: 'Degree', type: 'select', required: req, section: 'education', options: degrees},
      {id: 'discipline--0', label: 'Discipline', type: 'select', required: req, section: 'education', search: 'discipline'},
      {id: 'start-year--0', label: 'Start date year', type: 'text', required: false, section: 'education'},
      {id: 'end-year--0', label: 'End date year', type: 'text', required: false, section: 'education'});
  }
  for (const c of r.compliance || []) for (const q of c.questions || []) for (const f of q.fields || [])
    fields.push({id: f.name, label: human(text(q.label)), type: 'select', required: !!q.required, section: 'eeo', options: (f.values || []).map((v: any) => text(v.label))});
  const schema = {board: gh.board, ghId: gh.id, fetchedAt: Date.now(), education: r.education || null, fields};
  store.event(jobId, 'form_schema', schema);
  return schema;
}

// Greenhouse's public school and discipline lists: exact name, or the real options nearest to yours.
async function educationOptions(board: string, kind: 'school' | 'discipline', value: string, get: Fetcher) {
  const terms = [...new Set(norm(value).split(' ').filter(w => w.length >= 4 && !['university', 'college', 'institute', 'school'].includes(w)))];
  const seen = new Set<string>();
  for (const t of terms.length ? terms : [norm(value)]) {
    const d = await get(`${GH}/${board}/education/${kind === 'school' ? 'schools' : 'disciplines'}?term=${encodeURIComponent(t)}`).catch(() => ({items: []}));
    for (const i of d.items || []) seen.add(i.text);
  }
  return [...seen];
}

// An optional written question the sheet leaves blank: drafted for you all the same, shown for your OK,
// but never on Today's list or holding up an application, since leaving it blank is fine.
const optionalWritten = (r: Resolved) => r.status === 'skip' && !!r.written && !r.required && !r.sensitive && !r.eeo && r.source !== 'answer';
// cached: use the form as last read, however old, and return nothing when it was never read (no request is made).
export async function buildSheet(store: Store, jobId: string, opts: {get?: Fetcher; post?: Poster; scanPage?: PageScan; refresh?: boolean; cached?: boolean} = {}) {
  const get = opts.get || getJson;
  const job = store.job(jobId) || fail('Job not found.', 404);
  const last = store.db.prepare("SELECT details_json, created_at FROM job_events WHERE job_id=? AND kind='form_schema' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as any;
  let schema = last && JSON.parse(last.details_json);
  if (!opts.cached && (!schema || opts.refresh || Date.now() - last.created_at > 86400000)) schema = (await fetchForm(store, jobId, get, opts.post, opts.scanPage).catch(e => schema || fail(`Couldn't read this job's form: ${e.message}`, 502))) || schema; // a site read only by your Fill keeps that reading
  if (!schema) return null; // not a Greenhouse job: the extension falls back to scanning the page
  // Greenhouse "Add another": your previous degree as a second entry (the extension adds it on the page).
  const prevEdu = kbJson('profile.json').education.previous;
  const fields: FormField[] = schema.fields.concat(prevEdu ? schema.fields.filter((f: FormField) => f.section === 'education' && f.id.endsWith('--0'))
    .map((f: FormField) => ({...f, id: f.id.replace(/--0$/, '--1'), label: f.label + PREVIOUS, required: false})) : []);
  const rows: (Resolved & {section: string})[] = resolve(store, fields, {company: (job as any).company, location: (job as any).location}).map((r, i) => ({...r, section: fields[i].section}));

  // Answers you gave for this job win over everything else.
  const mine = new Map(jobAnswers(store, jobId).map(a => [a.field_id, a]));
  for (const r of rows) {
    const f = fields.find(x => x.id === r.id)!;
    // A school or discipline you typed still has to be in Greenhouse's list (checked below), or the page can't pick it.
    if (mine.has(r.id) && norm(mine.get(r.id)!.label) === norm(r.label)) {
      const value = mine.get(r.id)!.value;
      const over = r.maxLength !== undefined && value.length > r.maxLength;
      const held = over ? null : jobAnswerHeld(store, jobId, r, value);
      // Held: shown with its reason, for you to change or OK for this job only.
      if (held) { Object.assign(r, {value: null, source: null, status: 'ask', note: held.note, ...(held.canOk ? {held: value} : {})}); continue; }
      // Another answer that still counts (standing, saved, your facts) isn't replaced by one for the old posting.
      if (mine.get(r.id)!.old) { if (r.status !== 'fill') Object.assign(r, {value: over ? null : value, source: over ? null : 'answer', status: over ? 'ask' : 'confirm', note: OLD_ANSWER}); continue; }
      Object.assign(r, {value, source:'answer', status:over?'ask':'fill', note:over?`Shorten your saved answer to ${r.maxLength} characters.`:undefined});
      if (!f.search) continue;
    }
    if (f.type === 'file') { const resume = isResumeUpload(r.id, f.label), letter = /cover letter/i.test(f.label), mineLetter = letter && approvedCover(store, jobId), doc = resume || mineLetter ? null : documentFor(f.label);
      Object.assign(r, resume ? {value: 'Linked resume PDF', source: 'kb', status: 'fill', note: 'Attached from the resume you approved'}
        : mineLetter ? {value: mineLetter.file, source: 'kb', status: 'fill', note: 'Your approved cover letter for this job'}
        : letter && !doc ? {value: null, source: null, status: f.required ? 'ask' : 'skip', note: 'Write and approve one on the Cover letter tab, and Fill attaches it'}
        : doc ? {value: `${doc}.pdf`, source: 'kb', status: 'fill', note: `Attached from data/documents/${doc}.pdf`}
        : {value: null, source: null, status: f.required ? 'ask' : 'skip', note: f.required ? `Put the PDF in data/documents/ named for it (e.g. ${f.label.toLowerCase().match(/[a-z]+/g)?.slice(0, 3).join('-') || 'document'}.pdf), or attach it on the page` : 'Optional file; skipped'}); continue; }
    if (f.search && (r.value || r.status === 'ask')) {
      const want = r.source === 'answer' && r.value ? r.value : (r.value || '');
      let options = want ? await educationOptions(schema.board, f.search, want, get) : [];
      if (f.search === 'discipline') { // also offer the related disciplines your KB lists, so the real choices are all there
        const edu = kbJson('profile.json').education, near = (r.id.endsWith('--1') ? edu.previous : edu.latest)?.disciplineNearest || [];
        for (const n of near) if (!options.includes(n)) options.push(...(await educationOptions(schema.board, 'discipline', n, get)).filter(o => norm(o) === norm(n)));
      }
      const exact = options.find(o => norm(o) === norm(want));
      if (exact) Object.assign(r, {value: exact, status: 'fill', options, note: r.source === 'answer' ? undefined : `Matches Greenhouse's list`});
      else Object.assign(r, {value: null, source: null, status: 'ask', options, note: want ? (r.id.endsWith('--1') && f.search === 'school' && !options.length ? `Greenhouse's list has no "${want}". Leave it blank and Fill won't add a second education entry.` : `Greenhouse has no "${want}". Choose the closest real option; it's asked once and remembered.`) : undefined});
      continue;
    }
    // Optional questions the KB can't answer are skipped, not asked (EEO stays yours: voluntary, Decline offered).
    if ((r.status === 'ask' || (r.status === 'confirm' && !r.sensitive)) && !f.required && !r.eeo) Object.assign(r, {status: 'skip', value: null, note: 'Optional; left blank'});
  }
  // Model drafts made earlier for this job (Suggest, or the studio on opening the form), for questions still open.
  const drafts = new Map<string, any>(), tried = new Set<string>();
  // Only drafts since you last asked for fresh ones (Suggest from my KB).
  const reset = (store.db.prepare("SELECT max(rowid) r FROM job_events WHERE job_id=? AND kind='answer_drafts_reset'").get(jobId) as any)?.r || 0;
  const revision = writingRevision(store, jobId), formHash = formRevision(schema);
  if (!aiBan(job.description)) for (const e of store.db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='answer_drafts' AND rowid>? ORDER BY created_at, rowid").all(jobId, reset) as any[]) {
    const d = JSON.parse(e.d);
    if ((d.writingRevision && d.writingRevision !== revision) || (d.formRevision && d.formRevision !== formHash)) continue;
    for (const x of d.drafts || []) drafts.set(x.id, x);
    for (const t of d.tried || []) tried.add(t);
  }
  for (const r of rows) {
    if (isWritten(r.label, r.type || 'text', r.options) && r.type !== 'file') r.written = true;
    if (tried.has(r.id)) r.drafted = true;
    const d = drafts.get(r.id);
    // A draft kept from before the model was barred from that kind of question is dropped (modelMay, answers.ts).
    // So is one naming volunteer work without saying so, or claiming work no fact of yours backs.
    const kept = d && modelMay(r) && !unlabeledMention(String(d.value)) && (r.options?.length || !unbackedClaims(String(d.value), job.description).length);
    if (kept && (r.status === 'ask' || optionalWritten(r)) && r.source !== 'answer' && norm(d.label) === norm(r.label) && (r.maxLength===undefined || String(d.value).length<=r.maxLength))
      Object.assign(r, {value: d.value, source: 'model', status: 'confirm', evidence: d.evidence, claimIds: d.claimIds, note: d.note});
  }
  const required = rows.filter(r => r.required), ready = required.filter(r => r.status === 'fill');
  return {board: schema.board, source: (schema.ats || 'greenhouse') as string, fetchedAt: schema.fetchedAt, formRevision: formHash, rows:rows.map(r=>({...r,baseValue:mine.get(r.id)?.value??null})), counts: {fields: rows.length, filled: rows.filter(r => r.status === 'fill').length, required: required.length, requiredReady: ready.length,
    open: rows.filter(r => r.status === 'ask' || r.status === 'confirm').length}, ready: ready.length === required.length};
}

// Save answers from the studio or the side panel. A question with a known meaning (school, sponsorship, …) is
// remembered for every form; a company-specific one ("first location preference") only for this job.
export function saveAnswers(store: Store, jobId: string, answers: {id: string; label: string; value: string; baseValue?:string|null}[]) {
  const now = Date.now();
  const job = store.db.prepare(`INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(job_id,field_id) DO UPDATE SET label=excluded.label, value=excluded.value, updated_at=excluded.updated_at`);
  const global = store.db.prepare(`INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,?)
    ON CONFLICT(question_key) DO UPDATE SET answer_text=excluded.answer_text, question_text=excluded.question_text, source='user', confirmed=1, updated_at=excluded.updated_at`);
  let remembered = 0, saved = 0;
  const latest = store.db.prepare("SELECT details_json FROM job_events WHERE job_id=? AND kind='form_schema' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(jobId) as {details_json:string}|undefined;
  const fields: FormField[] = latest ? JSON.parse(latest.details_json).fields : [];
  store.db.transaction(() => { for (const a of answers) {
    if (sensitiveQuestion(a)?.slot === 'signature') continue; // signed on the page each time, so never kept
    saved++;
    const prior=store.db.prepare('SELECT value FROM job_answers WHERE job_id=? AND field_id=?').get(jobId,a.id) as {value:string}|undefined;
    if(a.baseValue!==undefined && (prior?.value??null)!==a.baseValue)fail('An answer changed in another session. Reload before saving; no answers were changed.',409);
    if (!a.value.trim()) { store.db.prepare('DELETE FROM job_answers WHERE job_id=? AND field_id=?').run(jobId, a.id); continue; }
    const field = fields.find(field=>field.id===a.id) || {label:a.label};
    const limit = answerLimit(field);
    if (limit !== undefined && a.value.trim().length > limit) fail(`“${field.label}” allows up to ${limit} characters. Shorten the answer before saving.`,422);
    job.run(jobId, a.id, a.label, a.value.trim(), now);
    const slot = slotOf(a.label, a.id);
    if ((slot && !slot.perJob || !slot && OPINION.test(a.label)) && !optIn(a.label)) { global.run(id(), norm(a.label), a.label, a.value.trim(), now); remembered++; }
  } })();
  return {saved, remembered};
}

// ---- Fill replay: today's answer logic over every form read (Greenhouse and Ashby), nothing fetched. For each form:
// are its required questions answered, and if not, what kind is left:
//   once  a question with a known meaning: answered once (Needs you), then reused on every form
//   tick  a consent or acknowledgement box: always yours to tick on the page (Studio never ticks one)
//   form  a question about this one employer, or a written answer: asked per form
type Kind = 'once' | 'tick' | 'form';
const TICK = /privacy (statement|notice|policy)|acknowledg|consent|i (agree|accept|certify|confirm)|terms (of|and)|attest/;
export const kindOf = (r: {label: string; slot: string | null}): Kind => TICK.test(norm(r.label)) ? 'tick' : r.slot && r.slot !== 'referral' ? 'once' : 'form';
// Each form also has every row with its value, in memory only: callers must never print, log or store a value.
export async function fillReplay(store: Store) {
  const ids = (store.db.prepare("SELECT DISTINCT job_id FROM job_events WHERE kind='form_schema'").all() as {job_id: string}[]).map(r => r.job_id);
  const forms: {jobId: string; company: string; source: string; open: {label: string; status: string; sensitive: boolean; kind: Kind}[];
    rows: {id: string; label: string; slot: string | null; value: string | null; source: string | null; status: string; required: boolean; sensitive: boolean}[]}[] = [];
  for (const jobId of ids) {
    const sheet = await buildSheet(store, jobId, {cached: true}).catch(() => null);
    if (!sheet?.rows) continue;
    forms.push({jobId, company: store.job(jobId)?.company || '?', source: sheet.source,
      open: sheet.rows.filter(r => r.required && r.status !== 'fill').map(r => ({label: r.label, status: r.status, sensitive: r.sensitive, kind: kindOf(r)})),
      rows: sheet.rows.map(r => ({id: r.id, label: r.label, slot: r.slot, value: r.value, source: r.source, status: r.status, required: !!r.required, sensitive: r.sensitive}))});
  }
  const top = new Map<string, {n: number; kind: Kind}>();
  for (const f of forms) for (const o of f.open) { const k = norm(o.label).slice(0, 70); top.set(k, {n: (top.get(k)?.n || 0) + 1, kind: o.kind}); }
  return {forms, complete: forms.filter(f => !f.open.length).length, afterOnce: forms.filter(f => f.open.every(o => o.kind === 'once')).length,
    afterOnceAndTicks: forms.filter(f => f.open.every(o => o.kind !== 'form')).length,
    reusable: new Set(forms.flatMap(f => f.open.filter(o => o.kind === 'once').map(o => norm(o.label)))).size,
    top: [...top].sort((a, b) => b[1].n - a[1].n).map(([label, v]) => ({label, ...v}))};
}

// What each field must hold: `form` is the job id or company, `field` its id or wording, `value` null when it must be
// left for you. Only what would be filled without asking counts as an answer; a suggestion is a blank until you OK it.
// Values are compared exactly (extra spaces aside) and never returned. No label never counts as right.
export type Expected = {form: string; field: string; value: string | null};
export function scoreReplay(r: Awaited<ReturnType<typeof fillReplay>>, expected: Expected[]) {
  type Miss = {form: string; field: string; label: string; sensitive: boolean; source: string | null};
  const wrong: Miss[] = [], falseAbstentions: Miss[] = [], seen = new Set<Expected>(), tidy = (v: string) => v.trim().replace(/\s+/g, ' ');
  let right = 0, rightlyBlank = 0, unlabelled = 0;
  for (const f of r.forms) for (const row of f.rows) {
    const mine = expected.filter(x => x.form === f.jobId || x.form === f.company);
    const e = mine.find(x => x.field === row.id) || mine.find(x => norm(x.field) === norm(row.label));
    if (!e) { unlabelled++; continue; }
    seen.add(e);
    const filled = row.status === 'fill' && row.value ? tidy(row.value) : null, miss = {form: f.company, field: row.id, label: row.label, sensitive: row.sensitive, source: row.source};
    if (filled === null) { if (e.value === null) rightlyBlank++; else falseAbstentions.push(miss); }
    else if (e.value !== null && filled === tidy(e.value)) right++; else wrong.push(miss);
  }
  return {wrong, falseAbstentions, right, rightlyBlank, unlabelled, missing: expected.filter(e => !seen.has(e)).map(e => `${e.form}: ${e.field}`)};
}

// ---- Needs you: every question still open on the applications in the Auto-apply queue, one entry per meaning, so a
// question ten forms ask is answered once. A Greenhouse form gives real questions (from its answer sheet); a form
// read from the page gives the notes its last Fill left ("choose your location on the page"), which are answered there.
type Need = {written?: boolean; key: string; label: string; sensitive: boolean; eeo: boolean; page: boolean; type?: string; options?: string[]; value: string | null; source: string | null;
  note?: string; evidence?: string; maxLength?: number; jobs: {jobId: string; company: string; title: string; url: string | null; fieldId: string | null; label: string; options?: string[]}[]};
// A job's open rows change only when one of these does, so the sheet (which may ask Greenhouse for its lists) is not
// rebuilt on every reload of Today.
const answerRevision = tableRevision('studio_answer_revision', ['job_answers', 'profile_answers', 'auto_answers']);
// Your saved answers as a stamp that means the same after a restart (answerRevision restarts from 0 with each connection,
// so a saved row could have matched by chance). Worked out again only when answerRevision moves.
const answersMarks = new WeakMap<object, {rev: string; mark: string}>();
function answersStamp(db: Store['db']) {
  const rev = answerRevision(db), had = answersMarks.get(db); if (had?.rev === rev) return had.mark;
  const mark = JSON.stringify(db.prepare(`SELECT
    (SELECT count(*) || ':' || coalesce(max(updated_at), 0) || ':' || total(length(value) + length(label)) FROM job_answers),
    (SELECT count(*) || ':' || coalesce(max(updated_at), 0) || ':' || total(length(answer_text)) FROM profile_answers),
    (SELECT count(*) || ':' || coalesce(max(approved_at), 0) || ':' || total(length(answer_text)) FROM auto_answers)`).raw().get());
  answersMarks.set(db, {rev, mark}); return mark;
}
// The answer rules themselves: a change to them (a new plain wording) left Needs you showing the old open
// questions from needs_cache, even after a restart, until each job's own answers changed.
const RULES = hash(['answers.ts', 'wordings.ts'].map(f => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')).join('\0'));
const needsCaches = new WeakMap<object, Map<string, {stamp: string; jobStamp: string; rows: any[]}>>();
// A job's open questions. `stale` (Needs you's list): when only your answers changed since they were worked out,
// the last rows are returned at once and `onStale` hears the job, to be rebuilt in the background; a job whose own events
// or writing changed (an answer saved on it, a new form) is always rebuilt first.
export async function openRows(store: Store, jobId: string, get?: Fetcher, stale?: {onStale: (jobId: string) => void}) {
  const db = store.db, one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as {v: unknown}).v;
  // The job's own answers are part of it: an answer saved on this job rebuilds it at once (only global answers, like a
  // standing approval, wait for the background rebuild).
  const jobStamp = JSON.stringify([one('SELECT max(rowid) v FROM job_events WHERE job_id=?', jobId), writingRevision(store, jobId),
    one("SELECT count(*) || ':' || coalesce(max(updated_at), 0) || ':' || total(length(value)) v FROM job_answers WHERE job_id=?", jobId)]);
  const stamp = JSON.stringify([jobStamp, answersStamp(db), RULES]);
  let cache = needsCaches.get(db);
  if (!cache) { cache = new Map(); needsCaches.set(db, cache); }
  let hit = cache.get(jobId);
  // After a restart the memory is empty: the saved rows serve while their stamp still matches (~16 s otherwise).
  if (!hit) {
    const kept = db.prepare('SELECT stamp, job_stamp, rows_json FROM needs_cache WHERE job_id=?').get(jobId) as {stamp: string; job_stamp: string; rows_json: string} | undefined;
    if (kept) { hit = {stamp: kept.stamp, jobStamp: kept.job_stamp, rows: JSON.parse(kept.rows_json)}; cache.set(jobId, hit); }
  }
  if (hit?.stamp === stamp) return hit.rows;
  if (stale && hit?.jobStamp === jobStamp) { stale.onStale(jobId); return hit.rows; }
  const sheet = await buildSheet(store, jobId, {get, cached: true}).catch(() => null);
  let rows: any[];
  if (sheet) rows = sheet.rows.filter(r => (r.status === 'ask' || r.status === 'confirm') && (r.required || (r.status === 'confirm' && !r.eeo && r.source !== 'model'))).map(r => r.slot === 'signature' ? {...r, page: true, fieldId: null} : {...r, fieldId: r.id}); // signed on the page
  else {
    const fill = db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='autofill' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as {d: string} | undefined;
    rows = ((fill ? JSON.parse(fill.d).open : null) || []).map((label: string) => ({label, page: true, fieldId: null, value: null, source: null}));
  }
  cache.set(jobId, {stamp, jobStamp, rows});
  db.prepare(`INSERT INTO needs_cache (job_id, stamp, job_stamp, rows_json) VALUES (?,?,?,?)
    ON CONFLICT(job_id) DO UPDATE SET stamp=excluded.stamp, job_stamp=excluded.job_stamp, rows_json=excluded.rows_json`).run(jobId, stamp, jobStamp, JSON.stringify(rows));
  return rows;
}
// The background rebuild of jobs whose rows were shown stale: one at a time, letting other work run between jobs, then
// the dashboard is told Needs you changed. One rebuild at a time; jobs heard meanwhile wait for the next.
const refreshing = new WeakMap<object, Set<string>>();
function refreshLater(store: Store, ids: Set<string>, get?: Fetcher) {
  if (!ids.size || refreshing.has(store.db)) return;
  refreshing.set(store.db, ids);
  void (async () => {
    try { for (const id of ids) { await new Promise(r => setImmediate(r)); await openRows(store, id, get).catch(() => null); } }
    finally { refreshing.delete(store.db); announce('needs'); }
  })();
}
// Every open job worth applying to: its latest fit check says APPLY, you haven't dismissed it, nothing was submitted.
// The answer sweep (docs/archive/STEADY-APPLYING.md phase 2) asks their questions once, before volume starts.
export const openPool = (store: Store) => {
  const stages = stagesOf(store);
  return (store.db.prepare(`SELECT e.job_id FROM job_events e JOIN jobs j ON j.id=e.job_id AND j.merged_into_id IS NULL
  LEFT JOIN job_user_state u ON u.job_id=e.job_id WHERE e.kind='triage' AND e.rowid=(SELECT max(rowid) FROM job_events WHERE job_id=e.job_id AND kind='triage')
  AND json_extract(e.details_json,'$.verdict') LIKE 'APPLY%' AND coalesce(u.state,'unread')<>'dismissed'
  AND NOT EXISTS (SELECT 1 FROM job_events s WHERE s.job_id=e.job_id AND s.kind='submitted')`).all() as {job_id: string}[]).map(r => r.job_id)
  .filter(id => { const j = store.job(id); return !!j && careerOf(j).status === 'target' && inYourPlaces(j) && !['not_listed', 'closed_confirmed'].includes(j.availability)
    && !['submitted', 'interviewing', 'offer', 'rejected', 'withdrawn', 'archived'].includes(stages.get(id)?.stage || 'discovered'); }); // strictly your countries
};
// Reading the pool's forms: one at a time in the background (each may open a page), so the sweep's list fills in as
// they arrive. Only jobs with no form read yet; a form already read is reused.
const sweep = {reading: false, done: 0, total: 0};
// queued: only applications waiting in Auto-apply (hourly, main.ts): 18 of 85 scheduled had never had their
// form read, so a question showed up only when the run stopped on it (27 of 52 runs–8).
export async function readPoolForms(store: Store, opts: {get?: Fetcher; scanPage?: PageScan; limit?: number; queued?: boolean} = {}) {
  if (sweep.reading) return sweep;
  sweep.reading = true; // claimed before the first await, so a second press doesn't start a second reader
  try {
    // Never a LinkedIn page or a job board (siteOf's "blocked"): Studio doesn't open those, here or anywhere.
    const {siteOf} = await import('./auto.ts');
    const pool = opts.queued ? (store.db.prepare("SELECT job_id FROM auto_apply WHERE state IN ('scheduled','waiting_resume','waiting_outreach')").all() as {job_id: string}[]).map(r => r.job_id) : openPool(store);
    const todo = pool.filter(id => !store.db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='form_schema'").get(id)
      && siteOf((store.job(id) as any)?.url).kind !== 'blocked').slice(0, opts.limit ?? 400);
    Object.assign(sweep, {done: 0, total: todo.length});
    for (const id of todo) {
      // The hourly read uses only the employers' form APIs, never a browser page (that stays for your Answer sweep).
      const scanPage = opts.queued ? opts.scanPage ?? (async () => null) : opts.scanPage;
      const err = await buildSheet(store, id, {get: opts.get, scanPage}).then(() => null, (e: Error) => e);
      sweep.done++;
      // A site saying slow down stops the hourly read until next time (AGENTS.md: a refusal is respected everywhere).
      if (opts.queued && err && /HTTP (429|503)/.test(err.message)) break;
    }
  } finally { sweep.reading = false; }
  return sweep;
}
export async function needs(store: Store, opts: {get?: Fetcher; all?: boolean} = {}) {
  const db = store.db, groups = new Map<string, Need>();
  const queued = (db.prepare("SELECT job_id FROM auto_apply WHERE state NOT IN ('removed','submitted')").all() as {job_id: string}[]).map(r => r.job_id);
  // all: the sweep's view, every open APPLY job too (only those whose form was read; the rest have nothing to ask yet).
  const ids = opts.all ? [...new Set([...queued, ...openPool(store).filter(id => db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='form_schema'").get(id))])] : queued;
  const stages = stagesOf(store, ids);
  const active = ids.map(id => store.job(id) as any).filter(j => j && j.userState !== 'dismissed' && !['not_listed', 'closed_confirmed'].includes(j.availability)
    && !['submitted', 'interviewing', 'offer', 'rejected', 'withdrawn', 'archived'].includes(stages.get(j.id)?.stage || 'discovered'));
  let toApprove: Set<string> | undefined, sections: ReturnType<typeof inboxSections> | undefined;
  const actionable = active.filter(j => careerOf(j).status === 'target'
    || pipelineTab(store, j.id, toApprove ??= resumesToApprove(store), sections ??= inboxSections(store)) !== 'held');
  const later = new Set<string>();
  for (const j of actionable) for (const r of await openRows(store, j.id, opts.get, {onStale: id => later.add(id)})) {
    const slot = r.page ? null : slotOf(r.label, r.fieldId);
    // The same wording is one entry (a sensitive question: the same meaning). Another wording of a question Studio
    // knows drops off by itself once one is answered, since that answer is remembered for every form. A question
    // about this one job (why this company) or a note from its page is its own.
    const key = r.page ? `page:${j.id}:${norm(r.label)}` : r.sensitive && silentLabel(r.label, r.slot) ? `job:${j.id}:${r.fieldId}`
      : r.sensitive ? approvalKey(r.label) : slot?.perJob ? `job:${j.id}:${norm(r.label)}` : norm(r.label);
    const g: Need = groups.get(key) || {key, written: !!r.written && modelMay(r) && !OPINION.test(r.label),
      label:r.label, sensitive:!!r.sensitive, eeo:!!r.eeo, page:!!r.page, type:r.type, options:r.options,
      value:null, source:null, note:r.note, evidence:r.evidence, maxLength:r.maxLength, jobs:[]};
    if (g.value == null && r.value != null) Object.assign(g, {value: r.value, source: r.source, evidence:r.evidence, note:r.note});
    g.jobs.push({jobId: j.id, company: j.company, title: j.title, url: j.url || null, fieldId: r.fieldId, label: r.label, options: r.options});
    groups.set(key, g);
  }
  // A site's sign-in that is stuck (wrong password, an email that never came) matters when a queued job is on that site.
  // A shared host's record is host/employer (accountKey); an older one has the bare host.
  const hosts = new Set(actionable.flatMap(j => { try { const u = new URL(j.url); return [u.host, accountKey(u.hostname, j.url)]; } catch { return []; } }));
  const accounts = (db.prepare("SELECT host, state, note FROM ats_accounts WHERE state IN ('needs_you','failed','waiting_email')").all() as {host: string; state: string; note: string | null}[]).filter(a => hosts.has(a.host));
  refreshLater(store, later, opts.get);
  return {questions: [...groups.values()].sort((a, b) => Number(a.page) - Number(b.page) || b.jobs.length - a.jobs.length), accounts, applications: active.length,
    ...(opts.all ? {sweep: {...sweep}} : {})};
}
// One answer for every application that asks it: saved on each as that form's matching option. A form with no
// matching option is left for you and named.
export async function answerNeed(store: Store, key: string, value: string, opts: {get?: Fetcher; all?: boolean} = {}) {
  const g = (await needs(store, opts)).questions.find(q => q.key === key) || fail('That question is no longer open. Reload the list.', 409);
  if (g.page) fail('This one is answered on the employer page.', 400);
  let saved = 0; const left: string[] = [];
  // A sweep job you haven't started gets 'answers_swept', which no list counts as activity: 'answers_saved' made 28
  // one employer jobs you never started show as applications in Pipeline.
  const queued = new Set((store.db.prepare("SELECT job_id FROM auto_apply WHERE state NOT IN ('removed','submitted')").all() as {job_id: string}[]).map(r => r.job_id));
  for (const x of g.jobs) {
    // Your answer as one of the form's own options is taken as is: a meaning Studio guessed from the wording never
    // overrules it (Snowflake's "you may redact … graduation" notice read as a graduation date, so "I Acknowledge"
    // matched nothing and was never saved).
    const v = x.options?.length ? x.options.find(o => norm(o) === norm(value)) ?? pickOption(value, x.options, (sensitiveQuestion({label: x.label, id: x.fieldId!, options: x.options}) || slotOf(x.label, x.fieldId!))?.slot) : value;
    if (!v) { left.push(`${x.company} · ${x.title}`); continue; }
    const r = saveAnswers(store, x.jobId, [{id: x.fieldId!, label: x.label, value: v}]); store.event(x.jobId, queued.has(x.jobId) ? 'answers_saved' : 'answers_swept', r); saved++;
  }
  await rerunAnswered(store, g.jobs.map(x => x.jobId), opts);
  return {saved, left};
}
// An application Auto-apply left only for questions is run again right away once none of them is open any more: after
// an answer in Needs you, or on the job's own Questions step. Whichever browser takes it (Studio's, or your
// Chrome's tab group) follows the usual routing (/auto/next). Before that, only Studio's browser re-ran them, so with
// Runs in set to your Chrome an answered application waited for you. Returns the jobs it started again.
export async function rerunAnswered(store: Store, jobIds: string[], opts: {get?: Fetcher} = {}) {
  const auto = await import('./auto.ts');
  const again: string[] = [];
  const row = store.db.prepare('SELECT state FROM auto_apply WHERE job_id=?');
  const stopped = (id: string) => (row.get(id) as {state: string} | undefined)?.state === 'left_for_you';
  // Saving one answer must not wait for the forms and education lists of every queued application.
  for (const id of new Set(jobIds)) {
    if (!stopped(id)) continue;
    if (!(await openRows(store, id, opts.get)).length && stopped(id) && auto.retryAuto(store, id)) again.push(id);
  }
  return again; // retryAuto still refuses a job that needs your own choice or has no proven posting
}
// Stopped only on questions, and answers were saved since: looked at again, at most once a day each (8 had stood
//, though the answers came later on other forms). One with nothing open is run again by the rule above.
export async function recheckStopped(store: Store, opts: {get?: Fetcher} = {}, now = Date.now()) {
  const {reasonsOf, ruleOf} = await import('./rules.ts');
  const rows = store.db.prepare(`SELECT job_id, reason FROM auto_apply WHERE state='left_for_you' AND updated_at<? AND updated_at<max(
    (SELECT coalesce(max(updated_at),0) FROM profile_answers), (SELECT coalesce(max(updated_at),0) FROM job_answers))`).all(now - 86400000) as {job_id: string; reason: string | null}[];
  return rerunAnswered(store, rows.filter(r => r.reason && reasonsOf(r.reason).every(x => ['REQUIRED-OPEN', 'NEEDS-YOU'].includes(ruleOf(x).id))).map(r => r.job_id), opts);
}
// Only the questions of jobs Pipeline puts in Needs you (pipeline.ts), for the route below.
export function inNeedsTab<T extends {questions: Need[]}>(store: Store, r: T): T {
  const toApprove = resumesToApprove(store), sections = inboxSections(store), here = new Map<string, boolean>();
  const inNeeds = (id: string) => here.get(id) ?? here.set(id, pipelineTab(store, id, toApprove, sections) === 'needs').get(id)!;
  const questions = r.questions.map(q => ({...q, jobs: q.jobs.filter(j => inNeeds(j.jobId))})).filter(q => q.jobs.length);
  return {...r, questions, applications:new Set(questions.flatMap(q=>q.jobs.map(j=>j.jobId))).size};
}
export function forms(app: FastifyInstance, store: Store) {
  const body = (props: object, required: string[]) => ({schema: {body: {type: 'object', additionalProperties: false, required, properties: props}}});
  // Needs you and Today list only the jobs Pipeline puts in Needs you: a job whose resume waits for approval (or that is
  // ready to fill) is asked in its own stage, never in a second section too (owner's ask). The sweep (all=1)
  // and the answer itself still cover every queued job, so one answer saves on all of them.
  app.get('/api/v1/needs', async req => {
    if ((req.query as any)?.all === '1') return needs(store, {all: true});
    return inNeedsTab(store, await needs(store));
  });
  // OK one answer on every job that asks this wording (owner's request): for a sensitive wording that reads two
  // ways ("work authorization to work in that country"), a saved answer waits for your OK on each job's form. This is
  // that same OK (this job, this question, the answer saved there; allowConflict), given for the jobs listed on the
  // card at once. Your answer is saved on each first, as Save does. From the dashboard only, so a page can never give it.
  app.post('/api/v1/needs/ok', body({key: {type: 'string', maxLength: Math.max(FIELD_ID_MAX, FIELD_LABEL_MAX) + 80}, value: {type: 'string', minLength: 1, maxLength: 4000}, all: {type: 'boolean'}}, ['key', 'value']), async req => {
    if (String(req.headers.origin || '').startsWith('chrome-extension://')) fail('OK this answer in Studio, not the side panel.', 403);
    const {key, value, all} = req.body as {key: string; value: string; all?: boolean};
    const g = (await needs(store, {all})).questions.find(q => q.key === key) || fail('That question is no longer open. Reload the list.', 409);
    if (g.page) fail('This one is answered on the employer page.', 400);
    const r = await answerNeed(store, key, value, {all});
    const kept = store.db.prepare('SELECT value FROM job_answers WHERE job_id=? AND field_id=?'), okd: string[] = [];
    for (const x of g.jobs) {
      const saved = x.fieldId ? (kept.get(x.jobId, x.fieldId) as {value: string} | undefined)?.value : undefined;
      if (!saved) continue; // no matching option on that form: it stays open there, named in `left`
      allowConflict(store, x.jobId, x.label, saved); okd.push(x.jobId);
    }
    return {ok: true, okd: okd.length, left: r.left, restarted: (await rerunAnswered(store, okd)).length};
  });
  app.post('/api/v1/needs/answer', body({key: {type: 'string', maxLength: Math.max(FIELD_ID_MAX, FIELD_LABEL_MAX) + 80}, value: {type: 'string', minLength: 1, maxLength: 4000}, all: {type: 'boolean'}}, ['key', 'value']), async req => answerNeed(store, (req.body as any).key, (req.body as any).value, {all: !!(req.body as any).all}));
  // The answer sweep: read the forms of every open APPLY job, in the background; GET /needs?all=1 lists their questions.
  app.post('/api/v1/needs/sweep', body({}, []), async () => { const run = readPoolForms(store); void run.then(() => announce('sweep')).catch(() => {}); return {...sweep}; });
  app.get('/api/v1/jobs/:id/application', async req => (await buildSheet(store, (req.params as any).id,
    {refresh: (req.query as any).refresh === '1', cached: (req.query as any).cached === '1'})) ||
    {rows: null, note: 'No saved form: the extension reads the fields on this page instead.'});
  app.put('/api/v1/jobs/:id/answers', body({answers: {type: 'array', maxItems: 200, items: {type: 'object', additionalProperties: false, required: ['id', 'label', 'value'], properties: {id: {type: 'string', maxLength: FIELD_ID_MAX}, label: {type: 'string', maxLength: FIELD_LABEL_MAX}, value: {type: 'string', maxLength: 4000}, baseValue:{type:['string','null'],maxLength:4000}}}}}, ['answers']), async req => {
    const jobId = (req.params as any).id; store.job(jobId) || fail('Job not found.', 404);
    const r = saveAnswers(store, jobId, (req.body as any).answers); store.event(jobId, 'answers_saved', r);
    return {...r, restarted: (await rerunAnswered(store, [jobId])).length > 0};
  });
  // Your OK that an answer which disagrees with your profile is right for this job: this question and value only. From
  // the dashboard only, so a page can never give it.
  app.post('/api/v1/jobs/:id/answers/conflict-ok', body({label: {type: 'string', minLength: 1, maxLength: FIELD_LABEL_MAX}, value: {type: 'string', minLength: 1, maxLength: 4000}}, ['label', 'value']), async req => {
    const jobId = (req.params as any).id, {label, value} = req.body as {label: string; value: string}; store.job(jobId) || fail('Job not found.', 404);
    if (String(req.headers.origin || '').startsWith('chrome-extension://')) fail('OK this answer in Studio, not the side panel.', 403);
    allowConflict(store, jobId, label, value);
    return {ok: true, restarted: (await rerunAnswered(store, [jobId])).length > 0};
  });
  // Model drafts for the questions still open (never sensitive or EEO; not for AI-ban employers). They need your OK.
  // fresh: you pressed Suggest from my KB, so earlier drafts are set aside and every open question is drafted again.
  app.post('/api/v1/jobs/:id/application/suggest', async req => { const jobId = (req.params as any).id; store.job(jobId) || fail('Job not found.', 404);
    if ((req.body as any)?.fresh && !drafting.has(jobId)) store.event(jobId, 'answer_drafts_reset', {}); return labelled('Drafting form answers', () => draftAnswers(store, jobId), jobId); });
  app.post('/api/v1/jobs/:id/application/draft', body({id: {type: 'string', maxLength: FIELD_ID_MAX}, label: {type: 'string', maxLength: FIELD_LABEL_MAX}, type: {type: 'string', maxLength: 30}, maxLength: {type: 'integer', minimum: 0}}, ['id']),
    async req => labelled('Drafting an answer', () => draftOne(store, (req.params as any).id, req.body as any), (req.params as any).id));
}
// ✦ Studio draft on one written question, optional ones included (the sheet leaves those blank rather than make each
// one wait for your OK). The same fact-checked writer as Suggest; keep the suggestion separately from approved answers.
// The side panel sends the field as the page shows it (label, type), for forms Studio never read ahead or ids that differ.
export async function draftOne(store: Store, jobId: string, field: {id: string; label?: string; type?: string; maxLength?: number}) {
  const id = field.id;
  const job = store.job(jobId) || fail('Job not found.', 404);
  const ban = (store.db.prepare("SELECT json_extract(details_json,'$.aiBan') a FROM job_events WHERE job_id=? AND kind='triage' ORDER BY created_at DESC LIMIT 1").get(jobId) as any)?.a;
  if (ban || aiBan(job.description)) fail('This employer forbids AI tools in applications: answer it yourself.', 403);
  const sheet = await buildSheet(store, jobId, {cached: true}).catch(() => null);
  const r = sheet?.rows.find(x => x.id === id) || (field.label ? resolve(store, [{id, label: field.label, type: field.type || 'textarea', maxLength: field.maxLength}], {company: (job as any).company})[0] : null)
    || fail('That question is no longer on the form. Refresh it.', 409);
  if (r.sensitive || r.eeo || !isWritten(r.label, r.type || 'text', r.options)) fail('Studio drafts only written questions; this one is yours to answer.', 400);
  if (OPINION.test(r.label)) return {value: null, note: OPINION_NOTE, opinion: true};
  const revision = writingRevision(store, jobId);
  const row: Resolved = {...r, status: 'ask' as const, value: null, source: null, note: undefined};
  await suggest([row], [{id: r.id, label: r.label, type: r.type || 'text', options: r.options, required: r.required, maxLength: r.maxLength}],
    {company: (job as any).company, title: (job as any).title, description: (job as any).description}, undefined, undefined, true);
  if (row.source === 'model') {
    if (revision !== writingRevision(store, jobId)) fail('Job or facts changed. Refresh and retry.', 409);
    const {label, value, evidence, claimIds, note} = row;
    store.event(jobId, 'answer_drafts', {drafts:[{id, label, value, evidence, claimIds, note}], tried:[id],
      writingRevision:revision, formRevision:sheet?.formRevision});
  }
  return row.source === 'model' ? {value: row.value, evidence: row.evidence, note: row.note}
    : {value: null, note: row.note || "The model couldn't draft this from your facts. Write it yourself, or add it to your facts."};
}
// Drafting takes the local model a minute or two. One run per job at a time: asking again (you left the tab and came
// back) waits for the same run, and the drafts are kept with the job, so they're there when you open it.
const drafting = new Map<string, Promise<any>>();
export function draftAnswers(store: Store, jobId: string) {
  if (!drafting.has(jobId)) drafting.set(jobId, draftOnce(store, jobId).finally(() => drafting.delete(jobId)));
  return drafting.get(jobId)!;
}
async function draftOnce(store: Store, jobId: string) {
  {
    const job = store.job(jobId) || fail('Job not found.', 404);
    const revision = writingRevision(store, jobId);
    const sheet = await buildSheet(store, jobId) || fail('Not a Greenhouse job.', 404);
    const ban = (store.db.prepare("SELECT json_extract(details_json,'$.aiBan') a FROM job_events WHERE job_id=? AND kind='triage' ORDER BY created_at DESC LIMIT 1").get(jobId) as any)?.a;
    if (ban || aiBan(job.description)) return {...sheet, modelBlocked: true};
    // Every open question the model may answer (never sensitive or EEO), so the studio asks it once per job.
    const triedNow = sheet.rows.filter(r => (r.status === 'ask' || optionalWritten(r)) && r.source !== 'answer' && !r.sensitive && !r.eeo).map(r => r.id); // suggest() itself skips education picks and acknowledgements
    await placeQuestions(store, sheet.rows, {company: (job as any).company});
    for (const r of sheet.rows) if (optionalWritten(r)) Object.assign(r, {status: 'ask', note: undefined}); // drafted like the open ones
    await suggest(sheet.rows, sheet.rows.map(r => ({id: r.id, label: r.label, type: r.type || 'text', options: r.options, required: r.required, maxLength:r.maxLength})), {company: (job as any).company, title: (job as any).title, description: (job as any).description});
    // Kept with the job, so the drafts are ready in the studio and the side panel without asking the model again.
    const latest = (store.db.prepare("SELECT details_json FROM job_events WHERE job_id=? AND kind='form_schema' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(jobId) as {details_json: string} | undefined)?.details_json;
    if (writingRevision(store, jobId) !== revision || !latest || formRevision(JSON.parse(latest)) !== sheet.formRevision) fail('The posting, form or knowledge base changed during drafting. Refresh the application answers.', 409);
    const attempted = new Set(triedNow);
    const drafts = sheet.rows.filter(r => r.source === 'model' && attempted.has(r.id)).map(r => ({id: r.id, label: r.label, value: r.value, evidence: r.evidence, claimIds: r.claimIds, note: r.note}));
    store.event(jobId, 'answer_drafts', {drafts, tried: triedNow, writingRevision: revision, formRevision: sheet.formRevision});
    return buildSheet(store, jobId);
  }
}
