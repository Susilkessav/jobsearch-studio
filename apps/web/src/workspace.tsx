import {tone} from './tones.ts';
import {runControls} from '../../../packages/contracts/src/application-actions.ts';
import {startupFromApplication, startupHref} from './startup-links.ts';
import {changeRun} from './application-actions.tsx';
// The job page, over the list it was opened from (tabs, docs/DASHBOARD-CLEANUP.md phase 4; before, a stack of
// folding steps). A tab per step in the order an application moves: Fit, Resume, Letter (only when the form asks for one),
// Questions, Review, People, and Interview once submitted. The tab that needs you opens first; the next step, where each
// step stands and the job's facts are at the side. Older links to a section (#application/<id>/packet) open its tab.
import {HandoffCard} from './handoff.tsx';
import {RunPanel} from './autorun.tsx';
import {DuplicateReview} from './duplicates.tsx';
import {setJobState} from './act.tsx';
import React, {useEffect, useRef, useState} from 'react';
import {call} from './call.ts';
import {label, sponsorshipLabel, originLabel} from './labels.ts';
import {useLive} from './live.ts';
import {ResumePanel, resumeStatus} from './resume.tsx';
import {ApplicationSheet} from './application.tsx';
import {CoverLetter} from './cover.tsx';
import {TrackingPanel} from './tracking.tsx';
import {PacketReview} from './packet.tsx';
import {CompanyBrief} from './brief.tsx';
import {prepareApplication, preparationMessage} from './prepare.tsx';
import type {Step as NextStep} from './next-step.ts';
import {Requirements} from './requirements.tsx';
import {FillHelp} from './fill-help.tsx';
import {InterviewPacket} from './insights.tsx';
import {CompanyLimit, FindPeople, People, Templates} from './outreach.tsx';
import {Columns, PageTabs, SettingRow, SideCard} from './pieces.tsx';
import {Preview} from './preview.tsx';
import {JobWorking} from './activity.tsx';

type Step = 'fit' | 'resume' | 'cover' | 'questions' | 'submit' | 'people' | 'interview';
// Where each old section (and each "Next" target) lives now.
const SECTION: Record<string, Step> = {overview: 'submit', fit: 'fit', posting: 'fit', company: 'fit', documents: 'resume', resume: 'resume', cover: 'cover',
  answers: 'questions', packet: 'submit', tracking: 'submit', people: 'people', interview: 'interview'};
const nextOf = (summary: Record<string, any>) => summary.tracking?.workflow?.next as NextStep | undefined;
const NAMES: Record<Step, string> = {fit: 'Fit', resume: 'Resume', cover: 'Letter', questions: 'Questions', submit: 'Review', people: 'People', interview: 'Interview'};
const GO: Record<Step, string> = {fit: 'See the fit', resume: 'Open the resume', cover: 'Open the cover letter', questions: 'Answer the questions', submit: 'Review & submit', people: 'People & follow-up', interview: 'Interview prep'};
const AUTO: Record<string, string> = {waiting_resume: 'Auto-apply waits for the approved resume', waiting_outreach: 'Auto-apply waits for you to reach out first', scheduled: 'Auto-apply fills it next',
  running: 'Being filled now', would_submit: 'Filled: review what will be sent', left_for_you: 'Left for you', confirmation_pending: 'Confirmation pending: check the employer page or email',
  outcome_unknown: 'Outcome unknown: check the employer page or email'};

// After Auto-apply stopped on a job (left for you, or filled and waiting): run it again from here (the only
// button was in Pipeline). Says what the run will do with today's settings; the stop reason is already in Next.
const willRun = (a: any) => { const where = a.runner === 'studio' ? "in Studio's own browser" : 'in your Chrome';
  return a.mode === 'off' ? 'Auto-apply is Off, so nothing runs: turn it on under Settings → Auto-apply.'
    : a.mode === 'trial' ? `Trial: it fills the form again ${where} and stops before Submit, so you can review what it would send.`
    : !a.tested ? `It fills the form again ${where}. This site isn't Tested for automatic submission, so you press Submit yourself on the employer page.`
    : `It fills the form again ${where}. It submits only after you approve what will be sent and every check passes; otherwise it stops and says why.`;
};
function RunAgain({a, open, busy, run, questions}: {a: any; open: number; busy: string; run: () => void; questions: () => void}) {
  return <div className="checklist">
    <strong>Auto-apply stopped on this application</strong>
    {open > 0 && <p>The last run left {open} required question{open === 1 ? '' : 's'} empty. Answer {open === 1 ? 'it' : 'them'} in <button className="text-button" onClick={questions}>Questions</button> first, or it stops again.</p>}
    <p>{willRun(a)}</p>
    <button className="primary" disabled={!!busy || a.mode === 'off'} onClick={run}>{busy === 'retry' ? 'Starting…' : 'Run Auto-apply again'}</button>
  </div>;
}

export function ApplicationWorkspace({jobId, close}: {jobId: string; close: () => void}) {
  const [, , origin, sourcePost] = location.hash.split('/');
  const startup = startupFromApplication(location.hash);
  const asked = SECTION[location.hash.split('/')[2]];
  const [d, setD] = useState<any>(null), [error, setError] = useState(''), [summary, setSummary] = useState<Record<string, any>>({}), [busy, setBusy] = useState(''), [note, setNote] = useState('');
  const [tab, setTab] = useState<Step | null>(asked || null);
  // A tab's content loads the first time it opens and then stays, so what you typed is kept.
  const seen = useRef(new Set<Step>());
  const loadJob = () => call(`/jobs/${jobId}`).then(d=>{
    if(d.canonicalId && d.canonicalId!==jobId){location.hash=location.hash.replace(jobId,d.canonicalId);return;}
    setD(d);
  }).catch(e => setError(e.message));
  useEffect(() => { void loadJob(); }, [jobId]);
  // Where the application stands (resume, cover letter, tracking, Auto-apply): read now and whenever this job changes.
  const loadSummary = async () => {
    const get = (name: string) => call(`/jobs/${jobId}/${name}`).catch(() => null);
    const [resume, cover, tracking, auto] = await Promise.all([get('resume'), get('cover'), get('tracking'),
      call('/auto').then(a => { const q = a.queue.find((x: any) => x.job_id === jobId); return q ? {...q, mode: a.mode, runner: a.runner} : null; }).catch(() => null)]);
    setSummary({resume, cover, tracking, auto});
  };
  useEffect(() => { void loadSummary(); }, [jobId]);
  useLive(loadSummary, jobId, 3000);
  // First look: open the tab "Next" points at, unless the link asked for one.
  const opened = useRef(!!asked);
  useEffect(() => { if (!opened.current && summary.resume !== undefined) { opened.current = true; setTab(SECTION[nextOf(summary)?.section || 'resume'] || 'submit'); } }, [summary]);
  // Escape closes the card (not while typing in it).
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement)?.closest('input, textarea, select, dialog')) close(); };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [close]);
  const show = (s: Step) => { setTab(s); requestAnimationFrame(() => document.getElementById(`step-${s}`)?.scrollIntoView({behavior: 'smooth', block: 'nearest'})); };
  // A link to a section of the job already open (#application/<id>/answers) opens its tab.
  useEffect(() => { const f = () => { const s = SECTION[location.hash.split('/')[2]]; if (s) show(s); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  if (!d) return <div className="job-card-pane">{error ? <p role="alert">{error}</p> : <p role="status">Opening the job…</p>}</div>;

  const job = d.job, t = summary.tracking, fill = t?.lastFill, stage = t?.stage, a = summary.auto, c = summary.cover, r = summary.resume, tri = r?.triage;
  // A prior application stays in history after Apply again, while the current attempt shows its own next action.
  const submitted = (!t?.workflow || ['submitted', 'interviewing', 'offer', 'rejected', 'withdrawn', 'archived'].includes(stage?.stage))
    ? t?.events?.filter((e: any) => e.kind === 'submitted').at(-1) : undefined;
  const act = (name: string, f: () => Promise<unknown>) => async () => { setBusy(name); setError(''); try { await f(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); } };
  // Save, Skip, Restore: a toast says what happened, with Undo (Calm Studio phase 6).
  const mark = (state: string) => act(state, () => setJobState(job, state, loadJob));
  // Apply: triage now and prepare everything (resume in your mode, the form read, the Auto-apply queue).
  const apply = act('apply', async () => {
    // The one Apply: prepared as your pick, its Truthful resume approved by rule when every line is approved wording.
    setNote(preparationMessage(await prepareApplication(jobId)));
    await loadSummary();
  });
  const reapply = act('reapply', async () => { if (confirm('Apply to this job again? The earlier submission stays in the history exactly as sent. This makes a draft: Auto-apply runs it only if you press Run.')) { await call(`/jobs/${jobId}/reapply`, 'POST', {}); await loadSummary(); } });
  const fit = Number((/\((\d+)\/100\)/.exec(tri?.priority || '') || [])[1]) || null;
  const coverAsked = c?.asked || 'unknown', coverDone = !!c?.approved || (coverAsked !== 'required' && !c?.text);
  const early = !submitted && (!stage || ['discovered', 'saved', 'preparing', 'ready'].includes(stage.stage));
  // Writing to people makes sense after you applied too, not once the application is over.
  const over = ['rejected', 'withdrawn', 'archived'].includes(stage?.stage || '');
  // [step, status line, state]: done, now (it needs you), wait (Studio is on it, or not yet), skip (not needed here).
  const steps: [Step, string, string][] = [
    ['fit', tri ? `${tri.verdict.replace(/-/g, ' ').toLowerCase()}${fit ? ` · fit ${fit}/100` : ''}${tri.topAsks?.length ? ` · top asks ${tri.topAsks.filter((x: any) => x.fact).length}/${tri.topAsks.length} proven${tri.topAsks.some((x: any) => !x.fact) ? ` (not: ${tri.topAsks.filter((x: any) => !x.fact).map((x: any) => x.term).join(', ')})` : ''}` : ''}${tri.honestGaps?.length ? ` · gaps: ${tri.honestGaps.slice(0, 3).join(', ')}` : ''}` : r?.triageTask?.state === 'running' ? 'being checked now' : 'not checked yet', tri ? 'done' : 'wait'],
    ['resume', r ? resumeStatus(r) : 'checking…', r?.linked ? 'done' : r?.drafted ? 'now' : 'wait'],
    ...(coverAsked === 'no' ? [] : [['cover', c?.writing ? 'being written now' : c?.approved ? 'approved' : c?.text ? 'draft to review' : coverAsked === 'required' ? 'required by this form, not written yet' : coverAsked === 'optional' ? 'optional on this form' : 'not written', c?.approved ? 'done' : coverAsked === 'required' ? 'now' : coverDone ? 'skip' : 'now'] as [Step, string, string]]),
    ['questions', fill ? (fill.requiredOpen ? `${fill.requiredOpen} required question(s) open at the last Fill` : `all required answered at the last Fill (${fill.filled + fill.kept} fields)`) : 'read from the form when you open this', fill ? (fill.requiredOpen ? 'now' : 'done') : 'wait'],
    ['submit', submitted ? `submitted ${new Date(submitted.at).toLocaleDateString()}` : a?.packetReview ? (a.packetReview.approved ? 'what will be sent is approved' : 'what will be sent is ready for your review') : a ? AUTO[a.state] || a.state : 'not started: press Apply, or Fill on the employer page',
      submitted ? 'done' : a?.packetReview && !a.packetReview.approved || ['left_for_you', 'would_submit', 'confirmation_pending', 'outcome_unknown'].includes(a?.state) ? 'now' : 'wait'],
    ['people', `${t?.messages?.length || 0} message(s)${t?.followups?.some((f: any) => f.state === 'pending') ? ` · follow-up due ${new Date(t.followups.find((f: any) => f.state === 'pending').due_at).toLocaleDateString()}` : ''}`, a?.state === 'waiting_outreach' ? 'now' : 'wait'],
    ...(['submitted', 'interviewing', 'offer'].includes(stage?.stage) ? [['interview', stage.stage === 'interviewing' ? 'interviewing: your stories and likely questions' : 'ready when you get an interview', 'wait'] as [Step, string, string]] : []),
  ];
  const n = nextOf(summary), nextAt = n ? SECTION[n.section] || 'submit' : null;
  // A tab this job doesn't have (an old link to its interview, or a letter the form doesn't take) opens the next step.
  const current = tab && (steps.some(([s]) => s === tab) ? tab : nextAt || 'submit'); if (current) seen.current.add(current);
  const body: Record<Step, React.ReactNode> = {
    fit: <><Requirements jobId={jobId}/>
      <details className="fold"><summary>The posting: why it is in your inbox, and the description</summary>
        {job.reasons?.map((x: any, i: number) => <div className="evidence" key={i}><div><strong>{label(x.field)}</strong><span>{x.field === 'sponsorship' ? sponsorshipLabel(x.state) : label(x.state)}</span></div><blockquote>{x.excerpt}</blockquote></div>)}
        <p className="provenance">Found by {originLabel(job.origin)} · first discovered {new Date(job.firstSeenAt).toLocaleString()} · published {job.publishedAt ? new Date(job.publishedAt).toLocaleString() : 'unknown'} · last open check {job.verifiedAt ? new Date(job.verifiedAt).toLocaleString() : 'none recorded'}</p>
        <pre className="description">{job.description}</pre></details>
      <details className="fold"><summary>Company research</summary><CompanyBrief jobId={jobId}/></details></>,
    resume: <ResumePanel jobId={jobId} label={job.company + ' · ' + job.title}/>,
    cover: <CoverLetter jobId={jobId}/>,
    questions: <><FillHelp jobId={jobId}/><ApplicationSheet jobId={jobId} onCounts={() => {}}/></>,
    submit: <>
      {a && !submitted && (() => { const retry = (a.actions || runControls({...a, packet: a.packetReview})).retry;
        return <HandoffCard key={'handoff' + jobId} jobId={jobId} company={job.company} mode={a.mode} will={willRun(a)} retry={retry} changed={loadSummary} show={s => show(s === 'questions' ? 'questions' : 'submit')}
          otherwise={retry && <RunAgain a={a} open={fill?.requiredOpen || 0} busy={busy} questions={() => show('questions')}
        run={act('retry', async () => { await changeRun(jobId, 'retry'); setNote('Auto-apply is running this application again. This page updates when it finishes.'); await loadSummary(); })}/>}/>; })()}
      <PacketReview key={jobId} jobId={jobId}/>
      <RunPanel jobId={jobId} submitted={!!submitted}/>
      {a?.shot && <p><Preview src={`/api/v1/jobs/${jobId}/auto/shot`} label="the last run's screenshot" image/></p>}
      {a?.state === 'waiting_outreach' && <div className="detail-actions"><FindPeople company={job.company}/>
        <button disabled={!!busy} onClick={act('reached', async () => { await changeRun(jobId, 'reached_out'); await loadSummary(); })}>I reached out</button></div>}
      {t && early && <CompanyLimit jobId={jobId}/>}
      {!a && early && <p className="provenance">By hand: open the employer page, press Fill in the Chrome side panel, check every field and submit there. Or press Apply above and Studio fills it for you.</p>}
      {submitted?.packet && <p className="provenance">Sent: {submitted.packet.jobVersion ? `job description version ${submitted.packet.jobVersion.number}` : 'job description version unknown'} · resume {submitted.pdfSha256 ? 'the approved PDF' : 'not recorded'} · cover letter {submitted.packet.coverPdfSha256 ? 'the approved letter' : 'not sent'} · {submitted.packet.answers.length} answer(s) on record.</p>}
      <TrackingPanel jobId={jobId} part="application"/></>,
    people: <><TrackingPanel jobId={jobId} part="contact" replyFirst={!!submitted} messageId={location.hash.split('/')[3]}/>{!over && <Templates jobId={jobId} company={job.company} applied={!!submitted}/>}<People company={job.company} inline/></>,
    interview: <InterviewPacket jobId={jobId}/>,
  };
  // After you submitted, what's left is replies and follow-ups: the next step logs a reply, and Save, Skip and Apply again
  // move into the ⋯ menu.
  const logReply = () => { show('people'); setTimeout(() => document.getElementById(`log-reply-${jobId}`)?.scrollIntoView({behavior: 'smooth', block: 'center'}), 250); };
  const stretch = t?.workflow?.tab === 'held' && job.earlyCareer?.status === 'stretch';
  const canPrepare = early && job.userState !== 'dismissed' && (stretch ||
    // Status not loaded (an error): Apply is still offered while there's no resume.
    r !== undefined && (n?.section ?? 'resume') === 'resume' && !a && !r?.linked && !r?.drafted && !r?.draftTask && t?.workflow?.tab !== 'held');
  const go = submitted ? <button data-do="go" className="primary" onClick={logReply}>Log a reply</button>
    : canPrepare ? <button data-do="go" className="primary" disabled={!!busy} onClick={apply} title="Check the fit, write the resume, read the form and queue it">
      {busy === 'apply' ? 'Preparing…' : stretch ? 'Prepare this stretch' : 'Apply'}</button>
    : n && nextAt && nextAt !== current ? <button data-do="go" className="primary" onClick={() => show(nextAt)}>{GO[nextAt]}</button> : null;

  const more = <>
    <button data-do="save" disabled={!!busy} onClick={mark(job.userState === 'saved' ? 'seen' : 'saved')}>{job.userState === 'saved' ? 'Unsave' : 'Save'}</button>
    <button data-do={job.userState === 'dismissed' ? 'again' : 'skip'} disabled={!!busy} onClick={mark(job.userState === 'dismissed' ? 'seen' : 'dismissed')}>{job.userState === 'dismissed' ? 'Restore' : 'Skip'}</button>
    {stage?.stage === 'submitted' && <button data-do="again" disabled={!!busy} onClick={reapply}>Apply again</button>}</>;
  const day = (at: number | string) => new Date(at).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
  const how = ({confirmation_page: 'confirmation page seen', email: 'confirmed by email', user_report: 'you reported it'} as Record<string, string>)[submitted?.evidence] || 'recorded';

  return <div className="job-card-pane">
    <nav className="detail-actions" aria-label="Job shortcuts">
      <button className="text-button back" aria-label="Close the job (Esc)" onClick={close}>← Back</button>
      {origin==='hiring-post' && sourcePost && <a className="secondary" href={`#posts/${sourcePost}`}>Back to hiring post</a>}
      {startup && <a className="secondary" href={startupHref(startup)}>Back to startup for outreach</a>}
      <a href={`#applications/${t?.workflow?.tab || ''}`}>Pipeline</a>
      {r?.drafted && <a href={`#review/${jobId}`}>Resume Studio</a>}
      <a href={`#people/${encodeURIComponent(job.company)}`}>People</a>
    </nav>
    <div className={`job-card-head ${tone(t?.workflow?.tab)}`}>
      <div><p className="detail-company">{job.company} · {job.location || 'Location unstated'}</p><h1>{job.title}</h1></div>
      <div className="detail-actions">
        {job.url && <a href={job.url} target="_blank" rel="noreferrer">Employer page ↗</a>}
        {submitted ? <details className="more-menu"><summary aria-label="More actions">⋯</summary><div className="more-menu-items">{more}</div></details> : more}
      </div>
    </div>
    {d.appliedTwin && <AppliedTwin t={d.appliedTwin}/>}
    <DuplicateReview jobId={jobId}/>
    <JobWorking jobId={jobId}/>
    {error && <p role="alert">{error}</p>}{note && <p role="status">{note}</p>}
    <PageTabs label="Application steps" tabs={steps.map(([s, , state]) => ({key: s, name: NAMES[s], mark: state === 'done' || state === 'now' ? state : undefined, current: s === current, open: () => setTab(s)}))}/>
    <Columns side={<>
      {(n || go) && <SideCard title="Next step">{n && <p className="next-say" role="status">{n.say}</p>}{go}</SideCard>}
      <SideCard title="Where it stands">{steps.map(([s, say]) => <SettingRow key={s} name={NAMES[s]}>{say}</SettingRow>)}
        {submitted && <p>Submitted {day(submitted.at)} · {r?.linked ? `resume approved ${day(r.linked.approved_at)}` : 'resume not recorded'} · {how}</p>}</SideCard>
      <SideCard title="Facts">
        {stage && <SettingRow name="Stage"><span className={`pill ${tone(t?.workflow?.tab)}`}>{t?.workflow?.label || stage.label}</span></SettingRow>}
        <SettingRow name="Sponsorship">{sponsorshipLabel(job.sponsorship)}</SettingRow>
        <SettingRow name="Posting">{label(job.availability)}{stage?.posting === 'removed' ? ' · no longer listed' : ''}</SettingRow>
        {job.publishedAt && <SettingRow name="Published">{day(job.publishedAt)}</SettingRow>}
        <Timeline jobId={job.id}/></SideCard></>}>
      {!current && <p role="status">Checking where this job stands…</p>}
      {steps.filter(([s]) => seen.current.has(s)).map(([s]) => <section key={s} id={`step-${s}`} aria-label={NAMES[s]} hidden={s !== current}>{body[s]}</section>)}
    </Columns>
  </div>;
}

// The same role at this employer that you already applied to under another posting (LinkedIn lists each city apart).
export function AppliedTwin({t}: {t: {id: string; title: string; location: string; label: string; since: number | null}}) {
  const when = t.since ? ` on ${new Date(t.since).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}` : '';
  return <p className="banner error applied-twin" role="note">You already applied to {t.title}{t.location ? ` (${t.location})` : ''} here{when}: {t.label}. This may be the same role under another link. <a href={`#application/${t.id}`}>Open that application</a></p>;
}

// What happened to this job, newest first (phase 9): read when you open it, and again when the job changes.
function Timeline({jobId}: {jobId: string}) {
  const [open, setOpen] = useState(false), [events, setEvents] = useState<{at: number; kind: string; say: string}[] | null>(null);
  const load = () => call(`/jobs/${encodeURIComponent(jobId)}/timeline`).then(d => setEvents(d.events)).catch(() => setEvents([]));
  useEffect(() => { if (open) void load(); }, [open, jobId]);
  useLive(() => open ? load() : undefined, jobId);
  return <details className="job-timeline" onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
    <summary>Timeline</summary>
    {!events ? <p role="status">Loading…</p> : !events.length ? <p>Nothing recorded yet.</p>
      : <ol>{events.map((e, i) => <li key={i}><time dateTime={new Date(e.at).toISOString()}>{new Date(e.at).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}</time> {e.say}</li>)}</ol>}
  </details>;
}
