// How automatic applying is doing, in four measures (docs/UNIVERSAL-APPLYING.md §2), and your check of a filled form,
// which is the only thing that can say its answers were right. Every number opens to its jobs.
import {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {dayOf} from './dates.ts';

type Counts = Record<string, string[]>;
type Measure = {site: string; jobs: string[]; employers: number; reached: {first: Counts; final: Counts}; check: Counts; needed: {first: Counts; every: Counts; rule: Counts; details: Counts}; sent: Counts};
type Measures = {days: number; all: Measure; sites: Measure[]; names: Record<string, {company: string; title: string}>;
  next20: {of: number; employers: number; jobs: {id: string; site: string; code: string | null; detail: string | null; check: string}[]}};
const words = (code: string) => code.replace(/_/g, ' ');
const CHECK: Record<string, string> = {correct: 'all right', wrong: 'something was wrong', unchecked: 'not checked by you'};
const SENT: Record<string, string> = {confirmed: 'Confirmed by the page or an email', reported: 'You said it was sent', unknown: 'Unknown: check the employer', notSent: 'You said it was not sent', yours: 'You submitted it yourself'};

export function RunMeasures() {
  const [m, setM] = useState<Measures | null>(null);
  useEffect(() => { void call('/insights/runs').then(setM).catch(() => {}); }, []);
  if (!m) return null;
  const link = (id: string) => <a href={`#application/${id}`}>{m.names[id].company} · {m.names[id].title}</a>;
  const list = (label: string, ids: string[]) => ids.length > 0 && <details key={label}><summary>{label}: {ids.length}</summary><ul>{ids.map(id => <li key={id}>{link(id)}</li>)}</ul></details>;
  const all = (c: Counts, say: (k: string) => string = words) => Object.entries(c).sort((a, b) => b[1].length - a[1].length).map(([k, ids]) => list(say(k), ids));
  const cell = (x: Measure) => { const seen = x.check.correct.length + x.check.wrong.length, pressed = ['confirmed', 'reported', 'unknown', 'notSent'].reduce((n, k) => n + x.sent[k].length, 0);
    return <><td>{x.jobs.length} <small>at {x.employers} employer{x.employers === 1 ? '' : 's'}</small></td>
      <td>{x.reached.first.yes.length} <small>first run · {x.reached.final.yes.length} in the end{x.reached.final.unknown.length ? ` · ${x.reached.final.unknown.length} not known` : ''}</small></td>
      <td>{seen ? `${x.check.correct.length} of ${seen}` : 'None checked'}{x.check.unchecked.length ? <small> · {x.check.unchecked.length} not checked</small> : null}</td>
      <td>{new Set(Object.values(x.needed.every).flat()).size}</td><td>{pressed ? `${x.sent.confirmed.length} of ${pressed}` : 'None sent'}</td></>; };
  return <><h2>Automatic runs by site</h2>
    {!m.all.jobs.length ? <p className="provenance">No automatic runs in the last {m.days} days.</p> : <>
      <p className="provenance">The last {m.days} days, each job once: copies of one posting are one job. "Correct" is only what you checked yourself, on a job's page after Fill; a form with nothing left open isn't called correct.</p>
      <div style={{overflowX: 'auto'}}><table><thead><tr><th scope="col">Site</th><th scope="col">Jobs started</th><th scope="col">Reached the right form</th><th scope="col">Correct on first check</th><th scope="col">Needed you</th><th scope="col">Confirmed</th></tr></thead>
        <tbody>{[...m.sites, ...(m.sites.length > 1 ? [m.all] : [])].map(s => <tr key={s.site}><th scope="row">{s.site}</th>{cell(s)}</tr>)}</tbody></table></div>
      {m.sites.map(s => <details key={s.site}><summary>{s.site}: the jobs behind each number</summary>
        <h3>Reached the right form, first run</h3>{all(s.reached.first, k => ({yes: 'Yes', no: 'No', unknown: 'Not known (before this was kept)'})[k]!)}
        <h3>Your first check</h3>{all(s.check, k => CHECK[k])}
        <h3>Needed you, first reason</h3>{all(s.needed.first)}
        <h3>Needed you, every reason</h3>{all(s.needed.every)}{all(s.needed.details, k => `exactly: ${words(k)}`)}
        <h3>Steps your rules leave to you</h3>{all(s.needed.rule)}
        <h3>Submissions</h3>{all(s.sent, k => SENT[k])}</details>)}</>}
    <details><summary>The next {m.next20.of} jobs a run starts on: {m.next20.jobs.length} so far, at {m.next20.employers} employer{m.next20.employers === 1 ? '' : 's'}</summary>
      <p className="provenance">In order, stops included. They show what to fix first; {m.next20.of} jobs can't prove how accurate it is.</p>
      <ol>{m.next20.jobs.map(j => <li key={j.id}>{link(j.id)} <small>{j.site} · {j.code ? words(j.code) : 'running'}{j.detail ? ` (${words(j.detail)})` : ''} · {CHECK[j.check]}</small></li>)}</ol></details></>;
}

// On the job's page, once Fill has filled its form: look at every field before you change any, then say which were wrong.
type Check = {attempt: string | null; at: number | null; fields: {label: string; required: boolean; status?: string; state?: string}[]; review: {at: number; checked: number; wrong: string[]} | null};
export function FieldCheck({jobId}: {jobId: string}) {
  const [c, setC] = useState<Check | null>(null), [wrong, setWrong] = useState<number[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const load = () => call(`/jobs/${jobId}/field-review`).then(setC).catch(() => {});
  useEffect(() => { setC(null); setError(''); void load(); }, [jobId]);
  useEffect(() => { setWrong([]); }, [jobId, c?.attempt]);
  useLive(load, jobId, 3000);
  if (!c || (!c.review && !c.fields.length)) return null;
  if (c.review) return <p className="provenance">Your first check of the filled form, {dayOf(c.review.at)}: {c.review.wrong.length ? `${c.review.wrong.length} of ${c.review.checked} fields wrong or missing (${c.review.wrong.join(', ')})` : `all ${c.review.checked} fields right`}.</p>;
  const save = async () => { setBusy(true); setError('');
    try { setC(await call(`/jobs/${jobId}/field-review`, 'POST', {attempt: c.attempt, wrong})); } catch (e) { setError((e as Error).message); await load(); } finally { setBusy(false); } };
  return <details><summary>Check the filled form ({c.fields.length} fields)</summary>
    <p className="provenance">Look at every field on the employer's page before you change any. Tick each one that is wrong or missing. A question left open because Studio had no approved answer isn't an error. Marking a filled answer wrong pauses automatic Submit on that site until you resume it in Settings → Auto-apply. Only your first check is kept, and only the fields' names.</p>
    <ul>{c.fields.map((f, i) => <li key={i}><label><input type="checkbox" checked={wrong.includes(i)} onChange={() => setWrong(w => w.includes(i) ? w.filter(x => x !== i) : [...w, i])}/> {f.label}{f.state === 'empty' ? <small> · empty</small> : f.state === 'invalid' ? <small> · the page marks it invalid</small> : null}</label></li>)}</ul>
    {error && <p role="alert">{error}</p>}
    <p><button className="secondary" disabled={busy} onClick={() => void save()}>{wrong.length ? `Save: ${wrong.length} wrong or missing` : 'Save: every field was right'}</button></p></details>;
}
