// One handoff when a run stops (docs/UNIVERSAL-APPLYING.md §4.6): where it stopped, why, the one thing to do now, every
// question already known, and what happens then. Worked out from the run's record each time it is asked for, so a restart
// loses nothing and nothing here can go stale. Names and codes only, never what a field holds.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import type {RunCode} from '../../../packages/contracts/src/run-codes.ts';
import {autoMode, targetOf} from './auto.ts';
import {lastStage, latestRun, NEXT, nextOf, stoppedBy, unresolvedDispatch, type Next} from './auto-dispatch.ts';
import {openRows} from './forms.ts';

export async function handoffOf(store: Store, jobId: string) {
  const {db} = store, run = latestRun(store, jobId), pending = unresolvedDispatch(store, jobId);
  const row = db.prepare('SELECT state,updated_at FROM auto_apply WHERE job_id=?').get(jobId) as {state: string; updated_at: number} | undefined;
  const sent = db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(jobId);
  if (!run?.ended_at || !run.code || sent || (!pending && !['left_for_you', 'would_submit'].includes(row?.state || ''))) return null;
  // A submission nobody could confirm comes before anything else the run said. "It wasn't sent" is your word: the record
  // stays Maybe, and the job is yours to run again, by itself never.
  const settled = !pending && run.submit !== 'no';
  if (!pending && !settled && !stoppedBy(run, row!.updated_at)) return null; // it waits for something newer than this run
  const code: RunCode = pending ? 'submit_unknown' : run.code as RunCode;
  const what: Next = settled ? {next: 'page', say: 'You said it wasn’t sent. Check the employer’s page before you run it again', again: true} : pending ? NEXT.submit_unknown : nextOf(run, targetOf(store, jobId).key);
  const fill = db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='autofill' AND created_at>=? ORDER BY rowid DESC LIMIT 1").get(jobId, run.started_at) as {d: string} | undefined;
  const all = (fill && JSON.parse(fill.d).summary?.fields || []) as {id: string; label: string; status?: string; state?: string; read?: string}[];
  const fields = all.filter(f => f.state === 'invalid' || ['failed', 'changed'].includes(f.status || '')).map(f => ({id: f.id, label: f.label, why: f.state === 'invalid' ? 'the page refuses it' : 'the page didn’t keep it'}));
  const questions = what.next === 'sent' || what.next === 'none' ? [] : (await openRows(store, jobId).catch(() => [])).map((r: {label: string; page?: boolean; sensitive?: boolean}) => ({label: r.label, page: !!r.page, sensitive: !!r.sensitive}));
  // Answered since: the only thing left is to run it again.
  const done = what.next === 'answer' && fill && !questions.length && !fields.length;
  const mine = run.browser === 'chrome', again = what.again && !pending;
  return {
    jobId, runId: run.id, at: run.ended_at, code, detail: pending ? null : run.detail ?? null, reason: run.reason, stage: lastStage(run), submit: run.submit,
    browser: run.browser, next: done ? 'again' as const : what.next, say: done ? 'Every question is answered: run it again' : what.say, questions, fields, again,
    // Only in the browser it ran in, and only while it is still the same page (background.js checks that itself).
    show: mine && !pending && what.next !== 'none' && code !== 'identity_conflict', url: targetOf(store, jobId).url || store.job(jobId)?.url || null,
    // From Studio's own browser the page is gone, with any sign-in on it: your Chrome opens it again and starts over.
    chrome: again && !mine && autoMode(store) !== 'off',
    then: what.next === 'sent' ? 'Studio does nothing more on this job until you say which it was.' : !again ? ''
      : mine ? 'On that page, press Fill in the side panel to go on: Studio checks the job again, fills what is empty, and keeps what you changed. Run it again instead and it starts on a new page.'
        : 'The page in Studio’s browser is closed, and anything done on it is gone. Studio checks everything again from the start.',
  };
}

export function handoffRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/jobs/:id/handoff', async (req, reply) => {
    const id = (req.params as {id: string}).id;
    if (!store.job(id)) return reply.code(404).send({error: 'Job not found.'});
    return {handoff: await handoffOf(store, id)};
  });
}
