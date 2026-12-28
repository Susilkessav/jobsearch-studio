import {answersTo, peopleAnswered, pipelineRows, repliedAt, weekAgo, type Answer, weekStart} from './counts.ts';
import {ruleCost} from './rules.ts';
import {FEW, howSure} from './sure.ts';
import {ENOUGH, wordingResults} from './wording-results.ts';
import {submissionAttempts} from './submission-history.ts';
// R5: the interview packet and the funnel. The packet is built from what was actually sent (the submission's frozen
// packet: job description version, resume, cover letter, answers), the company brief, your stories that fit, the
// gaps worth preparing for, and every message with the company. Notes per round are yours. The funnel counts real
// submissions only (no drafts, no verification email) and says when a group is too small to mean anything.
import {createRequire} from 'node:module';
import {join} from 'node:path';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {id} from './db.ts';
import {CHECKS, factWhere, kbJson} from './studio.ts';
import {companyKey} from './briefs.ts';
import {topFacts} from './answers.ts';
import {requirements} from './requirements.ts';
import {applicationPilot} from './pilot.ts';
import {relevantJob} from './store.ts';
import {fillReplay} from './forms.ts';
import {norm} from './answers.ts';
import {ageBucket} from './freshness.ts';
// The role profile (role_profiles.json) the resume routes by, worked out from the title and posting, so applications
// from before triage recorded a role count too.
const {roleFor} = createRequire(import.meta.url)(join(CHECKS, 'jd_terms.js'));
const roleOf = (j: {title?: string; description?: string} | null | undefined) => j ? roleFor(j.title || '', j.description || '') as string : 'unknown';

const DAY = 86400000, SMALL = 10;
const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };

export function interviewPacket(store: Store, jobId: string) {
  const db = store.db, j = store.job(jobId) || fail('Job not found.', 404);
  const sub = db.prepare("SELECT details_json, created_at FROM job_events WHERE job_id=? AND kind IN ('submitted','submitted_earlier') ORDER BY created_at DESC LIMIT 1").get(jobId) as any;
  const sent = sub ? JSON.parse(sub.details_json) : null, packet = sent?.packet || null;
  // The job description you applied to (the frozen version), else the current one.
  const v = packet?.jobVersion?.id ? db.prepare('SELECT normalized_json FROM job_versions WHERE id=?').get(packet.jobVersion.id) as any : null;
  const jd = v ? JSON.parse(v.normalized_json).description || '' : j.description || '';
  const brief = (db.prepare('SELECT brief_json FROM company_briefs WHERE company_key=?').get(companyKey(j.company)) as any)?.brief_json;
  const b = brief ? JSON.parse(brief) : null;
  const facts = kbJson('facts.json');
  const stories = topFacts(jd, 5).map(f => { const x = facts.facts.find((y: any) => y.id === f.id); return {fact: f.id, where: factWhere(facts.roles, x?.role), story: f.text, hook: x?.hook || null}; });
  const req = requirements(store, jobId);
  const prepare = [...(req?.required || []), ...(req?.preferred || [])].filter(r => ['gap', 'partial'].includes(r.status)).map(r => ({line: r.line, gaps: r.gaps}));
  const key = companyKey(j.company);
  const messages = db.prepare(`SELECT m.direction, m.channel, m.state, m.subject, m.body, m.created_at, m.sent_at, c.name FROM messages m LEFT JOIN contacts c ON c.id=m.contact_id WHERE (m.job_id=? OR c.company_key=?) AND m.state<>'draft' ORDER BY m.created_at`).all(jobId, key);
  const mail = db.prepare("SELECT received_at, from_addr, subject, suggest, state FROM mail_receipts WHERE job_id=? AND (suggest IS NOT NULL OR verdict='completed') ORDER BY received_at").all(jobId);
  return {job: {id: j.id, company: j.company, title: j.title, url: j.url},
    sent: sent ? {at: sub.created_at, resumePdfSha256: sent.pdfSha256 || null, coverPdfSha256: packet?.coverPdfSha256 || null, answers: packet?.answers || [], jobVersion: packet?.jobVersion?.number || null} : null,
    jobDescription: jd, company: b ? {facts: b.facts, stack: (b.stack || []).slice(0, 12)} : null,
    likelyQuestions: b?.interviewQuestions || [], askThem: b?.askThem || [], stories, prepare, messages, mail,
    notes: db.prepare('SELECT * FROM interview_notes WHERE job_id=? ORDER BY round, created_at').all(jobId)};
}

// RULES.md "Measure", per role: once 30 applications in one role went out cold (nothing sent to anyone there first)
// and none in that role reached an interview, cold applications there aren't working; triage then asks you to reach
// out first. A small query, not the funnel: triage runs it on every job.
export const COLD_LIMIT = 30;
export function coldInRole(store: Store, role: string) {
  const db = store.db;
  const subs = db.prepare("SELECT job_id, min(created_at) at FROM job_events WHERE kind IN ('submitted','submitted_earlier') GROUP BY job_id").all() as {job_id: string; at: number}[];
  let cold = 0, interviews = 0;
  for (const s of subs) {
    if (roleOf(store.job(s.job_id)) !== role) continue;
    if (!db.prepare("SELECT 1 FROM messages WHERE direction='out' AND state='sent' AND job_id=? AND sent_at<?").get(s.job_id, s.at)) cold++;
    if (db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='status' AND json_extract(details_json,'$.status') IN ('interviewing','offer')").get(s.job_id)) interviews++;
  }
  return {role, cold, interviews, stalled: cold >= COLD_LIMIT && !interviews};
}

// The funnel: of your submissions, how many got the employer's reply, an interview, an offer, a rejection; by where you applied and
// by whether you reached out first. Groups under 10 are labelled too small to compare.
export function funnel(store: Store, now = Date.now()) {
  const db = store.db;
  const subs = submissionAttempts(store, now);
  const events = new Map<string, {kind: string; at: number; seq: number; d: any}[]>();
  for (const e of db.prepare(`SELECT job_id,kind,created_at,rowid seq,details_json FROM job_events
    WHERE kind IN ('status','reply_received','resume_drafted','keywords_picked','lane_c','best_pick')
    AND job_id IN (SELECT job_id FROM job_events WHERE kind IN ('submitted','submitted_earlier'))
    ORDER BY created_at,rowid`).all() as any[]) {
    const list = events.get(e.job_id) || []; list.push({kind: e.kind, at: e.created_at, seq: e.seq, d: JSON.parse(e.details_json)}); events.set(e.job_id, list);
  }
  const answers = new Map<string, Answer[]>();
  for (const a of answersTo(store)) answers.set(a.jobId, [...answers.get(a.jobId) || [], a]);
  // The best-fits trial (docs/SEND-FEWER.md): against what else went out since its first pick, and what went out before.
  const trialFrom = (db.prepare("SELECT min(created_at) at FROM job_events WHERE kind='best_pick'").get() as {at: number | null}).at;
  const rows = subs.map(s => {
    const j = store.job(s.job_id), history = events.get(s.job_id) || [];
    const outcomes = history.filter(e => (e.at < s.until || (e.at === s.until && e.seq < s.untilSeq))
      && (e.at > s.at || (e.at === s.at && e.seq > s.seq)));
    const status = outcomes.filter(e => e.kind === 'status').at(-1)?.d.status;
    const statuses = new Set(outcomes.filter(e => e.kind === 'status').map(e => e.d.status));
    // Whose answer it is matters: see answersTo.
    const heard = (answers.get(s.job_id) || []).filter(a => (a.at > s.at || a.at === s.at && (a.seq === null || a.seq > s.seq))
      && (a.at < s.until || a.at === s.until && a.seq !== null && a.seq < s.untilSeq));
    const replied = heard.some(a => a.who === 'employer'), person = heard.some(a => a.who === 'person');
    const before = db.prepare(`SELECT EXISTS(SELECT 1 FROM sends s WHERE s.message_id=m.id AND s.state='sent') AS confirmed
      FROM messages m WHERE m.direction='out' AND m.state='sent' AND m.sent_at<? AND m.job_id=? ORDER BY confirmed DESC LIMIT 1`).get(s.at, s.job_id) as {confirmed: number} | undefined;
    let host = 'unknown'; try { host = new URL(j?.url || '').hostname; } catch {}
    // The mode of the last draft before you applied; the match in the posting's required lines (with today's facts);
    // a referral from someone you reached at the company before applying.
    const draft = history.filter(e => e.kind === 'resume_drafted' && (e.at < s.at || (e.at === s.at && e.seq < s.seq))).at(-1)?.d;
    const sum = requirements(store, s.job_id, true)?.summary;
    const referred = !!db.prepare(`SELECT 1 FROM messages r WHERE r.direction='in' AND r.created_at<=? AND json_extract(r.outreach_evidence,'$.outcome')='referred' AND (
      r.job_id=? OR EXISTS (SELECT 1 FROM messages m WHERE m.job_id=? AND m.contact_id=r.contact_id AND m.direction='out' AND m.state='sent'))`).get(s.at, s.job_id, s.job_id);
    const platform = /greenhouse/.test(host) ? 'Greenhouse' : /myworkday/.test(host) ? 'Workday' : /ashbyhq/.test(host) ? 'Ashby' : /lever\.co/.test(host) ? 'Lever' : /kula/.test(host) ? 'Kula' : host === 'unknown' ? 'unknown' : 'company site';
    // How old the posting was when you applied, and whether you ticked keywords for its resume before then.
    const from = (j as any)?.publishedAt || (j as any)?.firstSeenAt, age = ageBucket(from ? Math.max(0, Math.floor((s.at - from) / 86400000)) : null);
    const picked = history.some(e => e.kind === 'keywords_picked' && e.at <= s.at);
    // Which lane it went through (phase 7): picked and sent by your rule, a job you saved, or one you approved yourself.
    const lane = history.some(e => e.kind === 'lane_c') ? 'C · picked and sent by your rule'
      : (j as any)?.userState === 'saved' ? 'A · hand-picked (saved)' : 'B · you approved it';
    const trial = trialFrom === null || s.at < trialFrom ? 'sent before the trial' : history.some(e => e.kind === 'best_pick' && e.at <= s.at) ? 'best fits' : 'everything else since it began';
    return {at: s.at, role: roleOf(j), platform, age, lane, trial, keywords: picked ? 'keywords ticked' : 'no keywords ticked', mode: draft ? draft.mode || 'drafted before modes' : 'no Studio draft', referral: referred ? 'referred' : 'no referral',
      match: !sum?.required ? 'no required section read' : sum.requiredMet === sum.required ? 'every required line' : 2 * sum.requiredMet >= sum.required ? 'half or more' : 'under half',
      outreach: before?.confirmed ? 'prior outreach confirmed by Gmail' : before ? 'prior outreach reported by you' : 'applied cold',
      replied, person, closed: ['offer', 'rejected', 'withdrawn', 'archived'].includes(status), interview: statuses.has('interviewing') || statuses.has('offer'), offer: statuses.has('offer'), rejected: status === 'rejected'};
  });
  const group = (list: typeof rows) => { const n = list.length, c = (k: keyof (typeof rows)[0]) => list.filter(r => r[k]).length;
    return {n, replied: c('replied'), person: c('person'), interview: c('interview'), offer: c('offer'), rejected: c('rejected'), replyRate: n ? Math.round(100 * c('replied') / n) : null, interviewRate: n ? Math.round(100 * c('interview') / n) : null, tooFew: n < SMALL}; };
  const by = (key: (r: (typeof rows)[0]) => string) => Object.fromEntries([...new Set(rows.map(key))].map(k => [k, group(rows.filter(r => key(r) === k))]));
  const weeks = Object.fromEntries([...Array(8)].map((_, i) => { const start = weekAgo(i, now), end = i ? weekAgo(i - 1, now) : now + 1; return [new Date(start).toISOString().slice(0, 10), rows.filter(r => r.at >= start && r.at < end).length]; }).reverse());
  const startupOutreach = db.prepare(`WITH first_outreach AS (
      SELECT m.*, row_number() OVER (PARTITION BY m.contact_id ORDER BY m.sent_at,m.rowid) AS seq FROM messages m
      WHERE m.direction='out' AND m.state='sent' AND m.sent_at IS NOT NULL AND m.contact_id IS NOT NULL),
    outcomes AS (
      SELECT m.id, j.id AS job_id,
        EXISTS(SELECT 1 FROM job_events e WHERE e.job_id=j.id AND e.kind IN ('submitted','submitted_earlier') AND e.created_at>=m.sent_at) AS applied,
        EXISTS(SELECT 1 FROM job_events e WHERE e.job_id=j.id AND e.kind='status' AND e.created_at>=m.sent_at AND json_extract(e.details_json,'$.status') IN ('interviewing','offer')) AS interviewed
      FROM first_outreach m JOIN contacts c ON c.id=m.contact_id LEFT JOIN targets t ON t.company_key=c.company_key
      JOIN jobs j ON j.id=coalesce(m.job_id,t.linked_job_id) WHERE m.seq=1)
    SELECT json_extract(m.outreach_evidence,'$.leadKind') AS source, count(*) AS contacted,
      sum(EXISTS(SELECT 1 FROM messages r WHERE r.contact_id=m.contact_id AND r.direction='in' AND r.created_at>=m.sent_at)) AS replied,
      sum(EXISTS(SELECT 1 FROM messages r WHERE r.contact_id=m.contact_id AND r.direction='in' AND r.created_at>=m.sent_at
        AND json_extract(r.outreach_evidence,'$.outcome') IN ('qualified','referred'))) AS qualified,
      sum(EXISTS(SELECT 1 FROM messages r WHERE r.contact_id=m.contact_id AND r.direction='in' AND r.created_at>=m.sent_at
        AND json_extract(r.outreach_evidence,'$.outcome')='referred')) AS referred,
      count(DISTINCT CASE WHEN o.applied THEN o.job_id END) AS applications,
      count(DISTINCT CASE WHEN o.applied AND o.interviewed THEN o.job_id END) AS interviews
    FROM first_outreach m LEFT JOIN outcomes o ON o.id=m.id
    WHERE m.seq=1 AND source IS NOT NULL GROUP BY source ORDER BY contacted DESC, source`).all();
  const outreachByChannel = db.prepare(`WITH first_contact AS (
      SELECT contact_id, channel, min(coalesce(sent_at, created_at)) AS sent
      FROM messages WHERE direction='out' AND state='sent' AND contact_id IS NOT NULL
      GROUP BY contact_id, channel
    ), outcomes AS (
      SELECT f.channel, f.contact_id, max(r.id IS NOT NULL) AS replied,
        max(CASE WHEN json_extract(r.outreach_evidence,'$.outcome') IN
          ('qualified','referral_offered','referred','screen') THEN 1 ELSE 0 END) AS useful,
        max(CASE WHEN json_extract(r.outreach_evidence,'$.outcome')='referral_offered' THEN 1 ELSE 0 END) AS offered,
        max(CASE WHEN json_extract(r.outreach_evidence,'$.outcome')='referred' THEN 1 ELSE 0 END) AS confirmed,
        max(CASE WHEN json_extract(r.outreach_evidence,'$.outcome')='screen' THEN 1 ELSE 0 END) AS screens
      FROM first_contact f LEFT JOIN messages r ON r.contact_id=f.contact_id
        AND r.channel=f.channel AND r.direction='in' AND r.created_at>=f.sent
      WHERE f.sent<=? GROUP BY f.channel, f.contact_id
    )
    SELECT channel, count(*) AS contacted, sum(replied) AS replied, sum(useful) AS useful,
      sum(offered) AS offered, sum(confirmed) AS confirmed, sum(screens) AS screens
    FROM outcomes GROUP BY channel ORDER BY channel`).all(now - 14 * DAY);
  const byMode = by(r => r.mode), byRole = by(r => r.role);
  const cohorts = Object.fromEntries([7, 14, 30].map(days => [days, {
    ...group(rows.filter(r => r.at <= now - days * DAY)), days,
    pending: rows.filter(r => r.at > now - days * DAY && !r.replied && !r.interview && !r.closed).length,
  }]));
  const mature = rows.filter(r => r.at <= now - 14 * DAY);
  const matureModes = ['truthful', 'balanced', 'aggressive'].map(mode => ({mode, g: group(mature.filter(r => r.mode === mode))})).filter(x => !x.g.tooFew);
  // Compare only modes with time to hear back; a tie or silence is no reason to change the default.
  const ranked = matureModes.sort((a, b) => (b.g.interviewRate ?? 0) - (a.g.interviewRate ?? 0) || (b.g.replyRate ?? 0) - (a.g.replyRate ?? 0));
  const best = ranked[0], second = ranked[1];
  const modePick = best && second && ((best.g.interviewRate ?? 0) > (second.g.interviewRate ?? 0)
    || ((best.g.interviewRate ?? 0) === (second.g.interviewRate ?? 0) && (best.g.replyRate ?? 0) > (second.g.replyRate ?? 0))) ? best : null;
  return {all: group(rows), distinctJobs: new Set(subs.map(s => s.job_id)).size, byPlatform: by(r => r.platform), byOutreach: by(r => r.outreach), byMode, byRole, byMatch: by(r => r.match), byReferral: by(r => r.referral),
    byAge: by(r => r.age), byKeywords: by(r => r.keywords), byLane: by(r => r.lane), byTrial: trialFrom === null ? {} : by(r => r.trial),
    cohorts, modePick: modePick && {mode: modePick.mode, ...modePick.g, tentative: true, minimumAgeDays: 14}, submittedPerWeek: weeks, startupOutreach, outreachByChannel, pilot: applicationPilot(db, now),
    note: `Counts each recorded submission attempt. Outcomes are counted in the window before the next attempt. A reply is the employer's; people answering your own messages are counted apart. Groups under ${SMALL} are too small to compare: treat them as anecdotes, not evidence.`};
}

// The weekly funnel (BACKLOG): collected → relevant → triaged → resume approved → submitted → replied. Per week, each
// stage counts what reached it that week; per source, each stage counts the jobs that source brought in (all time).
export function weekly(store: Store, now = Date.now()) {
  const db = store.db, first = (kinds: string) => new Map((db.prepare(`SELECT job_id, min(created_at) at FROM job_events WHERE kind IN (${kinds}) GROUP BY job_id`).all() as {job_id: string; at: number}[]).map(r => [r.job_id, r.at]));
  const triaged = first("'triage'"), approved = first("'resume_linked'"), sent = submissionAttempts(store, now);
  const submitted = new Set(sent.map(row => row.job_id));
  // The employer's reply; answers to your own messages are apart (counts.ts).
  const replied = repliedAt(store);
  // The source that first listed the job (SQLite takes the bare column from the min() row).
  const source = new Map((db.prepare(`SELECT jl.job_id, s.connector, min(l.first_seen_at) FROM job_listings jl JOIN listings l ON l.id=jl.listing_id JOIN source_documents d ON d.id=l.document_id JOIN sources s ON s.id=d.source_id
    GROUP BY jl.job_id`).all() as {job_id: string; connector: string}[]).map(r => [r.job_id, r.connector]));
  const jobs = store.jobs().map(j => ({id: j.id, at: j.firstSeenAt, relevant: relevantJob(j), source: source.get(j.id) || 'manual'}));
  const stages = (list: typeof jobs) => ({collected: list.length, relevant: list.filter(j => j.relevant).length, triaged: list.filter(j => triaged.has(j.id)).length,
    approved: list.filter(j => approved.has(j.id)).length, submitted: list.filter(j => submitted.has(j.id)).length, replied: list.filter(j => replied.has(j.id)).length});
  const inWeek = (m: Map<string, number>, a: number, b: number) => [...m.values()].filter(t => t >= a && t < b).length;
  // Calendar weeks from Monday (counts.ts), the latest being this week so far; end is exclusive.
  const weeks = [...Array(8)].map((_, i) => { const start = weekAgo(i, now), end = i ? weekAgo(i - 1, now) : now + 1, w = jobs.filter(j => j.at >= start && j.at < end);
    return {week: new Date(start).toISOString().slice(0, 10), collected: w.length, relevant: w.filter(j => j.relevant).length, triaged: inWeek(triaged, start, end),
      approved: inWeek(approved, start, end), submitted: sent.filter(s => s.at >= start && s.at < end).length, replied: inWeek(replied, start, end)}; }).reverse();
  const bySource = [...new Set(jobs.map(j => j.source))].map(s => ({source: s, ...stages(jobs.filter(j => j.source === s))})).sort((a, b) => b.collected - a.collected);
  return {weeks, bySource, total: stages(jobs)};
}

// The weekly review (backlog item 10): what moved in the last 7 days, applications with no answer after 14 days (follow
// up once, or let them go), and resumes you approved a week ago or more but haven't applied with (apply or drop).
export function weeklyReview(store: Store, now = Date.now()) {
  const db = store.db, DAY = 86400000, week = weekStart(now); // this week: since Monday, as everywhere (counts.ts)
  const n = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as {n: number}).n;
  const closed = (jobId: string) => !!db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='status' AND json_extract(details_json,'$.status') IN ('rejected','withdrawn','interviewing','offer')").get(jobId);
  const answered = (jobId: string) => !!db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='reply_received'").get(jobId)
    || !!db.prepare("SELECT 1 FROM messages WHERE job_id=? AND direction='in'").get(jobId);
  const job = (id: string) => { const j: any = store.job(id); return j ? {jobId: id, company: j.company, title: j.title} : null; };
  const subs = db.prepare("SELECT job_id, min(created_at) at FROM job_events WHERE kind IN ('submitted','submitted_earlier') GROUP BY job_id").all() as {job_id: string; at: number}[];
  const stalled = subs.filter(s => s.at <= now - 14 * DAY && !closed(s.job_id) && !answered(s.job_id))
    .map(s => ({...job(s.job_id)!, days: Math.floor((now - s.at) / DAY)})).filter(x => x.company).sort((a, b) => b.days - a.days);
  const approved = db.prepare("SELECT job_id, min(approved_at) at FROM artifacts WHERE approved_at IS NOT NULL GROUP BY job_id").all() as {job_id: string; at: number}[];
  // Only where Pipeline still asks for work: not a role already sent, held for fit, or taken down.
  const open = new Set(pipelineRows(store).filter(r => ['ready', 'needs', 'yourself', 'preparing'].includes(r.tab)).map(r => r.id));
  const unapplied = approved.filter(a => open.has(a.job_id) && a.at <= now - 7 * DAY && !subs.some(s => s.job_id === a.job_id))
    .map(a => ({j: store.job(a.job_id) as any, a})).filter(x => x.j)
    .map(x => ({jobId: x.a.job_id, company: x.j.company, title: x.j.title, days: Math.floor((now - x.a.at) / DAY)})).sort((a, b) => b.days - a.days);
  return {
    week: {submitted: submissionAttempts(store, now).filter(s => s.at >= week).length, sent: n("SELECT count(*) n FROM messages WHERE direction='out' AND state='sent' AND sent_at>=?", week),
      replies: [...repliedAt(store).values()].filter(at => at >= week).length, people: peopleAnswered(store, week),
      interviews: n("SELECT count(DISTINCT job_id) n FROM job_events WHERE kind='status' AND json_extract(details_json,'$.status')='interviewing' AND created_at>=?", week)},
    stalled, unapplied,
  };
}
export function reviewRoutes(app: FastifyInstance, store: Store) { app.get('/api/v1/review', async () => weeklyReview(store)); app.get('/api/v1/odds', async () => odds(store)); }

// The odds meter (docs/archive/STEADY-APPLYING.md phase 9): what you sent this week and what that is worth in
// interviews, so silence reads as the market. About 3% of applications led to an interview in 2026 data (Huntr Q3
// 2026; vendor data, not split by entry level) until you have sent 200; then your own rate replaces it.
export const MARKET_RATE = 0.03, OWN_AFTER = 200;
export function odds(store: Store, now = Date.now()) {
  const db = store.db, week = new Date(now); week.setHours(0, 0, 0, 0); week.setDate(week.getDate() - ((week.getDay() + 6) % 7)); // since Monday
  const sent = submissionAttempts(store, now);
  const firstInterview = db.prepare(`SELECT min(created_at) at FROM job_events WHERE job_id=? AND kind='status'
    AND json_extract(details_json,'$.status') IN ('interviewing','offer')
    AND (created_at,rowid)>(?,?) AND (created_at,rowid)<(?,?)`);
  const interviews = sent.flatMap(s => {
    const at = (firstInterview.get(s.job_id, s.at, s.seq, s.until, s.untilSeq) as {at: number | null}).at;
    return at === null ? [] : [at];
  });
  const own = sent.length >= OWN_AFTER, rate = own ? interviews.length / sent.length : MARKET_RATE;
  const thisWeek = sent.filter(s => s.at >= week.getTime()).length;
  return {thisWeek, total: sent.length, interviews: interviews.length, interviewsThisWeek: interviews.filter(at => at >= week.getTime()).length,
    rate, own, expectedThisWeek: Math.round(thisWeek * rate * 10) / 10, usualThisWeek: Math.round(thisWeek * MARKET_RATE * 10) / 10, expectedTotal: Math.round(sent.length * rate * 10) / 10, untilOwn: Math.max(0, OWN_AFTER - sent.length)};
}

export function insightRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/jobs/:id/interview', async req => interviewPacket(store, (req.params as any).id));
  app.post('/api/v1/jobs/:id/interview/notes', {schema: {body: {type: 'object', additionalProperties: false, required: ['round', 'note'], properties: {round: {type: 'integer', minimum: 1, maximum: 20}, note: {type: 'string', minLength: 1, maxLength: 8000}, at: {type: 'number'}}}}}, async req => {
    const jobId = (req.params as any).id, b = req.body as any; store.job(jobId) || fail('Job not found.', 404);
    const nid = id(); store.db.prepare('INSERT INTO interview_notes (id,job_id,round,at,note,created_at) VALUES (?,?,?,?,?,?)').run(nid, jobId, b.round, b.at ?? null, b.note, Date.now());
    return {id: nid};
  });
  app.get('/api/v1/insights', async () => ({...funnel(store), weekly: weekly(store)}));
  // Reports' first open after a restart spent ~2 s filling the requirement summaries; fill them a minute after start instead.
  setTimeout(() => { try { funnel(store); } catch {} }, 60_000).unref();
  app.get('/api/v1/insights/wordings', async () => ({rows: wordingResults(store), enough: ENOUGH}));
  app.get('/api/v1/insights/sure', async () => ({rows: howSure(store), few: FEW}));
  // What each rule stopped in the last 7 days (rules.ts), so a rule that costs more than it protects is seen.
  app.get('/api/v1/insights/rules', async () => ruleCost(store));
  // Autofill in numbers: every Fill by site (how many ended with no required question open, and what was left most),
  // and on request the replay of today's answer logic over every form read.
  app.get('/api/v1/insights/fills', async req => {
    const days = Number((req.query as any).days) || 30, since = Date.now() - days * 86400000;
    const site = (u: string) => { try { const h = new URL(u).hostname; return /greenhouse/.test(h) ? 'Greenhouse' : /myworkday/.test(h) ? 'Workday' : /ashby/.test(h) ? 'Ashby' : /lever\.co/.test(h) ? 'Lever' : /kula/.test(h) ? 'Kula' : h.replace(/^www\./, ''); } catch { return 'unknown'; } };
    const by = new Map<string, {site: string; fills: number; complete: number; leftForYou: number; open: Map<string, number>}>();
    for (const e of store.db.prepare("SELECT details_json d FROM job_events WHERE kind='autofill' AND created_at>=?").all(since) as {d: string}[]) {
      const f = JSON.parse(e.d), s = site(f.url || ''), b = by.get(s) || {site: s, fills: 0, complete: 0, leftForYou: 0, open: new Map()};
      // A recipe's run is one step inside a Fill, logged on its own: not a Fill. A Fill is complete only when it
      // reported zero required fields open; no count (a stopped run, an older log) is unknown, never complete.
      if (f.summary?.recipe) continue;
      b.fills++; if (f.summary?.requiredOpen === 0) b.complete++; b.leftForYou += f.summary?.needsYou || 0;
      for (const o of f.open || []) { const k = norm(String(o).split(/: (answer it|your kb says|no answer|checkboxes)/i)[0]).slice(0, 70); b.open.set(k, (b.open.get(k) || 0) + 1); }
      by.set(s, b);
    }
    return {days, sites: [...by.values()].sort((a, b) => b.fills - a.fills).map(b => ({site: b.site, fills: b.fills, complete: b.complete, leftForYou: b.leftForYou,
      top: [...b.open].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([label, n]) => ({label, n}))}))};
  });
  app.get('/api/v1/insights/forms', async () => { const r = await fillReplay(store);
    return {forms: r.forms.length, complete: r.complete, afterOnce: r.afterOnce, afterOnceAndTicks: r.afterOnceAndTicks, reusable: r.reusable, top: r.top.slice(0, 12)}; });
  // An interview round as a calendar file (any calendar app opens it). Times are written in UTC, so the event lands at
  // the same moment in every time zone. No calendar permission is needed.
  app.get('/api/v1/jobs/:id/interview/:note.ics', async (req, reply) => {
    const {id: jobId, note} = req.params as any, n = store.db.prepare('SELECT * FROM interview_notes WHERE id=? AND job_id=?').get(note, jobId) as any;
    if (!n?.at) return reply.code(404).send({error: 'That round has no time.'});
    const j = store.job(jobId), utc = (t: number) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/[,;]/g, m => `\\${m}`).replace(/\r?\n/g, '\\n');
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//JobSearch Studio//EN', 'BEGIN:VEVENT', `UID:${n.id}@jobsearch-studio.local`, `DTSTAMP:${utc(Date.now())}`,
      `DTSTART:${utc(n.at)}`, `DTEND:${utc(n.at + 45 * 60000)}`, `SUMMARY:${esc(`Interview round ${n.round}: ${j?.company || ''} · ${j?.title || ''}`)}`,
      `DESCRIPTION:${esc(`${n.note}\n\nPrep: http://127.0.0.1:4328/#application/${jobId}/interview`)}`, 'BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', 'DESCRIPTION:Interview in 30 minutes', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    reply.header('content-type', 'text/calendar; charset=utf-8').header('content-disposition', `attachment; filename="interview-${(j?.company || 'job').replace(/\W+/g, '-')}-round-${n.round}.ics"`);
    return ics + '\r\n';
  });
}
