import type {Job} from '../../../packages/contracts/src/index.ts';
import type {Store} from './store.ts';
import {careerOf} from './classify.ts';
import {dispatchStatus, latestRun, nextOf, stoppedBy, type Dispatch} from './auto-dispatch.ts';
import {dueSay, packetReviewStatus, targetOf} from './auto.ts';
import {coverRequirement, approvedCover} from './cover.ts';
import {takenDown, tabOf, type Tab} from './pipeline.ts';
import {sentRoleTwins, stagesOf} from './stage.ts';
import {draftFilesPresent, resumesToApprove} from './studio.ts';

const labels: Record<Tab, string> = {
  preparing: 'Being prepared', resume: 'Resume to approve', ready: 'Ready to fill', needs: 'Needs you',
  yourself: 'Apply yourself', held: 'Held for fit', twin: 'Already sent: same role', submitted: 'Submitted', interviewing: 'Interviews and offers', closed: 'Closed',
};
type Step = {say: string; section: 'resume' | 'fit' | 'answers' | 'cover' | 'packet' | 'people' | 'tracking' | 'interview'; again?: boolean};
type Queue = {job_id: string; state: string; reason: string | null; due_at: number | null; updated_at: number};
type DraftTask = {job_id: string; state: string; created_at: number; last_error_json: string | null};

export function applicationStates(store: Store, jobs: Job[], drafts = resumesToApprove(store, jobs.map(j => j.id))) {
  const ids = jobs.map(j => j.id), key = JSON.stringify(ids), db = store.db;
  const stages = stagesOf(store, ids), twins = sentRoleTwins(store, ids);
  const subset = 'IN (SELECT value FROM json_each(?))';
  const queue = new Map((db.prepare(`SELECT job_id,state,reason,due_at,updated_at FROM auto_apply WHERE job_id ${subset}`).all(key) as Queue[])
    .map(r => [r.job_id, r]));
  const receipts = new Map((db.prepare(`SELECT * FROM auto_dispatches WHERE job_id ${subset} AND state IN ('pending','unknown')
    ORDER BY armed_at`).all(key) as Dispatch[]).map(r => [r.job_id, dispatchStatus(r)]));
  const tasks = new Map((db.prepare(`SELECT t.entity_id job_id,t.state,t.created_at,t.last_error_json FROM tasks t
    WHERE t.kind='tailor' AND t.entity_id ${subset} AND t.rowid=(SELECT e.rowid FROM tasks e
      WHERE e.kind='tailor' AND e.entity_id=t.entity_id ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1)`).all(key) as DraftTask[])
    .map(r => [r.job_id, r]));
  const last = db.prepare(`SELECT details_json,created_at FROM job_events WHERE job_id=? AND kind=?
    ORDER BY created_at DESC,rowid DESC LIMIT 1`);
  const event = (jobId: string, kind: string) => {
    const r = last.get(jobId, kind) as {details_json: string; created_at: number} | undefined;
    return r && {...JSON.parse(r.details_json), at: r.created_at};
  };
  const approved = db.prepare('SELECT 1 FROM artifacts WHERE job_id=? AND approved_at IS NOT NULL');
  const fill = db.prepare(`SELECT details_json FROM job_events WHERE job_id=? AND kind='autofill'
    AND json_extract(details_json,'$.summary.recipe') IS NULL ORDER BY created_at DESC,rowid DESC LIMIT 1`);
  return new Map(jobs.map(job => {
    const id = job.id, stage = stages.get(id)!, auto = queue.get(id), dispatch = receipts.get(id);
    const toApprove = drafts.has(id), career = careerOf(job).status;
    const twin = twins.get(id), tab = tabOf({stage: stage.stage, auto: auto?.state ?? null, reason: auto?.reason, dispatch, career, toApprove, twin: !!twin, gone: takenDown(job)});
    // Closed because the posting went, not by a status of yours.
    const gone = tab === 'closed' && !['rejected', 'withdrawn', 'archived'].includes(stage.stage);
    const working = auto && ['running','scheduled'].includes(auto.state);
    const decide = (): Step => {
      if (dispatch) return {section: 'tracking', say: dispatch.state === 'outcome_unknown'
        ? 'Submission outcome unknown. Check the employer page or confirmation email before applying again.'
        : 'Confirmation pending. Check the employer page or confirmation email before applying again.'};
      if (gone) return {section: 'fit', say: 'The posting was taken down. This application comes back by itself if it is listed again.'};
      if (tab === 'closed') return {section: 'tracking', say: stage.label};
      if (tab === 'interviewing') return {section: 'interview', say: stage.label};
      if (tab === 'submitted') return {section: 'people', say: 'Log a reply or follow up.'};
      if (twin && tab === 'twin') return {section: 'fit', say: `You already sent this role as "${twin.title}"${twin.location ? ` (${twin.location})` : ''}. Mark it a different opening under Review possible duplicates, apply again, or skip it.`};
      if (tab === 'held') return {section: 'fit', say: 'Held for fit. Review the posting and its eligibility.'};
      if (job.userState === 'dismissed') return {section: 'fit', say: 'Restore this skipped job to continue.'};
      // Match Pipeline's resume precedence before an old Fill stop.
      if (toApprove) return {section: 'resume', say: 'Review and approve the resume.'};
      if (tab === 'yourself') return {section: 'packet', say: 'Open the employer page and finish the application yourself.'};
      if (working) return {section: 'packet', say: auto.state === 'running' ? 'Studio is filling the application.'
        : `Auto-apply: ${dueSay(store, auto.due_at)}.`};
      if (!approved.get(id)) {
        const draft = event(id, 'resume_drafted'), task = tasks.get(id);
        if (task && ['queued','running'].includes(task.state))
          return {section: 'resume', say: task.state === 'queued' ? 'Waiting to write the resume.' : 'Studio is writing the resume.'};
        if (task?.state === 'failed' && task.created_at >= (draft?.at || 0))
          return {section: 'resume', say: 'Resume preparation stopped. Open Resume to see the error and retry.'};
        if (draft && !draftFilesPresent(draft.dir)) return {section: 'resume', say: 'Draft files are missing. Write a new draft to continue.'};
        if (event(id, 'triage')?.verdict === 'SKIP') return {section: 'fit', say: 'Review why the fit check skipped this posting.'};
        return {section: 'resume', say: 'Prepare the resume.'};
      }
      if (auto?.state === 'waiting_outreach') return {section: 'people', say: 'Reach out first. Studio fills the form after outreach is recorded.'};
      if (auto?.state === 'left_for_you' && /cover letter/i.test(auto.reason || '') && coverRequirement(store, id) === 'required' && !approvedCover(store, id))
        return {section: 'cover', say: 'Review the cover letter required by this form.'};
      if (auto?.state === 'left_for_you' && /required|unanswered|questions?/i.test(auto.reason || ''))
        return {section: 'answers', say: `${auto.reason}. Open Questions, then Fill again.`};
      const packet = (auto?.state === 'would_submit' || auto?.state === 'left_for_you') ? packetReviewStatus(store, id) : null;
      if (packet) return {section: 'packet', say: packet.stale ? 'The posting or attachments changed. Run Fill again.' :
        packet.approved ? 'Packet approved. Open it to choose how to submit.' : 'Review what will be sent.'};
      if (auto?.state === 'left_for_you') { const run = latestRun(store, id), todo = run?.code && stoppedBy(run, auto.updated_at) ? nextOf(run, targetOf(store, id).key) : null;
        return {section: 'packet', say: todo ? `${todo.say}.` : auto.reason || 'Review the form before running Fill again.', ...(todo && !todo.again ? {again: false} : {})}; }
      const row = fill.get(id) as {details_json: string} | undefined, f = row && JSON.parse(row.details_json);
      const required = f?.summary?.requiredOpen ?? f?.open?.length ?? 0;
      if (required > 0) return {section: 'answers', say: `Answer the ${required} required question${required === 1 ? '' : 's'} from the last Fill.`};
      if (coverRequirement(store, id) === 'required' && !approvedCover(store, id))
        return {section: 'cover', say: 'Review the cover letter required by this form.'};
      return {section: 'packet', say: f || auto?.state === 'would_submit'
        ? 'Review the filled form on the employer page.' : 'Open the employer page and press Fill.'};
    };
    return [id, {stage, tab, autoState: auto?.state ?? null, working: !!working || ['queued','running'].includes(tasks.get(id)?.state || ''), label: gone ? 'Posting taken down' : tab === 'closed' || tab === 'interviewing' ? stage.label : labels[tab], next: decide()}] as const;
  }));
}
