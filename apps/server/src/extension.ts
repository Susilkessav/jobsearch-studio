// Step 5: what the Chrome extension needs. Requests from a chrome-extension:// origin must carry the pairing
// token (checked in api.ts); the token lives in data/extension-token and is shown in the dashboard.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join, resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {id} from './db.ts';
import {aiBan, resumeName, resumesToApprove} from './studio.ts';
import {comparePosting, samePosting} from './posting-match.ts';
import {canonicalJobId, duplicateCandidates} from './duplicates.ts';
import {formPosting} from './importers.ts';
import {safeFetch} from './fetch.ts';
import {alreadyApplied, appliedTwins, savedLink, stageOf} from './stage.ts';
import {search} from './search.ts';
import {applyUrl, ATS_HOST, clearMatch, isAd, namesEmployer, shownAd} from './resolve.ts';
import {compareOwn, jobsOfPosting, ownPage, proofFor, unproven, type Refusal} from './target.ts';
import {registrable} from './accounts.ts';
import {buildProfile, profileBlanks, setProfileBlank} from './profile.ts';
import {FIELD_ID_MAX, FIELD_LABEL_MAX, isWritten, jobAnswerHeld, jobAnswers, OLD_ANSWER, norm, optIn, pickOption, sameField, sameAsked, sensitiveQuestion, placeQuestions, profile as answerProfile, resolve as resolveFields, suggest, type Field} from './answers.ts';
import {FIELDS_MAX, OPTIONS_MAX} from '../../../packages/contracts/src/run-codes.ts';
import {saveSample} from './form-samples.ts';
import {buildSheet, pageSchema} from './forms.ts';
import {dispatchStatus, unresolvedDispatch} from './auto-dispatch.ts';
import {learning} from './learn.ts';

export function extensionToken(root = '.') {
  const f = resolve(root, 'data', 'extension-token');
  if (!existsSync(f)) { mkdirSync(resolve(root, 'data'), {recursive: true}); writeFileSync(f, randomBytes(24).toString('hex'), {mode: 0o600}); }
  return readFileSync(f, 'utf8').trim();
}

// The extension version on disk: the side panel compares it with the one Chrome loaded, so an update not reloaded yet is said.
const extensionVersion = () => { try { return JSON.parse(readFileSync(resolve('extension/manifest.json'), 'utf8')).version as string; } catch { return null; } };
// What is supported where, the same table the side panel shows.
const supportTable = () => { try { return JSON.parse(readFileSync(resolve('extension/support.json'), 'utf8')); } catch { return null; } };
export function extension(app: FastifyInstance, store: Store, root = '.', get: (url: string) => Promise<{body: string; url: string}> = u => safeFetch(u)) {
  const db = store.db;
  const latestArtifact = (jobId: string) => db.prepare('SELECT pdf_sha256 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL ORDER BY approved_at DESC LIMIT 1').get(jobId) as any;
  const brief = (jobId: string) => { const j = store.job(jobId)!; const a = latestArtifact(jobId);
    const submitted = !!db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId);
    const version = db.prepare('SELECT id FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(jobId) as {id: string};
    const dispatch = unresolvedDispatch(store, jobId);
    return {id: j.id, title: j.title, company: j.company, location: j.location, url: j.url, jobVersionId: version.id, artifactSha: a?.pdf_sha256 || null, submitted, dispatch: dispatch ? dispatchStatus(dispatch) : null}; };

  // One Fill looks its page up several times: a board's list is read once in 5 minutes.
  const lists = new Map<string, {at: number; read: Promise<{body: string; url: string}>}>();
  const postings = (url: string) => {
    const kept = lists.get(url); if (kept && Date.now() - kept.at < 5 * 60000) return kept.read;
    if (lists.size >= 5) lists.clear();
    const read = get(url); lists.set(url, {at: Date.now(), read}); read.catch(() => lists.delete(url));
    return read;
  };

  app.get('/api/v1/extension/token', async () => ({token: extensionToken(root)}));

  // Which job is this page? Looking it up never saves anything (R6: it saved sign-in pages and another job's
  // form as a job's link). proof says how sure: 'id' or 'path' is what an automatic run (auto=1) needs, and it gets no
  // match without one; 'match' is enough only for your own press of Fill; null is only shown. why and code say what stopped it.
  app.get('/api/v1/support', async () => supportTable() || {platforms: []});
  // Search every job of yours from the side panel's job picker (a job you'd just imported wasn't there, since
  // the picker listed only jobs with an approved resume). Words search like the top bar; a pasted link finds its posting.
  app.get('/api/v1/extension/jobs', {schema: {querystring: {type: 'object', required: ['q'], properties: {q: {type: 'string', minLength: 2, maxLength: 2000}}}}}, async req => {
    const q = String((req.query as any).q).trim(), stage = new Map<string, string>();
    let ids: string[];
    if (/^https?:\/\//i.test(q)) ids = [...(db.prepare('SELECT DISTINCT job_id id, json_extract(normalized_json,\'$.url\') url FROM job_versions').all() as {id: string; url: string | null}[])
      .filter(r => r.url && samePosting(r.url, q)).map(r => r.id), ...jobsOfPosting(store, q)];
    else ids = search(store, q, 20).filter(h => h.kind === 'job').map(h => { if (h.stage) stage.set(h.ref, h.stage); return h.ref; });
    const approved = db.prepare('SELECT 1 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL');
    const jobs = [...new Set(ids.map(id => canonicalJobId(store, id)))].map(id => store.job(id)).filter((j): j is NonNullable<typeof j> => !!j && j.userState !== 'dismissed').slice(0, 20), drafts = resumesToApprove(store, jobs.map(j => j.id));
    return {jobs: jobs.map(j => ({jobId: j.id, id: j.id, company: j.company, title: j.title, location: j.location, url: j.url,
      status: [stage.get(j.id) || stageOf(store, j.id).label, approved.get(j.id) ? 'Approved resume' : drafts.has(j.id) ? 'Resume waiting for your approval' : 'No resume yet'].join(' · ')}))};
  });
  app.get('/api/v1/extension/match', async req => {
    // A form that names its posting another way (SmartRecruiters' one-click form) is compared as that posting.
    const q = req.query as any, page = String(q.url || ''), url = await formPosting(page, get).catch(() => page);
    const chosen = q.jobId ? store.job(q.auto === '1' ? String(q.jobId) : canonicalJobId(store,String(q.jobId))) as any : null;
    // For a run: url is the document that would be filled, page the tab's own address when that is a frame in it, and
    // fresh says nothing was pressed since it loaded. Never from anything else.
    const top = q.page ? String(q.page) : page;
    const proven = (jobId: string) => proofFor(store, {jobId, url: top, formUrl: page, frameUrl: top === page ? undefined : page, fresh: q.fresh === '1'});
    let hit: {id: string} | undefined, how: string | null = null, proof: 'id' | 'match' | null = null, refused: Refusal | null = null;
    if (q.auto === '1') {
      proof = chosen ? proven(chosen.id) : null;
      if (proof) { hit = {id: chosen.id}; how = "this posting's own form"; }
      else {
        const conflict = [page, top].map(x => unproven(store, {jobId: String(q.jobId || ''), url: x})).find(x => x.code === 'identity_conflict');
        refused = conflict || (chosen && top !== page && comparePosting(top, page) === 'different' ? {code: 'identity_conflict', why: "The form on this page is for a different posting from this job's own."} : unproven(store, {jobId: String(q.jobId || ''), url: page}));
        // Its own page, with no proof: a run may look for its form from here, and fill nothing.
        if (refused.code !== 'identity_conflict' && chosen && top === page && ownPage(store, chosen.id, page)) { hit = {id: chosen.id}; how = 'own posting page'; }
      }
    } else {
      // Same posting: its id, the same link minus tracking parameters, or a page under the job's link on the same site
      // (Kula's form is …/65073-ai-engineer/apply/ under …/65073-ai-engineer). Its address is compared first: looking up
      // every version's job took ~110 ms. An earlier version's link doesn't count once the job is another posting.
      const aliasedOwners=new Set<string>();
      const own = (db.prepare(`SELECT DISTINCT v.job_id id, json_extract(v.normalized_json,'$.url') url FROM job_versions v`).all() as {id: string; url: string | null}[])
        .filter(r => { if (!r.url || !samePosting(r.url, url)) return false;
          const canonical=canonicalJobId(store,r.id), retained=store.job(canonical) as any;
          const historical=canonical!==r.id ? db.prepare('SELECT normalized_json FROM job_versions WHERE job_id=? ORDER BY version_number DESC LIMIT 1').get(r.id) as any : null;
          const j=historical ? JSON.parse(historical.normalized_json) : retained, same = j && compareOwn(j, url);
          if(!retained || canonical!==r.id && compareOwn(retained,url)==='different')return false;
          // Not sure: a page naming the posting by a bare id (?gh_jid=123, which anyone can put in an address) must also
          // be on the job's own site, its form's system, or its employer's site.
          const match=same === 'same' || (same === 'unknown' && (registrable(hostOf(r.url)) === registrable(hostOf(url)) || /(^|\.)(greenhouse\.io|ashbyhq\.com)$/.test(hostOf(url)) || namesEmployer(j.company, url)));
          if(match&&canonical!==r.id)aliasedOwners.add(canonical);
          return match;
        }).map(r => canonicalJobId(store,r.id));
      const owners = [...new Set([...own, ...jobsOfPosting(store, url)])];
      // The employer's page saved for an ad's job counts after a job that is that posting itself (Quora: the ad's job
      // stood in for another job's posting), and only for showing it and your own Fill.
      const saved = owners.length ? [] : [...new Set((db.prepare("SELECT job_id id, json_extract(details_json,'$.url') url FROM job_events WHERE kind='employer_link'").all() as {id: string; url: string | null}[])
        .filter(r => r.url && samePosting(r.url, url) && comparePosting(r.url, url) !== 'different' && r.url === savedLink(store, r.id) && store.job(r.id)).map(r => r.id))];
      // The same posting imported more than once (Workday links come in many shapes): the job you chose, then the copy
      // you've worked on, linked resume first, then a draft.
      const progress = (id: string) => latestArtifact(id) ? 2 : db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='resume_drafted'").get(id) ? 1 : 0;
      const best = (ids: string[]) => ids.sort((a, b) => Number(b === q.jobId) - Number(a === q.jobId) || progress(b) - progress(a))[0];
      if (owners.length || saved.length) {
        hit = {id: best(owners.length ? owners : saved)}; how = owners.length ? 'verified posting' : "the employer's page saved for this ad";
        proof = proven(hit.id) ?? (isAd(url) ? null : 'match');
        if(aliasedOwners.has(hit.id) && !proven(hit.id) && !ownPage(store,hit.id,url)) {
          proof=null;
          // A passive status read does not need a board request. Fill still verifies the page afresh.
          if(q.jobId){
            const check=await clearMatch(store,store.job(hit.id)!,url,String(q.title||''),postings).catch(()=>
              ({code:'identity_unknown' as const,why:'The resume is saved, but this page could not be verified. Retry Fill when its posting can be checked.'}));
            if(check)refused=check;else proof='match';
          }
        }
        if (chosen && hit.id !== chosen.id) refused = unproven(store, {jobId: chosen.id, url: page});
        // A page saved for this ad that its board (or its Workday address) says is another role or place isn't filled
        // (Lowe's OMS, saved for LCE).
        else if (chosen && !owners.length) {
          const c = await clearMatch(store, chosen, url, String(q.title || ''), postings, true);
          if (c?.code === 'identity_conflict') { refused = c; hit = undefined; how = proof = null; }
        }
      } else if (chosen) {
        // A page Fill reached by pressing Apply (or the navigator's choice) on this job's posting (via), on that same site
        // or an employer's ATS: its sign-in page or form. For your own Fill only, never another posting.
        const from = [chosen.url, applyUrl(store, chosen.id)].filter(Boolean) as string[], via = String(q.via || ''), site = (u: string) => registrable(hostOf(u));
        const reached = via && !isAd(url) && !/(^|\.)linkedin\.com$/i.test(hostOf(via)) && from.some(u => samePosting(u, via)) && (site(url) === site(via) || ATS_HOST.test(hostOf(url)));
        if (compareOwn(chosen, url) === 'different' || (reached && comparePosting(via, url) === 'different')) refused = {code: 'identity_conflict', why: "This page is a different posting from this job's own."};
        else if (reached) { how = 'reached from its posting'; proof = 'match'; }
        // An ad's job on a page that is clearly its employer's one posting for it: this Fill only. Nothing is kept.
        else if (!(refused = await clearMatch(store, chosen, url, String(q.title || ''), postings))) { how = 'one clear match for this ad'; proof = 'match'; }
        if (how) hit = {id: chosen.id};
      } else if (!q.jobId) {
        // No job chosen: the panel shows the one ad's job this page names by employer and role (Superhuman, TikTok),
        // instead of offering it as new. Fill then checks the page again for that job.
        const ads = !q.title ? [] : (db.prepare(`SELECT DISTINCT v.job_id id, json_extract(v.normalized_json,'$.url') url FROM job_versions v`).all() as {id: string; url: string | null}[])
          .filter(r => isAd(r.url)).map(r => store.job(r.id) as any).filter(Boolean);
        const ad = shownAd(ads, url, String(q.title || ''));
        if (ad) { hit = {id: ad.id}; how = 'employer page for an ad'; }
      }
    }
    const ready = (db.prepare('SELECT DISTINCT a.job_id id FROM artifacts a WHERE a.approved_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM job_events e WHERE e.job_id=a.job_id AND e.kind=\'submitted\')').all() as any[]).filter(r => store.job(r.id)).map(r => brief(r.id)); // a duplicate merged into another job isn't offered
    const answers = Object.fromEntries((db.prepare('SELECT question_key, question_text, answer_text FROM profile_answers WHERE confirmed=1').all() as any[]).filter(a => !optIn(a.question_text)).map(a => [a.question_key, a.answer_text]));
    // A matched job with a passing draft that isn't linked yet: send you to review it.
    const draft = hit && (db.prepare("SELECT json_extract(details_json,'$.ok') ok FROM job_events WHERE job_id=? AND kind='resume_drafted' ORDER BY created_at DESC LIMIT 1").get(hit.id) as any);
    // The same role at this employer you already applied to under another link (Tenex's per-city LinkedIn listings).
    const duplicates=hit ? duplicateCandidates(store,hit.id).map(p=>({jobId:p.left.id===hit!.id?p.right.id:p.left.id,
      approvedResumes:p.work.find(w=>w.id!==hit!.id)?.approvedResumes||0})) : [];
    return {match: hit ? {...brief(hit.id), matchedBy: how, proof, draftReady: !!draft?.ok, appliedTwin: appliedTwins(store, [hit.id]).get(hit.id) || null, applied: alreadyApplied(store, hit.id),duplicates} : null, ...(refused || {}), ready, answers, resumeName: resumeName(store), place: answerProfile().location.display, extensionVersion: extensionVersion(),
      learnUntil: learning(store)}; // so the panel needn't fetch the edit log on every page
  });

  // Step 6: answer the form's fields from the KB; model suggestions only when asked (and never for AI-ban employers).
  // A long list (schools, countries, cities) fills like any other: the model only ever sees its first 20-40 choices,
  // and Auto-apply's check before Submit reads as many (it kept a list over 300 for you before).
  app.post('/api/v1/extension/resolve', {bodyLimit: 8 * 1024 * 1024, schema: {body: {type: 'object', additionalProperties: false, required: ['fields'], properties: {
    jobId: {type: 'string', maxLength: 64}, model: {type: 'boolean'}, auto: {type: 'boolean'}, url: {type: 'string', maxLength: 2000, pattern: '^https://'},
    fields: {type: 'array', maxItems: FIELDS_MAX, items: {type: 'object', required: ['id', 'label', 'type'], properties: {id: {type: 'string', maxLength: FIELD_ID_MAX}, label: {type: 'string', maxLength: FIELD_LABEL_MAX}, type: {type: 'string', maxLength: 30}, required: {type: 'boolean'}, maxLength: {type:'integer',minimum:0}, options: {type: 'array', maxItems: OPTIONS_MAX, items: {type: 'string', maxLength: 300}}}}}}}}}, async req => {
    const b = req.body as any, j = b.jobId ? store.job(b.jobId) : null;
    // A site with no form of its own to read ahead (not Greenhouse or Ashby): the fields this Fill read become the job's
    // form, so its Questions step, drafts and Needs you work there too (a newer Fill replaces it when they differ).
    if (j && b.url && !b.auto && !/myworkday(jobs|site)?\.com$/.test(new URL(b.url).hostname)) { // Workday's steps are pages of one form, each seen alone
      const last = store.db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='form_schema' ORDER BY rowid DESC LIMIT 1").get(j.id) as {d: string} | undefined;
      const prev = last && JSON.parse(last.d), next = pageSchema(b.url, b.fields);
      if ((!prev || prev.ats === 'page') && next.fields.length && JSON.stringify(prev?.fields) !== JSON.stringify(next.fields)) store.event(j.id, 'form_schema', next);
    }
    const rows = resolveFields(store, b.fields as Field[], {company: j?.company, location: (j as any)?.location});
    for (const r of rows) if (isWritten(r.label, r.type || 'text', r.options)) r.written = true;
    // Answers you saved for this job (its Questions step, or Needs you) fill on any site, matched by the field's id or
    // its wording: what Studio read ahead and what the page shows are the same question. A sensitive one needs the same
    // wording (an id and most of the words can be another country), and comes before a standing approval.
    if (j) {
      const mine = jobAnswers(store, j.id);
      for (const r of rows) if (r.status !== 'fill' || r.sensitive) {
        const a = r.sensitive ? mine.find(x => sameAsked(x, r)) : sameField(mine, x => x.field_id, r); if (!a) continue;
        const v = r.options?.length ? pickOption(a.value, r.options, r.slot) : a.value;
        const held = v && jobAnswerHeld(store, j.id, r, v); if (held) { Object.assign(r, {value: null, source: null, status: 'ask', note: held.note}); continue; }
        if (a.old && r.status === 'fill') continue; // a standing answer still counts; one for the old posting doesn't replace it
        if (v && (r.maxLength === undefined || v.length <= r.maxLength)) Object.assign(r, {value: v, status: a.old ? 'confirm' : 'fill', source: 'answer', note: a.old ? OLD_ANSWER : 'Your answer for this job'});
      }
      // Written answers Studio drafted for this job (on opening its form, or ✦ Studio draft), by id or wording, so a page
      // Studio read ahead (Ashby) gets them without a trip to Studio. They stay suggestions: the side panel decides.
      // A choice the model picked there (one employer's "Have you built developer-facing products…?": Studio's sheet
      // said Yes, the side panel showed "Choose…") comes too when it is one of this page's options, still for your OK.
      const drafted = (await buildSheet(store, j.id, {cached: true}).catch(() => null))?.rows.filter(x => x.source === 'model' && x.status === 'confirm') || [];
      for (const r of rows) if (r.status !== 'fill' && !r.sensitive && !r.eeo) {
        const d = sameField(drafted, x => x.id, r); if (!d?.value) continue;
        if (r.options?.length) { const v = pickOption(String(d.value), r.options, r.slot); if (v) Object.assign(r, {value: v, status: 'confirm', source: 'model', evidence: d.evidence, note: d.note}); continue; }
        if (d.written && (r.maxLength === undefined || String(d.value).length <= r.maxLength)) Object.assign(r, {value: d.value, status: 'confirm', source: 'model', evidence: d.evidence, note: d.note, written: true});
      }
    }
    const ban = j && aiBan(j.description);
    if (b.model && !ban) { await placeQuestions(store, rows, {company: j?.company}); await suggest(rows, b.fields, {company: j?.company, title: j?.title, description: (j as any)?.description}); }
    return {fields: rows, modelBlocked: !!ban};
  });

  // "Save this form for testing": the form's page as Chrome shows it, kept in data/form-samples/ with everything
  // personal removed (form-samples.ts), for ops/form-samples.ts to score by site.
  app.post('/api/v1/extension/form-sample', {schema: {body: {type: 'object', additionalProperties: false, required: ['url', 'html'], properties: {
    url: {type: 'string', maxLength: 2000, pattern: '^https://'}, html: {type: 'string', minLength: 50, maxLength: 6_000_000}, layout: {type: 'string', maxLength: 20000}}}}, bodyLimit: 8 * 1024 * 1024}, async req => {
    const {url, html, layout} = req.body as any; return saveSample(url, html, answerProfile(), undefined, layout);
  });

  // "Ask once, remember": an answer you give in the side panel is saved, confirmed, for every later form.
  app.post('/api/v1/extension/answers', {schema: {body: {type: 'object', additionalProperties: false, required: ['label', 'value'], properties: {label: {type: 'string', minLength: 1, maxLength: FIELD_LABEL_MAX}, value: {type: 'string', minLength: 1, maxLength: 4000}}}}}, async req => {
    const {label, value} = req.body as any, now = Date.now();
    if (sensitiveQuestion({label})?.slot === 'signature' || optIn(label)) return {ok: true, saved: false}; // a signed name or date, or an opt-in, is never kept
    db.prepare(`INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,?)
      ON CONFLICT(question_key) DO UPDATE SET answer_text=excluded.answer_text, question_text=excluded.question_text, source='user', confirmed=1, updated_at=excluded.updated_at`).run(id(), norm(label), label, value, now);
    return {ok: true};
  });

  // Only contact details belong in the panel's copy list; the rest of the profile includes sensitive answers.
  app.get('/api/v1/extension/contact', async () => {
    const {name = {}, contact = {}, location = {}, links = {}} = answerProfile();
    return {fields: [
      ['Name', name.full], ['First name', name.first], ['Last name', name.last],
      ['Email', contact.email], ['Phone', contact.phone],
      ['Address', [location.street, location.street2, location.city,
        location.state || location.stateCode, location.postalCode, location.country].filter(Boolean).join(', ')],
      ['Street address', location.street], ['Apartment / unit', location.street2],
      ['City', location.city], ['State', location.state], ['State code', location.stateCode],
      ['ZIP / postal code', location.postalCode], ['Country', location.country],
      ['GitHub', links.github], ['Portfolio', links.website], ['LinkedIn', links.linkedin],
    ].map(([label, value]) => ({label, value: value || ''}))};
  });

  app.get('/api/v1/profile/blanks', async () => ({fields: profileBlanks()}));
  app.put('/api/v1/profile/blanks', {schema: {body: {type: 'object', additionalProperties: false, required: ['path', 'value'], properties: {path: {type: 'string', maxLength: 100}, value: {type: ['string', 'null'], maxLength: 300}, baseValue:{type:['string','null'],maxLength:300}}}}}, async req => { const b = req.body as any; return {fields: setProfileBlank(b.path, b.value,b.baseValue)}; });

  // Step 9: education and work history for the form's repeatable sections (facts only; the linked resume's bullets).
  app.get('/api/v1/jobs/:id/profile', async req => { const jobId = (req.params as any).id; if (!store.job(jobId)) { const e: any = new Error('Job not found.'); e.statusCode = 404; throw e; } return buildProfile(store, jobId); });

  // A page's layout (values removed by the extension) for building support and tests; kept in data/ (not in git).
  app.post('/api/v1/extension/snapshot', {bodyLimit: 8 * 1024 * 1024, schema: {body: {type: 'object', additionalProperties: false, required: ['url', 'html'], properties: {url: {type: 'string', maxLength: 2000}, html: {type: 'string', maxLength: 8_000_000}}}}}, async req => {
    const b = req.body as any; let host = 'page'; try { host = new URL(b.url).hostname.replace(/[^a-z0-9.-]/gi, ''); } catch {}
    const dir = resolve(root, 'data', 'snapshots'); mkdirSync(dir, {recursive: true});
    const file = `${host}-${new Date().toISOString().replace(/[:.]/g, '-')}.html`;
    writeFileSync(join(dir, file), `<!-- ${b.url.replace(/--/g, '')} -->\n${b.html}`, {mode: 0o600});
    return {ok: true, file: `data/snapshots/${file}`};
  });
  // Each field's result, never its value: only these words and counts, whatever the page's script sends (2.3).
  const word = (v: unknown, n = 40) => typeof v === 'string' ? v.replace(/[^\s@]+@[^\s@]+/g, '(email)').replace(/\d{4,}/g, '#').slice(0, n) : undefined;
  const fieldResults = (list: unknown) => (Array.isArray(list) ? list : []).slice(0, FIELDS_MAX).map((f: any) => ({
    id: String(f?.id ?? '').slice(0, FIELD_ID_MAX), label: String(f?.label ?? '').slice(0, 300), required: !!f?.required, kind: word(f?.kind), status: word(f?.status),
    attempts: Number.isInteger(f?.attempts) ? f.attempts : 0, read: word(f?.read), state: word(f?.state), rule: word(f?.rule), error: word(f?.error, 120)}));
  app.post('/api/v1/extension/fill-log', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobId', 'summary'], properties: {jobId: {type: 'string', maxLength: 64}, url: {type: 'string', maxLength: 2000}, uploadedSha: {type: 'string', pattern: '^[0-9a-f]{64}$'}, coverPdfSha256: {type: 'string', pattern: '^[0-9a-f]{64}$'}, jobVersionId: {type: 'string', maxLength: 64}, summary: {type: 'object'}, open: {type: 'array', maxItems: 100, items: {type: 'string', maxLength: 300}}}}}}, async req => {
    const b = req.body as any; if (!store.job(b.jobId)) { const e: any = new Error('Job not found.'); e.statusCode = 404; throw e; }
    if (b.summary.fields !== undefined) b.summary.fields = fieldResults(b.summary.fields);
    const attempt = id(); store.event(b.jobId, 'autofill', {attempt, url: b.url, jobVersionId: b.jobVersionId, summary: b.summary, open: b.open || [], uploadedSha: b.uploadedSha || null, coverPdfSha256: b.coverPdfSha256}); return {ok: true, attempt};
  });
  // A Fill that stopped before filling (no form, not verified, the form changed): its reason and page, with the job.
  app.post('/api/v1/extension/fill-stop', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobId', 'reason'], properties: {jobId: {type: 'string', maxLength: 64}, url: {type: 'string', maxLength: 2000, pattern: '^https://'}, reason: {type: 'string', maxLength: 500}}}}}, async req => {
    const b = req.body as any; if (!store.job(b.jobId)) { const e: any = new Error('Job not found.'); e.statusCode = 404; throw e; }
    store.event(b.jobId, 'fill_stopped', {url: b.url || null, reason: b.reason}); return {ok: true};
  });
  // Step 9f: how the entry-by-entry fill went (Kula profile sections), for the pilot report.
  app.post('/api/v1/extension/profile-log', {schema: {body: {type: 'object', additionalProperties: false, required: ['jobId', 'entries', 'fields', 'done'], properties: {jobId: {type: 'string', maxLength: 64}, entries: {type: 'integer'}, fields: {type: 'integer'}, done: {type: 'integer'}, open: {type: 'array', maxItems: 100, items: {type: 'string', maxLength: 300}}}}}}, async req => {
    const b = req.body as any; if (!store.job(b.jobId)) { const e: any = new Error('Job not found.'); e.statusCode = 404; throw e; }
    store.event(b.jobId, 'profile_fill', {entries: b.entries, fields: b.fields, done: b.done, open: b.open || []}); return {ok: true};
  });
}

const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return ''; } };
