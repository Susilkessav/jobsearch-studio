// What Studio deletes after a few days. Working
// copies go once the record that matters exists; nothing here touches an approved resume (a copy lives in artifacts/),
// a saved answer, a submitted application's packet or receipts, or a sent message's date, person and kind.
// Daily from the worker; `apply: false` only counts.
import {existsSync, readdirSync, readFileSync, rmSync, statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, resolve, sep} from 'node:path';
import type {Store} from './store.ts';
import {ROOT} from './studio.ts';

const DAY = 86400000;
export function cleanup(store: Store, {now = Date.now(), root = ROOT, apply = true} = {}) {
  const db = store.db, all = <T = any>(sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as T[];
  const count = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as {n: number}).n;
  const out: Record<string, number> = {};
  // A job's facts for every rule: when it was dismissed, whether it was submitted, whether a resume was approved.
  const SUBMITTED = "EXISTS (SELECT 1 FROM job_events s WHERE s.job_id=j.id AND s.kind='submitted')";
  const DISMISSED = (days: number) => `j.id IN (SELECT job_id FROM job_user_state WHERE state='dismissed' AND updated_at<${now - days * DAY})`;
  const CLOSED = `(${DISMISSED(0)} OR (SELECT json_extract(details_json,'$.status') FROM job_events e WHERE e.job_id=j.id AND e.kind='status' ORDER BY created_at DESC, rowid DESC LIMIT 1) IN ('rejected','withdrawn','archived','closed'))`;
  // Jobs whose templates the writer keeps ready (outreach.ts prewrite): saved, an approved resume, or queued. Deleting
  // theirs would only have them written again.
  const WORKED = "(j.id IN (SELECT job_id FROM job_user_state WHERE state='saved') OR j.id IN (SELECT job_id FROM artifacts WHERE approved_at IS NOT NULL) OR j.id IN (SELECT job_id FROM auto_apply WHERE state<>'removed'))";

  // Resume drafts (data/resumes). Only folders under data/resumes are ever removed.
  const resumes = resolve(root, 'data', 'resumes') + sep, gone = (dir: string) => {
    const p = resolve(root, dir); if (!p.startsWith(resumes) || !existsSync(p)) return 0;
    if (apply) rmSync(p, {recursive: true, force: true}); return 1; };
  const draftsOf = (jobId: string) => all<{dir: string}>("SELECT json_extract(details_json,'$.dir') dir, max(created_at) at FROM job_events WHERE job_id=? AND kind='resume_drafted' AND json_extract(details_json,'$.dir') IS NOT NULL GROUP BY dir ORDER BY at DESC", jobId).map(r => r.dir);
  const texSha = (dir: string) => { try { return createHash('sha256').update(readFileSync(resolve(root, dir, 'main.tex'))).digest('hex'); } catch { return null; } };
  out.resumeDismissed = out.resumeOld = out.resumeSubmitted = 0;
  for (const {id} of all<{id: string}>(`SELECT j.id FROM jobs j WHERE ${DISMISSED(3)} AND NOT ${SUBMITTED} AND NOT EXISTS (SELECT 1 FROM artifacts a WHERE a.job_id=j.id AND a.approved_at IS NOT NULL)`))
    for (const d of draftsOf(id)) out.resumeDismissed += gone(d);
  // Open jobs keep their newest two drafts (Review resumes shows the current one and the one before).
  for (const {id} of all<{id: string}>(`SELECT j.id FROM jobs j WHERE j.id NOT IN (SELECT job_id FROM job_user_state WHERE state='dismissed') AND NOT ${SUBMITTED}`))
    for (const d of draftsOf(id).slice(2)) out.resumeOld += gone(d);
  // A week after submitting, only the draft that became the approved resume stays (or the newest, if none matches).
  for (const {id} of all<{id: string}>(`SELECT j.id FROM jobs j WHERE EXISTS (SELECT 1 FROM job_events s WHERE s.job_id=j.id AND s.kind='submitted' AND s.created_at<${now - 7 * DAY})`)) {
    const dirs = draftsOf(id), approved = new Set(all<{t: string}>('SELECT tex_sha256 t FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL', id).map(r => r.t));
    const keep = dirs.find(d => approved.has(texSha(d) || '')) ?? dirs[0];
    for (const d of dirs) if (d !== keep) out.resumeSubmitted += gone(d);
  }

  // Posting text files of dismissed jobs (the posting stays in the database; the file is rewritten when needed).
  out.postingFiles = 0;
  const jds = join(root, 'data', 'jds');
  if (existsSync(jds)) {
    const keepPrefix = new Set(all<{p: string}>(`SELECT substr(j.id,1,8) p FROM jobs j WHERE NOT ${DISMISSED(3)} OR ${SUBMITTED}`).map(r => r.p));
    for (const f of readdirSync(jds)) { const p = /_([0-9a-f]{8})_jd\.txt$/.exec(f)?.[1]; if (p && !keepPrefix.has(p)) { if (apply) rmSync(join(jds, f), {force: true}); out.postingFiles++; } }
  }

  // LinkedIn drafts never sent, after 14 days (✦ Studio draft makes a new one at once); never one a send or follow-up names.
  const UNSENT = `FROM messages m WHERE m.channel='linkedin' AND m.state='draft' AND m.created_at<${now - 14 * DAY} AND NOT EXISTS (SELECT 1 FROM sends s WHERE s.message_id=m.id) AND NOT EXISTS (SELECT 1 FROM followups f WHERE f.message_id=m.id)`;
  out.unsentDrafts = count(`SELECT count(*) n ${UNSENT}`); if (apply) db.prepare(`DELETE FROM messages WHERE id IN (SELECT m.id ${UNSENT})`).run();
  // Sent messages on a closed job with no reply, after 90 days: the text goes; date, person and kind stay (limits and
  // reply rates read those). Opening the conversation on LinkedIn again puts the real text back.
  const QUIET = `FROM messages m JOIN jobs j ON j.id=m.job_id WHERE m.direction='out' AND m.state='sent' AND m.body!='' AND m.sent_at<${now - 90 * DAY} AND ${CLOSED}
    AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.direction='in' AND ((m.contact_id IS NOT NULL AND r.contact_id=m.contact_id) OR r.job_id=m.job_id))`;
  out.sentText = count(`SELECT count(*) n ${QUIET}`); if (apply) db.prepare(`UPDATE messages SET body='' WHERE id IN (SELECT m.id ${QUIET})`).run();

  // Job events that are working copies: templates of jobs not taken, form reads and answer drafts of dismissed jobs,
  // and every form read but the newest (Fill, the sheet and Needs you read only the newest).
  const del = (key: string, where: string) => { out[key] = count(`SELECT count(*) n FROM job_events e JOIN jobs j ON j.id=e.job_id WHERE ${where}`);
    if (apply) db.prepare(`DELETE FROM job_events WHERE id IN (SELECT e.id FROM job_events e JOIN jobs j ON j.id=e.job_id WHERE ${where})`).run(); };
  del('templates', `e.kind='outreach_templates' AND NOT ${SUBMITTED} AND (${DISMISSED(14)} OR (e.created_at<${now - 30 * DAY} AND NOT ${DISMISSED(0)} AND NOT ${WORKED}))`);
  del('formReadsDismissed', `e.kind IN ('answer_drafts','form_schema') AND ${DISMISSED(7)} AND NOT ${SUBMITTED}`);
  del('formReadsOld', `e.kind='form_schema' AND e.id != (SELECT n.id FROM job_events n WHERE n.job_id=e.job_id AND n.kind='form_schema' ORDER BY n.created_at DESC, n.rowid DESC LIMIT 1)`);

  // The exact text sent to a hosted model holds your facts: cleared after 30 days; date, task, model and cost stay.
  out.hostedText = count(`SELECT count(*) n FROM model_calls WHERE sent IS NOT NULL AND at<${now - 30 * DAY}`);
  if (apply) db.prepare('UPDATE model_calls SET sent=NULL WHERE sent IS NOT NULL AND at<?').run(now - 30 * DAY);

  // Auto-apply screenshots (one per job) after 30 days, except runs whose outcome is unknown.
  out.screenshots = 0;
  const shots = join(root, 'data', 'runner', 'shots');
  if (existsSync(shots)) {
    const unknown = new Set(all<{j: string}>("SELECT job_id j FROM auto_dispatches WHERE state='unknown'").map(r => r.j.replace(/[^\w-]/g, '')));
    for (const f of readdirSync(shots)) if (f.endsWith('.png') && !unknown.has(f.slice(0, -4)) && statSync(join(shots, f)).mtimeMs < now - 30 * DAY) { if (apply) rmSync(join(shots, f), {force: true}); out.screenshots++; }
  }
  // The structure of pages a run stopped on: 30 days too.
  out.runPages = 0;
  const pages = join(root, 'data', 'runner', 'pages');
  if (existsSync(pages)) for (const f of readdirSync(pages)) if (f.endsWith('.txt') && statSync(join(pages, f)).mtimeMs < now - 30 * DAY) { if (apply) rmSync(join(pages, f), {force: true}); out.runPages++; }
  return out;
}
