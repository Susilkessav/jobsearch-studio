// Needs you: every question still open on the applications in the Auto-apply queue, grouped by application so you
// always see which job you are answering for. A question several jobs ask is listed under each, with one
// shared answer box: saving it once saves it on all of them. One application at a time, on Today's Questions
// step and Pipeline's questions page; it shows nothing when nothing is open.
import React, {useEffect, useRef, useState} from 'react';
import {AnswerField, saveMatchingAnswers, StandingAnswerChoice} from './answer-field.tsx';
import {remembered, call} from './call.ts';
import {matches} from './find-rules.ts';
import {useLive} from './live.ts';
import {useAction} from './outreach.tsx';
import {answersToSave, needsByApplication} from './next-step.ts';
import {setJobState} from './act.tsx';
import {OneAtATime, Row} from './pieces.tsx';

const ACCOUNT: Record<string, string> = {needs_you: 'needs you', failed: 'needs you', waiting_email: 'is waiting for its email'};

const twoWay = (q: any) => q.sensitive && /two ways|check it on the job/.test(q.note || '');
export function Needs({query='', skip}: {query?: string; skip?: boolean} = {}) {
  // The application on screen, by its id: the list reloads while you type, and must not move you to another one.
  const [pick, setPick] = useState(''), shown = useRef({id: '', at: 0});
  const [d, setD] = useState<any>(() => remembered('/needs') ?? null), [typed, setTyped] = useState<Record<string, string>>({}), [always, setAlways] = useState<Record<string, boolean>>({}), [notes, setNotes] = useState<Record<string, string>>({});
  const load = async () => setD(await call('/needs'));
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load().catch(() => {}); }, []);
  useLive(load, undefined, 3000); // what you typed is kept: only the list is replaced
  if (!d || (!d.questions.length && !d.accounts.length)) return msg ? <p role="status" className="provenance">{msg}</p> : null;

  // One Save per job (owner's ask): every filled box in the card, one after another. Each answer still saves on
  // every application that asks it. A sensitive one becomes your standing approval only if you tick it (it was
  // ticked for you before).
  // A sensitive wording that reads two ways: Save is your OK on every job the card lists, in one press. It used
  // to save and still wait for a second, separate OK, which looked like Save did nothing.
  const save = (job: any, questions: any[]) => act('j' + job.jobId, async () => {
    const all = answersToSave(questions, typed), okd: string[] = [];
    for (const {q, value} of all.filter(x => twoWay(x.q))) { await call('/needs/ok', 'POST', {key: q.key, value}); okd.push(q.key); }
    const ready = all.filter(x => !twoWay(x.q)), r = await saveMatchingAnswers(ready, always, 'queued');
    r.saved.push(...okd);
    setTyped(t => { const n = {...t}; for (const key of r.saved) delete n[key]; return n; });
    setAlways(t => { const n = {...t}; for (const key of r.saved) delete n[key]; return n; });
    return {...r, n: r.saved.length, open: questions.filter((q: any) => !q.page).length - all.length, left: [...new Set(r.left)]};
  }, r => `Saved ${r.n} answer${r.n === 1 ? '' : 's'} for ${job.company}.${r.open ? ` ${r.open} left blank stay open.` : ''}`
    + `${r.left.length ? ` No matching option on: ${r.left.join(', ')} (answer it on that job).` : ''}`
    + `${r.notAllowed.length ? ` Standing approval needs review: ${r.notAllowed.join(' ')}` : ''}`
    + `${r.failed.length ? ` Still open: ${r.failed.join(' ')}` : ''}`);
  const field = (q: any) => <AnswerField q={q} value={typed[q.key] ?? q.value ?? ''} set={x => setTyped(t => ({...t, [q.key]: x}))}/>;
  const jobs = (list: any[]) => list.map((j: any, i: number) => <React.Fragment key={j.jobId}>{i ? ', ' : ''}<a href={`#application/${j.jobId}/answers`}>{j.company} · {j.title}</a></React.Fragment>);
  const groups = needsByApplication(d.questions as any[]).filter(({job}) => matches(`${job.company} ${job.title}`,query));
  const visible = new Set(groups.flatMap(g => g.questions.map(q => q.key)));
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  // Answered or skipped, it leaves the list and the next one takes its place.
  const where = (id: string) => groups.findIndex(g => g.job.jobId === id), found = where(pick) >= 0 ? where(pick) : where(shown.current.id);
  const at = found >= 0 ? found : Math.max(0, Math.min(shown.current.at, groups.length - 1)), group = groups[at];
  shown.current = {id: group?.job.jobId || '', at};

  return <section className="needs" aria-label="Needs you">
    <div className="section-title"><h2>Open form questions <span>{visible.size}</span></h2>
      <span title="Saving applies to every matching question on the listed applications">{plural(groups.length, 'application')} · shared answers ?</span>
      <button className="secondary" disabled={!!busy} onClick={act('draft-all', async () => {
        let count = 0;
        for (const q of d.questions) {
          const j = q.jobs[0];
          if (q.sensitive || q.eeo || q.options?.length || !visible.has(q.key) || !q.written || !j?.fieldId || q.value || typed[q.key] !== undefined) continue;
          try {
            const result = await requestDraft(q);
            if (result.value) count++;
            setNotes(n => ({...n, [q.key]: result.note}));
          } catch (e) { setNotes(n => ({...n, [q.key]: (e as Error).message})); }
        }
        return count;
      }, n => `Drafted ${n}. Review before saving.`)}>{busy === 'draft-all' ? 'Drafting…' : 'Draft all open'}</button>
    </div>
    {msg && <p role="status" className="provenance">{msg}</p>}
    {d.accounts.length > 0 && <h3>Sign-ins needing action · {d.accounts.length}</h3>}
    {d.accounts.map((a: any) => <article className="evidence" key={a.host}><div><strong>Sign-in at {a.host} {ACCOUNT[a.state] || a.state}</strong><span>{a.note || ''}</span></div>
      <div className="detail-actions"><a href={`https://${a.host}`} target="_blank" rel="noreferrer">Open the site ↗</a></div></article>)}
    {group && [group].map(({job, questions}) => <OneAtATime key={job.jobId} label="One application's questions" page={job.jobId} at={at + 1} total={groups.length}
      about={<><h2>{job.company} · {job.title}</h2><p>{plural(questions.length, 'question')} open</p></>} actions={<>
        <button className="secondary" data-do="later" disabled={groups.length < 2} onClick={() => setPick(groups[(at + 1) % groups.length].job.jobId)}>Later</button>
        {skip && <button className="secondary" data-do="skip" disabled={!!busy} onClick={act('skip' + job.jobId, async () => {
          const {job: full} = await call(`/jobs/${job.jobId}`);
          await setJobState(full, 'dismissed', load);
        }, () => `Skipped ${job.company}.`)}>Skip job</button>}
        <a href={`#application/${job.jobId}/answers`}>Open application</a><a href={`#review/${job.jobId}`}>Resume Studio</a></>}>
      {questions.map((q: any) => { const others = q.jobs.filter((j: any) => j.jobId !== job.jobId); return <article className="evidence" key={q.key}>
      <div><strong>{q.label}</strong><span>{q.sensitive ? 'sensitive' : ''}{q.page ? `${q.sensitive ? ' · ' : ''}on the employer page` : ''}</span></div>
      {q.page ? <div className="detail-actions">{job.url && <a href={job.url} target="_blank" rel="noreferrer">Open the employer page ↗</a>}</div>
        : <div className="form-grid">
          {field(q)}
          <DraftButton q={q} job={job} set={x => setTyped(t => ({...t, [q.key]: x}))} say={m => setNotes(n => ({...n, [q.key]: m}))}/>
          {notes[q.key] && <small role="status">{notes[q.key]}</small>}
          {q.source === 'model' && <small>{notes[q.key] ? '' : q.note || 'Model suggestion. Check it before saving.'}{q.evidence ? ` “${q.evidence}”` : ''}</small>}
          {q.note && q.source !== 'model' && <small>{twoWay(q) ? `This wording reads two ways (authorized today, or sponsorship later): Save counts as your OK on ${q.jobs.length === 1 ? 'this job' : `all ${q.jobs.length} jobs listed`}.` : q.note}</small>}
          {q.sensitive && <StandingAnswerChoice checked={!!always[q.key]} set={checked => setAlways(o => ({...o, [q.key]: checked}))}/>}
          {others.length > 0 && <small>Also saved on: {jobs(others)}</small>}
        </div>}
    </article>; })}
      {(() => { const n = answersToSave(questions, typed).length, here = questions.filter((q: any) => !q.page).length; if (!here) return null; return <div className="detail-actions">
        <button className="primary" disabled={!!busy || !n} onClick={save(job, questions)}>{busy === 'j' + job.jobId ? 'Saving…' : !n ? 'Save' : `Save ${n === here && n > 1 ? 'all ' : ''}${plural(n, 'answer')}`}</button>
        {n < here && <small>{plural(here - n, 'blank question')} stay{here - n === 1 ? 's' : ''} open</small>}</div>; })()}
    </OneAtATime>)}
    {groups.length > 1 && <details className="fold step-list"><summary>All {groups.length} as a list</summary>
      {groups.map(({job, questions}) => <Row key={job.jobId} jobId={job.jobId} title={<a href={`#application/${job.jobId}/answers`}>{job.company} · {job.title}</a>}
        say={`${plural(questions.length, 'question')} open`}><button className="secondary" onClick={() => setPick(job.jobId)}>Answer here</button></Row>)}</details>}
  </section>;
}

// The answer sweep (docs/archive/STEADY-APPLYING.md phase 2): every question your open APPLY jobs ask, one meaning each,
// the ones most jobs ask first, a page at a time. Answered once, it is saved on each of those jobs and remembered for every form
// after, so Needs you is empty before you apply at volume. Questions about one employer and notes on a page stay
// with their job.
export function AnswerSweep() {
  const [d, setD] = useState<any>(null), [open, setOpen] = useState(false), [skipped, setSkipped] = useState<string[]>([]), [done, setDone] = useState(0),
    [typed, setTyped] = useState<Record<string, string>>({}), [always, setAlways] = useState<Record<string, boolean>>({}), [notes, setNotes] = useState<Record<string, string>>({});
  const load = async () => setD(await call('/needs?all=1'));
  const {busy, msg, act} = useAction(load);
  useEffect(() => { if (open) void load().catch(() => {}); }, [open]);
  useLive(open ? load : async () => {}, undefined, 5000); // what you typed is kept: only the list is replaced
  const list: any[] = (d?.questions || []).filter((q: any) => !q.page && !q.key.startsWith('job:') && !skipped.includes(q.key));
  // One Save per page (owner's ask, as on Needs you): the 10 questions most jobs ask, answered together; saved
  // ones leave the list and the next ones take their place. A blank box stays open until you answer or skip it.
  const page = list.slice(0, 10), ready = answersToSave(page, typed), reading = d?.sweep?.reading;
  if (!open) return <section className="sweep"><div className="section-title"><h2>Answer once for all your open jobs</h2>
    <span>Studio reads the forms of every job worth applying to and asks each question once · <button className="secondary" onClick={() => setOpen(true)}>Start the answer sweep</button></span></div></section>;
  const save = act('sweep', async () => {
    const okd: string[] = [];
    for (const {q, value} of ready.filter(x => twoWay(x.q))) { await call('/needs/ok', 'POST', {key: q.key, value, all: true}); okd.push(q.key); }
    const r = await saveMatchingAnswers(ready.filter(x => !twoWay(x.q)), always, 'open'); r.saved.push(...okd);
    setTyped(t => { const n = {...t}; for (const key of r.saved) delete n[key]; return n; });
    setAlways(t => { const n = {...t}; for (const key of r.saved) delete n[key]; return n; });
    setDone(n => n + r.saved.length); return {...r, n: r.saved.length, left: r.left.length};
  }, r => `Saved ${r.n} answer${r.n === 1 ? '' : 's'} on ${r.jobs} job${r.jobs === 1 ? '' : 's'}.${r.left ? ` No matching option on ${r.left}: answer those on the job.` : ''}`
    + `${r.notAllowed.length ? ` Standing approval needs review: ${r.notAllowed.join(' ')}` : ''}`
    + `${r.failed.length ? ` Still open: ${r.failed.join(' ')}` : ''}`);
  const blank = page.filter((q: any) => !ready.some(a => a.q.key === q.key));
  return <section className="sweep panel" aria-label="Answer sweep">
    <div className="section-title"><h2>Answer sweep <span>{done} answered · {list.length} left</span></h2>
      <span>{reading ? `Reading forms: ${d.sweep.done} of ${d.sweep.total}… ` : ''}<button className="secondary" disabled={!!reading || busy === 'read'}
        onClick={act('read', () => call('/needs/sweep', 'POST', {}), r => r.total ? `Reading ${r.total} forms in the background; questions appear as they're read.` : 'Every open job\'s form is already read.')}>Read the forms of my open jobs</button>
      {' '}<button className="text-button" onClick={() => setOpen(false)}>Close</button></span></div>
    {msg && <p role="status" className="provenance">{msg}</p>}
    {!d ? <p role="status">Loading…</p> : !page.length ? <p role="status">{reading ? 'Nothing to ask yet: questions appear as forms are read.' : 'Nothing left to ask. Every open job\'s known questions are answered.'}</p>
      : <>{page.map((q: any) => { const set = (x: string) => setTyped(t => ({...t, [q.key]: x})); return <article className="evidence sweep-card" key={q.key}>
        <div><strong>{q.label}</strong><span>asked by {q.jobs.length} of your open job{q.jobs.length === 1 ? '' : 's'}{q.sensitive ? ' · sensitive' : ''}</span></div>
        <div className="form-grid">
          <AnswerField q={q} value={typed[q.key] ?? q.value ?? ''} set={set}/>
          <DraftButton q={q} set={set} say={m => setNotes(n => ({...n, [q.key]: m}))}/>
          {notes[q.key] && <small role="status">{notes[q.key]}</small>}
          {q.source === 'model' && <small>Model suggestion: check it before saving.</small>}
          {q.note && q.source !== 'model' && <small>{twoWay(q) ? `This wording reads two ways (authorized today, or sponsorship later): Save counts as your OK on ${q.jobs.length === 1 ? 'this job' : `all ${q.jobs.length} jobs listed`}.` : q.note}</small>}
          {q.sensitive && <StandingAnswerChoice checked={!!always[q.key]} set={checked => setAlways(o => ({...o, [q.key]: checked}))}/>}
          {(() => { const cos = [...new Set<string>(q.jobs.map((j: any) => j.company))]; return <small>{cos.slice(0, 3).join(', ')}{cos.length > 3 ? ` and ${cos.length - 3} more` : ''}</small>; })()}
          <button className="text-button" onClick={() => setSkipped(x => [...x, q.key])}>Skip</button>
        </div>
      </article>; })}
      <div className="detail-actions">
        <button className="primary" disabled={!!busy || !ready.length} onClick={save}>{busy === 'sweep' ? 'Saving…' : !ready.length ? 'Save' : `Save ${ready.length} answer${ready.length === 1 ? '' : 's'}`}</button>
        {blank.length > 0 && <button className="secondary" onClick={() => setSkipped(x => [...x, ...blank.map((q: any) => q.key)])}>Skip the {blank.length} blank</button>}
        {list.length > page.length && <small>{list.length - page.length} more after these</small>}
      </div></>}
  </section>;
}

// ✦ Studio draft on a written question here (owner's ask): the same fact-checked writer as the job page's,
// for the first application that asks it; the draft goes in the box, and nothing is saved until you press Save.
// Sensitive and EEO questions, and postings that forbid AI help, are refused by the server.
function requestDraft(q: any, j = q.jobs[0]) {
  return call(`/jobs/${j.jobId}/application/draft`, 'POST', {id:j.fieldId, label:j.label, type:q.type, maxLength:q.maxLength});
}
function DraftButton({q, job, set, say}: {q: any; job?:any; set: (v: string) => void; say: (m: string) => void}) {
  const [busy, setBusy] = useState(false), j = job || q.jobs?.[0];
  if (!j?.fieldId || q.sensitive || q.eeo || q.options?.length || !q.written) return null;
  return <button type="button" className="secondary" disabled={busy} onClick={async () => { setBusy(true);
    try { const d = await requestDraft(q,j);
      if (d.value) { set(d.value); say(d.note || `Drafted from your facts${d.evidence ? ` (“${d.evidence}”)` : ''}. Read it, edit, then Save.`); } else say(d.note); }
    catch (e) { say((e as Error).message); } finally { setBusy(false); } }}>{busy ? 'Writing… (about a minute)' : '✦ Studio draft'}</button>;
}
