import {tone} from './tones.ts';
import {runControls} from '../../../packages/contracts/src/application-actions.ts';
import {changeRun, ResolveSubmission} from './application-actions.tsx';
// Pipeline: every application in one list, by stage. Each row joins what tracking knows (the stage, an unresolved
// submission) with the Auto-apply queue (its state and actions), so one job is one row with one next step.
import React, {useEffect, useState} from 'react';
import {call, remembered} from './call.ts';
import {FindPeople, useAction} from './outreach.tsx';
import {useLive} from './live.ts';
import {groupStages} from '../../../packages/contracts/src/pipeline-groups.ts';
import {AnswerSweep, Needs} from './needs.tsx';
import {FlipCards} from './flip.tsx';
import {ResumeQueue} from './resumes.tsx';
import {WorkingTag} from './activity.tsx';
import {FindBar, Group} from './find.tsx';
import {Row} from './pieces.tsx';
import {matches as textMatches, weekGroup} from './find-rules.ts';
import {setJobState} from './act.tsx';
import {DuplicateQueue} from './duplicates.tsx';

const TABS = [['preparing', 'Being prepared'], ['resume', 'Resume to approve'], ['ready', 'Ready to fill'], ['needs', 'Needs you'], ['yourself', 'Apply yourself'], ['submitted', 'Submitted'],
  ['interviewing', 'Interviews and offers'], ['closed', 'Closed'], ['held', 'Held for fit'], ['twin', 'Already sent: same role']];
// The board's columns, in the order a job moves (the rest stay in the list: Apply yourself, held, closed, twins).
const BOARD = ['preparing', 'resume', 'needs', 'ready', 'submitted', 'interviewing'];

// The stage comes from the server (apps/server/src/pipeline.ts), the same rule the deck's lanes use.
const tabOf = (r: any): string => r.tab || 'preparing';
// Sent: how sure Studio is that it arrived (the proof ladder), after the server's step.
const next = (r: any): string => r.proof && tabOf(r) === 'submitted' ? `${r.next.say} · ${r.proof.say}` : r.next.say;

// Most recent first, in groups: this week, last week, then by month.
function weeks(rows: any[]) {
  const out = new Map<string, any[]>();
  for (const r of [...rows].sort((a, b) => b.activityAt - a.activityAt)) { const w = weekGroup(r.activityAt); out.set(w, [...(out.get(w) || []), r]); }
  return [...out];
}

export function Applications({stage}: {stage?: string}) {
  const [search, setSearch] = useState('');
  if (stage === 'resume') return <section className="pipeline">
    <FindBar label="Find an application" value={search} onChange={setSearch}>
      <a href="#applications">All pipeline stages</a>
    </FindBar>
    <FlipCards query={search.trim()}/><ResumeQueue query={search.trim()}/>
  </section>;
  // Questions have a page of their own: above the list, 107 of them hid the applications they belong to.
  if (stage === 'questions') return <section className="pipeline">
    <FindBar label="Find an application" value={search} onChange={setSearch}>
      <a href="#applications/needs">Back to Needs you</a>
    </FindBar>
    <AnswerSweep/><Needs query={search.trim()} skip/>
  </section>;
  return <PipelineStages key={stage} stage={stage} search={search} setSearch={setSearch}/>;
}
// The last list shown, so returning to Pipeline shows it at once while it reloads.
let lastPipeline: {rows: any[]; mode?: string; submitPaused?: string | null} | null = null;
// Held only by your own limit of applications per company: a choice you may make, not something to do (90 of the
// 105 under Needs you). They share one folded group after the rest.
const LIMIT = /^Company limit:/, atLimit = (r: any) => tabOf(r) === 'needs' && !r.dispatch && LIMIT.test(r.auto?.reason || '');
function PipelineStages({stage, search, setSearch}: {stage?: string; search: string; setSearch: (s: string) => void}) {
  const stages = React.useRef<HTMLDivElement>(null);
  const [recovery, setRecovery] = useState('');
  const [d, setD] = useState<{rows: any[]; mode?: string; submitPaused?: string | null} | null>(() => lastPipeline), [error, setError] = useState('');
  const [tab, setTab] = useState(stage || ''), [allStages, setAllStages] = useState(false);
  // Board or list (phase 5): the board shows the main stages side by side, one short card a job; remembered.
  const [board, setBoardState] = useState(() => { try { return !stage && localStorage.getItem('studio.pipeline') === 'board'; } catch { return false; } });
  const setBoard = (v: boolean) => { setBoardState(v); try { localStorage.setItem('studio.pipeline', v ? 'board' : 'list'); } catch { /* kept for this visit */ } };
  const load = async () => {
    const [apps, auto] = await Promise.all([call('/applications'), call('/auto').catch(() => null)]);
    const queue: any[] = auto?.queue || [], byJob = new Map(queue.map(q => [q.job_id, q]));
    // Queued jobs with no document work yet are included by the server, with every row's stage (pipeline.ts).
    const rows = apps.applications.map((r: any) => ({...r, auto: byJob.get(r.id) || null}));
    setD(lastPipeline = {rows, mode: auto?.mode, submitPaused: auto?.submitPaused || null});
    setError('');
  };
  // How many questions wait, for one line above Needs you; the list doesn't wait for it.
  const [asks, setAsks] = useState<any>(() => remembered('/needs') ?? null);
  const {busy, msg, act} = useAction(load);
  useEffect(() => { load().catch(e => setError(e.message)); call('/needs').then(setAsks).catch(() => {}); }, []);
  useLive(load, undefined, 3000);
  useEffect(() => {
    const bar = stages.current, selected = bar?.querySelector<HTMLElement>('[aria-selected=true]');
    if (bar && selected && bar.scrollWidth > bar.clientWidth)
      bar.scrollLeft = selected.offsetLeft - (bar.clientWidth - selected.offsetWidth) / 2;
  }, [tab, !!d, allStages, search]);
  if (error) return <p role="alert">{error}</p>;
  if (!d) return <p role="status">Loading the pipeline…</p>;

  const query = search.trim();
  const matches = d.rows.filter(r => textMatches(`${r.company} ${r.title}`, query));
  const grouped = groupStages(matches);
  const count = (key: string) => grouped.get(key)?.length || 0;
  const current = tab || ['needs', ...TABS.map(t => t[0])].find(key => count(key)) || 'needs';
  const rows = grouped.get(current) || [];
  // Newest week first; what only your company limit holds comes last, folded.
  const limited = rows.filter(atLimit), groups: [string, any[]][] = [...weeks(rows.filter(r => !atLimit(r))), ...(limited.length ? [['Held by your company limit', limited] as [string, any[]]] : [])];
  const auto = (jobId: string, action: 'reached_out' | 'retry' | 'remove', done?: string) => act(action + jobId, () => changeRun(jobId, action), done ? () => done : undefined);
  const skip = (jobId: string) => act('skip' + jobId, async () => {
    const {job} = await call(`/jobs/${jobId}`);
    await setJobState(job, 'dismissed', load);
  });
  return <section className="pipeline">
    {d.submitPaused && <p role="alert" className="banner notice">{d.submitPaused}</p>}
    <FindBar label="Find an application" value={search} onChange={setSearch} shown={[...grouped.values()].flat().length} total={[...groupStages(d.rows).values()].flat().length}>
      <a className="pipeline-mode" href="#rules" title="Change Auto-apply settings">
        Auto-apply <strong>{d.mode === 'on' ? 'On' : d.mode === 'trial' ? 'Trial · fill only' : d.mode === 'off' ? 'Off' : 'Unavailable'}</strong>
      </a>
      <DuplicateQueue/>
      <div className="decide-mode" role="group" aria-label="Pipeline view">{([[false, 'List'], [true, 'Board']] as const).map(([v, l]) =>
        <button key={l} type="button" aria-pressed={board === v} onClick={() => setBoard(v)}>{l}</button>)}</div>
      {/* Stages with nothing in them are hidden; "Show all stages" brings them back. */}
      {!board && <div ref={stages} className="tabs" role="tablist" aria-label="Stage">{TABS.filter(([key]) => allStages || count(key) || key === current || key === 'needs').map(([key, name]) => <button role="tab" aria-selected={current === key} key={key} className={`${current === key ? 'selected ' : ''}${tone(key)}`}
        onClick={() => { if (key === 'resume') location.hash = '#applications/resume'; else setTab(key); }}><i className="stage-dot" aria-hidden="true"/>{name} {count(key)}</button>)}
        {TABS.some(([key]) => !count(key) && key !== current) && <button className="text-button" onClick={() => setAllStages(!allStages)}>{allStages ? 'Hide empty stages' : 'Show all stages'}</button>}</div>}
    </FindBar>
    {board && <div className="pipe-board" aria-label="Pipeline board">{BOARD.map(key => { const list = grouped.get(key) || [], name = TABS.find(t => t[0] === key)![1];
      return <section className={`pipe-col ${tone(key)}`} key={key} aria-label={name}><h3>{name} <span>{list.length}</span></h3>
        {!list.length && <p className="provenance">Nothing here</p>}
        {[...list].sort((a, b) => b.activityAt - a.activityAt).slice(0, 8).map(r => <a className="pipe-card" key={r.id} href={`#application/${encodeURIComponent(r.id)}${r.next ? '/' + r.next.section : ''}`}>
          <b>{r.company}</b><span>{r.title}</span><small>{next(r)}</small></a>)}
        {list.length > 8 && <button className="text-button" onClick={() => { setBoard(false); if (key === 'resume') location.hash = '#applications/resume'; else setTab(key); }}>All {list.length}</button>}
      </section>; })}</div>}
    {recovery && <p role="status">{recovery}</p>}
    {msg && <p role="status" className="provenance">{msg}</p>}
    {/* Resumes to approve are reviewed right here, one at a time beside the PDF (it was its own view). */}
    {/* Each panel sits in its own stage (owner's ask): above every tab, the flip cards and the sweep offered
        the same jobs again whichever section you opened. Flip cards approve resumes; the sweep asks questions. */}
    {!board && current === 'resume' && <><FlipCards query={query}/><ResumeQueue query={query}/></>}
    {!board && current === 'needs' && <Row title={asks?.questions?.length ? `${asks.questions.length} open form question${asks.questions.length === 1 ? '' : 's'} on ${asks.applications} application${asks.applications === 1 ? '' : 's'}` : 'Form questions'}
      say={asks?.accounts?.length ? `${asks.accounts.length} sign-in${asks.accounts.length === 1 ? ' needs' : 's need'} you too` : 'One application at a time, or once for all your open jobs'}><a className="row-go" href="#applications/questions">Answer them</a></Row>}
    {!board && current === 'yourself' && <p className="provenance">Jobs with only a LinkedIn or job-board link: Studio can't fill them, so they wait here instead of in Ready to fill or Needs you. Open one and apply on the employer's site or with Easy Apply; Studio records it by itself (LinkedIn's "Applied", the confirmation page or email). If Studio later finds the employer's own form, the job goes back to Auto-apply.</p>}
    {!board && current === 'held' && <p className="provenance">Open a held job to see its posting and saved documents, or prepare a stretch you want to pursue.</p>}
    {!board && current !== 'resume' && !rows.length && <p role="status">{query ? 'No applications match your search here.' : 'Nothing at this stage.'}</p>}
    {/* By week: the newest week open, older ones folded with their count (stages that need you stay open);
        a search opens every match. */}
    {!board && current !== 'resume' && groups.map(([name, list], k) => <Group key={current + name} title={name} sub={`${list.length} ${list.length === 1 ? 'application' : 'applications'}`}
      open={k === 0 || ['preparing', 'needs'].includes(current) && list !== limited} searching={!!query} cap={10} rows={list.map(r => { const a = r.auto, id = encodeURIComponent(r.id);
      const held = tabOf(r) === 'held';
      const actions = a?.actions || runControls({state: a?.state, mode: d.mode, blocked: a?.blocked, packet: a?.packetReview});
      const tab = tabOf(r), href = `#application/${id}${r.next ? '/' + r.next.section : r.dispatch ? '/tracking' : a?.packetReview ? '/packet' : ''}`;
      const unsure = (r.dispatch?.state || a?.state) === 'outcome_unknown' && (r.dispatch?.dispatchId || a?.dispatchId);
      // The one thing to do now, in order; every other choice the row has is under More (up to seven side by side).
      const choices = [
        unsure && <ResolveSubmission key="unsure" jobId={r.id} dispatchId={unsure} busy={!!busy}
          saved={async () => { setRecovery('Recorded as not submitted.'); await load(); }} failed={setRecovery}/>,
        !held && a?.state === 'waiting_outreach' && <button key="reached" disabled={!!busy} onClick={auto(r.id, 'reached_out', 'Noted. It will be filled 10–12 hours from now.')}>I reached out</button>,
        atLimit(r) && <button key="anyway" disabled={!!busy} title="Send this one too, though you are at your limit for this company"
          onClick={act('anyway' + r.id, () => call(`/jobs/${id}/company-limit`, 'POST', {action: 'override'}), () => 'Noted: Auto-apply will send this one too.')}>Apply anyway</button>,
        !held && a?.state === 'waiting_resume' && <a key="resume" href={`#review/${id}`}>Open the resume</a>,
        held && r.earlyCareer?.status === 'stretch' && <button key="stretch" disabled={!!busy}
          onClick={act('prepare' + r.id, () => call('/prepare', 'POST', {jobIds: [r.id]}), result => result.summary)}>Prepare this stretch</button>,
        tab === 'ready' && actions.schedule && <button key="now" disabled={!!busy} title="Schedule now under current Auto-apply rules"
          onClick={act('now' + id, () => changeRun(r.id, 'schedule'), () => 'Scheduled under current Auto-apply settings.')}>Fill / Run now</button>,
        tab === 'needs' && r.next?.section === 'answers' && <a key="answer" href={`#application/${id}/answers`}>Answer</a>,
        !held && actions.retry && r.next?.again !== false && tab !== 'yourself' && <button key="retry" disabled={!!busy} onClick={auto(r.id, 'retry')}>Run Fill again</button>,
        ['ready', 'needs', 'yourself'].includes(tab) && <a key="open" href={href}>Open</a>,
        (tab === 'ready' || a?.packetReview) && <a key="packet" href={`#application/${id}/packet`}>Review what will be sent</a>,
        !held && a?.state === 'waiting_outreach' && r.company && <FindPeople key="people" company={r.company}/>,
        (a?.url || r.url) && <a key="posting" href={a?.url || r.url} target="_blank" rel="noreferrer">Open posting ↗</a>,
        (tab === 'yourself' || tab === 'needs' && !r.dispatch && actions.remove) && <button key="skip" disabled={!!busy} onClick={skip(r.id)}>Skip job</button>,
        tab !== 'yourself' && actions.remove && <button key="remove" disabled={!!busy} onClick={auto(r.id, 'remove')}>Remove from Auto-apply</button>,
      ].filter(Boolean) as React.ReactElement[];
      const [first, ...more] = choices, [why, ...whys] = a?.reason && ['needs', 'yourself'].includes(tab) ? String(a.reason).split(/;\s+(?![^()]*\))/) : [];
      return <Row key={r.id} jobId={r.id} mark={r.company} tone={tone(tab)} title={<>{r.company} · <a href={href}>{r.title}</a> <WorkingTag jobId={r.id}/></>} say={<>
        {next(r)} · <time dateTime={new Date(r.activityAt).toISOString()}>{new Date(r.activityAt).toLocaleDateString()}</time>
        {/* The first reason is the one to act on (the server lists it first); the rest fold away. */}
        {why && !next(r).includes(why) && <><br/>{why}</>}{whys.length > 0 && <details style={{display: 'inline'}}><summary> +{whys.length} more</summary>{whys.join('; ')}</details>}
        {r.others?.length > 0 && <><br/>Same role, {r.others.length + 1} postings: {r.location || 'this one'}{r.others.map((o: any) => <React.Fragment key={o.id}> · <a href={`#application/${encodeURIComponent(o.id)}${o.next ? '/' + o.next.section : ''}`}>{o.location || 'another posting'}</a></React.Fragment>)}</>}
        {!r.dispatch && ['preparing', 'resume', 'ready', 'needs', 'yourself', 'held'].includes(tab) && r.earlyCareer?.status !== 'target' && r.earlyCareer?.evidence &&
          <><br/><span>{r.earlyCareer.status === 'stretch' ? 'Stretch' : 'Outside your experience range'} · {r.earlyCareer.evidence}</span></>}</>}>
        {first}{more.length > 0 && <details className="row-more" name="row-more"><summary>More</summary><div className="detail-actions">{more}</div></details>}
      </Row>; })}/>)}
  </section>;
}
