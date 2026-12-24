// The flip card (docs/archive/STEADY-APPLYING.md phase 5): one card per application that waits on your approval, showing
// only what you haven't approved before: resume bullets reworded from their approved wording, a letter not from your
// bank, and form answers that are new or drafted. Answers you gave before are counted, not shown. One press approves it
// all through the routes each piece already has (the resume link, the letter, the filled form), then runs it.
import type {FastifyInstance} from 'fastify';
import {existsSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import type {Store} from './store.ts';
import {ROOT, kbJson, resumesToApprove, draftReviewVersion} from './studio.ts';
import {approveChecked} from './checked-approval.ts';
import {buildSheet} from './forms.ts';
import {choiceCheck, needsChoice} from './auto.ts';

const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
const plainTex = (s: string) => s.replace(/\\textbf\{([^}]*)\}/g, '$1').replace(/\\([%&$#_])/g, '$1').replace(/\s+/g, ' ').trim();

// Match the approved line and its complete fact binding; truth checks alone don't approve a rewrite.
export function reworded(tex: string) {
  const binding = (s: string) => [...new Set(s.split(',').map(x => x.trim()).filter(Boolean))].sort().join(',');
  const lines = new Map<string, string[]>();
  for (const f of kbJson('facts.json').facts as any[]) for (const b of f.bullets || []) {
    const key = binding(b.tag || f.id);
    lines.set(key, [...(lines.get(key) || []), plainTex(String(b.text || b))]);
  }
  return [...tex.matchAll(/(?:^|\n)[ \t]*\\item\b[ \t]*([\s\S]*?)(?=\n[ \t]*\\(?:item\b|end\{itemize\})|$)/g)].flatMap(([, item]) => {
    const tag = /^([\s\S]*?)\s*%\s*f:\s*([\w.,\s-]+)\s*$/.exec(item);
    const fact = tag ? binding(tag[2]) : '', now = plainTex(tag ? tag[1] : item), was = lines.get(fact);
    return was?.includes(now) ? [] : [{fact, now, approved: was?.[0] || 'No approved wording for these fact tags.'}];
  });
}

export function flipRoutes(app: FastifyInstance, store: Store) {
  const db = store.db, get = async (url: string) => { const r = await app.inject({url}); return r.statusCode === 200 ? r.json() : null; };
  const post = async (url: string, payload: object) => { const r = await app.inject({method: 'POST', url, payload}); if (r.statusCode >= 400) fail(r.json().error || r.json().message || `${url}: ${r.statusCode}`, r.statusCode); return r.json(); };
  const latest = (jobId: string, kind: string) => { const r = db.prepare('SELECT details_json d, created_at at FROM job_events WHERE job_id=? AND kind=? ORDER BY rowid DESC LIMIT 1').get(jobId, kind) as {d: string; at: number} | undefined; return r ? {...JSON.parse(r.d), at: r.at} : null; };

  type Intent = {texSha256?: string; reviewVersion?: string; letterSha?: string; packetId?: string; run?: boolean};
  type Result = {approved: string[]; ran: boolean; again: boolean; error?: string; step?: string};
  const locks = new Set<string>();
  const saved = db.prepare('SELECT id, intent_json, result_json, done FROM flip_approvals WHERE id=?');
  const remember = db.prepare('UPDATE flip_approvals SET result_json=?,done=? WHERE id=?');
  const pending = db.prepare('SELECT job_id,id,intent_json,result_json FROM flip_approvals WHERE done=0 ORDER BY rowid');
  const linkState = db.prepare('SELECT tex_sha256 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL');
  const readyPacket = db.prepare('SELECT id,approved_at FROM auto_packet_reviews WHERE job_id=?');

  const card = async (jobId: string, toApprove: Set<string>, again: (id: string) => boolean) => {
    const j = store.job(jobId) as any; if (!j) return null;
    const d = latest(jobId, 'resume_drafted'), file = d?.dir ? join(ROOT, d.dir, 'main.tex') : '';
    const resume = toApprove.has(jobId) && existsSync(file) ? (() => { const tex = readFileSync(file, 'utf8'), edit = latest(jobId, 'resume_edited'), q = edit?.at > d.at ? edit : d;
      // The file's own hash, as Review resumes sends it: the link refuses a draft that changed since you looked.
      return {texSha256: createHash('sha256').update(readFileSync(file)).digest('hex'), reviewVersion: draftReviewVersion(d.dir, q.at, j.revision), reworded: reworded(tex), ok: q.ok !== false, fails: q.fails || [], mode: d.mode || null}; })() : null;
    // The letter's checks only when there is a letter to show you (brief=1 otherwise: they cost most of this card).
    let c = await get(`/api/v1/jobs/${jobId}/cover?brief=1`); if (c?.text && !c.approved) c = await get(`/api/v1/jobs/${jobId}/cover`);
    const letter = c?.text && !c.approved ? {text: c.text, textSha: c.textSha, fails: c.checks?.fails || [], fromBank: !!latest(jobId, 'cover_drafted')?.fromBank} : null;
    const p = await get(`/api/v1/jobs/${jobId}/auto/packet`), packet = p?.review && !p.review.approvedAt ? {id: p.review.id} : null;
    if (!resume && !letter && !packet) return null; // nothing to approve: the form sheet isn't read
    const sheet = await buildSheet(store, jobId, {cached: true}).catch(() => null);
    const rows = sheet?.rows || [], fresh = rows.filter((r: any) => r.status === 'ask' || r.status === 'confirm' || r.source === 'model');
    return {jobId, company: j.company, title: j.title, url: j.url || null, resume, letter, packet, again: again(jobId),
      answers: {reused: rows.filter((r: any) => r.status === 'fill' && r.source !== 'model').length,
        fresh: fresh.map((r: any) => ({label: r.label, value: r.value, status: r.status, required: !!r.required, sensitive: !!r.sensitive, note: r.note || null}))}};
  };

  // Up to 20 cards at a time: building one for each of 1,200+ queued jobs took 12 s, again on every refresh,
  // while you see one card at a time. q narrows by company and title on the server, so search still finds any job.
  app.get('/api/v1/flip', async req => {
    const {q = '', limit = '20'} = req.query as {q?: string; limit?: string}, max = Math.min(100, Math.max(1, Number(limit) || 20));
    const words = q.toLowerCase().split(/\s+/).filter(Boolean), fits = (id: string) => { if (!words.length) return true;
      const j = store.job(id), text = `${j?.company || ''} ${j?.title || ''}`.toLowerCase(); return words.every(w => text.includes(w)); };
    let more = false;
    const toApprove = resumesToApprove(store);
    // Every application in the Auto-apply queue (a filled form or a letter may wait on you) and every draft to approve.
    const queued = (db.prepare("SELECT job_id FROM auto_apply WHERE state NOT IN ('removed','submitted')").all() as {job_id: string}[]).map(r => r.job_id);
    const cards = [], again = choiceCheck(store);
    const interrupted = new Map((pending.all() as {job_id: string; id: string; intent_json: string; result_json: string}[])
      .map(r => [r.job_id, {id: r.id, intent: JSON.parse(r.intent_json), result: JSON.parse(r.result_json)}]));
    // Interrupted approvals first: they must be finished or forgotten.
    for (const id of new Set([...interrupted.keys(), ...queued, ...toApprove])) {
      if (!fits(id)) continue;
      if (cards.length >= max) { more = true; break; }
      const progress = interrupted.get(id), c = await card(id, toApprove, again), j = progress && !c ? store.job(id) : null;
      if (c || j) cards.push({...c || {jobId: id, company: j!.company, title: j!.title, url: j!.url,
        resume: null, letter: null, packet: null, again: again(id), answers: {reused: 0, fresh: []}}, progress});
    }
    // Ready to go first: no new answer to give and nothing failing, so most cards are one press.
    const weight = (c: any) => (c.answers.fresh.some((a: any) => a.required && a.status === 'ask') ? 2 : 0) + (c.resume?.fails.length || c.letter?.fails.length ? 1 : 0);
    return {cards: cards.sort((a, b) => weight(a) - weight(b)), more};
  });

  const HASH = {type: 'string', pattern: '^[0-9a-f]{64}$'};
  app.post('/api/v1/flip/:id/approve', {schema: {body: {type: 'object', additionalProperties: false, properties: {
    texSha256: HASH, reviewVersion: HASH, letterSha: HASH, packetId: {type: 'string', maxLength: 64}, run: {type: 'boolean'}, resumeId: HASH,
  }}}}, async req => {
    const {id: jobId} = req.params as {id: string}, b = req.body as Intent & {resumeId?: string};
    if (!store.job(jobId)) fail('Job not found.', 404);
    const intent: Intent = {texSha256: b.texSha256, reviewVersion: b.reviewVersion, letterSha: b.letterSha, packetId: b.packetId, run: b.run !== false};
    const key = b.resumeId || createHash('sha256').update(JSON.stringify([jobId, intent])).digest('hex');
    let row = saved.get(key) as {intent_json: string; result_json: string; done: number} | undefined;
    if (b.resumeId && (!row || !db.prepare('SELECT 1 FROM flip_approvals WHERE job_id=? AND id=?').get(jobId, key)))
      return fail('Approval was not found for this job.', 404);
    if (row?.done === 2 && b.resumeId) return fail('Review the current card before approving again.', 409);
    if (row?.done === 2) { db.prepare('DELETE FROM flip_approvals WHERE id=?').run(key); row = undefined; }
    if (row?.done) return {ok: true, ...JSON.parse(row.result_json)};
    if (locks.has(jobId)) return fail('This application approval is already in progress.', 409);
    if (!row && !intent.texSha256 && !intent.letterSha && !intent.packetId) return fail('Select something shown on the card.', 400);

    const chosen: Intent = row ? JSON.parse(row.intent_json) : intent;
    const result: Result = row ? JSON.parse(row.result_json) : {approved: [], ran: false, again: false};
    delete result.error; delete result.step;
    locks.add(jobId);
    let step = 'resume';
    const previous = (name: string) => result.approved.includes(name);
    const complete = (name: string) => {
      if (!previous(name)) result.approved.push(name);
      remember.run(JSON.stringify(result), 0, key);
    };
    try {
      if (!row) db.prepare('INSERT INTO flip_approvals VALUES (?,?,?,?,0,?)')
        .run(key, jobId, JSON.stringify(chosen), JSON.stringify(result), Date.now());
      if (chosen.texSha256) {
        const linked = (linkState.get(jobId) as {tex_sha256: string} | undefined)?.tex_sha256;
        if (linked !== chosen.texSha256) {
          if (linked || previous('resume')) fail('The selected resume changed. Review the current draft.', 409);
          const r = await approveChecked(app, jobId, chosen.texSha256, {reviewVersion: chosen.reviewVersion});
          if (r.statusCode !== 200) fail(r.json().message || 'Resume approval failed.', r.statusCode);
        }
        complete('resume');
      }
      step = 'letter';
      if (chosen.letterSha) {
        const cover = await get(`/api/v1/jobs/${jobId}/cover?brief=1`);
        if (cover?.textSha !== chosen.letterSha) fail('The selected letter changed. Review it again.', 409);
        if (!cover.approved) {
          if (previous('letter')) fail('The selected letter is no longer approved. Review it again.', 409);
          await post(`/api/v1/jobs/${jobId}/cover/approve`, {textSha: chosen.letterSha});
        }
        complete('letter');
      }
      step = 'packet';
      if (chosen.packetId) {
        const packet = readyPacket.get(jobId) as {id: string; approved_at: number | null} | undefined;
        if (!packet || packet.id !== chosen.packetId) return fail('The selected packet changed. Review it again.', 409);
        if (packet.approved_at === null) {
          if (previous('form')) fail('The selected packet is no longer approved. Review it again.', 409);
          await post(`/api/v1/jobs/${jobId}/auto/packet`, {id: chosen.packetId, action: 'approve'});
        }
        complete('form');
      }
      step = 'run';
      result.again = needsChoice(store, jobId);
      if (chosen.run && !chosen.packetId && !result.again) {
        await post(`/api/v1/jobs/${jobId}/auto`, {action: 'schedule', approvalId: key});
        result.ran = true;
      }
      remember.run(JSON.stringify(result), 1, key);
      return {ok: true, ...result};
    } catch (e) {
      Object.assign(result, {error: (e as Error).message, step});
      remember.run(JSON.stringify(result), 0, key);
      if (!result.approved.length) throw e;
      return {ok: false, ...result, resumeId: key};
    } finally { locks.delete(jobId); }
  });
  app.post('/api/v1/flip/:id/forget/:approvalId', async req => {
    const {id, approvalId} = req.params as {id: string; approvalId: string};
    if (locks.has(id)) return fail('Wait for the current decision to finish.', 409);
    db.prepare('UPDATE flip_approvals SET done=2 WHERE job_id=? AND id=? AND done=0').run(id, approvalId);
    return {ok: true};
  });

}
