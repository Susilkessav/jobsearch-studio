// Today's rows and Needs you's groups. An application's stage and next step come from the server (application-state.ts), the
// same words on every screen; the copy of those rules that was here went.
export type Step = {say: string; section: string};

// Needs you, one group per application: a question several applications ask is listed under each of them (one
// answer still saves on all). Fewest open questions first, so the application closest to ready is on top.
export type NeedJob = {jobId: string; company: string; title: string; url?: string};
export function needsByApplication<Q extends {key: string; jobs: NeedJob[]}>(questions: Q[]) {
  const groups = new Map<string, {job: NeedJob; questions: Q[]}>();
  for (const q of questions) for (const j of q.jobs) {
    if (!groups.has(j.jobId)) groups.set(j.jobId, {job: j, questions: []});
    groups.get(j.jobId)!.questions.push(q);
  }
  return [...groups.values()].sort((a, b) => a.questions.length - b.questions.length);
}

// One Save per job card (owner's ask): what that press saves. Every question in the card with an answer in its
// box (typed, or Studio's suggestion left as is); a blank box or a question answered on the employer page is left open.
export function answersToSave<Q extends {key: string; value?: string | null; page?: boolean}>(questions: Q[], typed: Record<string, string>) {
  return questions.filter(q => !q.page).map(q => ({q, value: (typed[q.key] ?? q.value ?? '').trim()})).filter(a => a.value);
}

// Today, one row per application: the kinds of work Today listed in separate cards (Auto-apply, ready to
// submit, resumes, started forms, open questions, the last Prepare, resumes to start) merged so each job shows once,
// with one status and one next step. `section` opens the job at that step; `hide` is Today's snooze key, when it has
// one. Most urgent kind first; within a kind, the day plan's jobs first, then the server's order (newest posting first).
export type TodayRow = {stageLabel?: string; jobId: string; company: string; title: string; status: 'Needs you' | 'Ready' | 'Preparing' | 'To start'; step: string; section: string; hide: string | null; group: Group};
// What you do for it (owner: "once the jobs come in it's insanely hard to understand"): Today shows the rows under
// these headings, in this order, so 40 applications read as a few kinds of work, each done in one sitting.
export const GROUPS = ['Check it went out', 'Submit or look it over', 'Answer questions', 'Approve a resume', 'Finish on the employer page', 'Reach out or follow up', 'Studio is working', 'To start'] as const;
export type Group = typeof GROUPS[number];
// By the row's kind (its rank below) and the step it opens: answering wins wherever questions are what's left.
const groupOf = (rank: number, section: string): Group =>
  rank === 0 ? 'Check it went out' : section === 'answers' ? 'Answer questions' : rank <= 2 ? 'Submit or look it over'
  : rank === 4 ? 'Approve a resume' : rank === 3 || rank === 5 ? 'Finish on the employer page'
  : rank === 7 ? 'Reach out or follow up' : rank === 8 ? 'Studio is working' : 'To start';
const AUTO_RANK: Record<string, number> = {confirmation_pending: 0, outcome_unknown: 0, would_submit: 1, left_for_you: 3, waiting_outreach: 7};
// review (/api/v1/review: these were Insights' to-dos): a resume approved a week ago but not used, and a
// submission with no answer in 14+ days that has no follow-up already listed below.
type Review = {stalled?: {jobId: string; company: string; title: string; days: number}[]; unapplied?: {jobId: string; company: string; title: string; days: number}[]} | null;
export function todayRows(t: any, needs?: {questions: {jobs: NeedJob[]}[]} | null, prepared?: {jobs: any[]} | null, review?: Review): TodayRow[] {
  const open = new Map<string, number>(), rows: (TodayRow & {rank: number})[] = [], seen = new Set<string>();
  const snoozed = new Set<string>(t.snoozed || []);
  for (const q of needs?.questions || []) for (const j of q.jobs) open.set(j.jobId, (open.get(j.jobId) || 0) + 1);
  // Rows of Today's own lists carry the server's next step; the others (review, Prepare, questions) say theirs here.
  const add = (rank: number, r: {job_id?: string; jobId?: string; company?: string; title?: string; next?: Step; tab?: string; stageLabel?: string}, status: TodayRow['status'], hide: string | null, own?: Step) => {
    const jobId = (r.job_id || r.jobId)!, next = r.next || own || {say: 'Open the application', section: 'overview'}; if (!jobId || seen.has(jobId)) return;
    if (own && snoozed.has(jobId)) return; // it said the same need again, so a snoozed job came straight back
    seen.add(jobId);
    const {say: step, section} = next;
    if (r.next) rank = section === 'answers' ? 2 : section === 'cover' ? 3 : section === 'resume' && r.tab === 'resume' ? 4 : rank;
    rows.push({rank, stageLabel: r.stageLabel, jobId, company: r.company || '', title: r.title || '', status, step, section, hide, group: groupOf(rank, section)});
  };
  const questions = (jobId: string) => { const n = open.get(jobId) || 0; return `Answer ${n} question${n === 1 ? '' : 's'}`; };
  for (const r of t.auto || []) { const rank = AUTO_RANK[r.state]; if (rank === undefined) continue;
    add(rank === 3 && r.packet_review ? 1 : rank, r, 'Needs you', rank === 0 ? null : 'auto'); }
  for (const r of t.readyToSubmit || []) add(2, r, 'Ready', 'readyToSubmit');
  for (const r of t.yourself || []) add(3, r, 'Needs you', 'yourself');
  for (const r of review?.unapplied || []) add(3, r, 'Needs you', null, {say: `Resume approved ${r.days} days ago: apply this week or skip the job`, section: 'packet'});
  for (const j of prepared?.jobs || []) if (j.status === 'needs you' && /failed|failing/.test(j.steps?.resume || ''))
    add(4, j, 'Needs you', null, {say: `${j.steps.resume}. Open Resume to correct the flagged keywords or facts, then regenerate.`, section: 'resume'});
  for (const r of t.toReview || []) add(4, r, 'Needs you', 'toReview');
  for (const r of t.unfinished || []) add(5, r, 'Needs you', 'unfinished');
  for (const q of needs?.questions || []) for (const j of q.jobs) add(6, j, 'Needs you', null, {say: questions(j.jobId), section: 'answers'});
  const following = new Set((t.followups || []).map((f: any) => f.job_id));
  for (const r of review?.stalled || []) if (!following.has(r.jobId)) add(7, r, 'Needs you', null, {say: `No answer in ${r.days} days: follow up once with someone there, or let it go`, section: 'tracking'});
  for (const j of prepared?.jobs || []) if (j.status === 'working') add(8, j, 'Preparing', null, {say: 'Studio is writing the resume and reading the form', section: 'resume'});
  for (const r of t.needsResume || []) add(9, r, 'To start', 'needsResume');
  // A job already listed for something else still says how many questions it has open.
  for (const r of rows) if (open.has(r.jobId) && !r.step.startsWith('Answer')) r.step += ` · ${questions(r.jobId).replace('Answer ', '')} open`;
  const plan = new Map<string, number>((t.plan?.apply || []).map((x: any, i: number) => [x.jobId, i]));
  const best = (id: string) => plan.get(id) ?? 1e9;
  return rows.sort((a, b) => a.rank - b.rank || best(a.jobId) - best(b.jobId)).map(({rank, ...r}) => r);
}
