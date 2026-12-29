import React, {useEffect, useRef, useState} from 'react';
import {AnswerField} from './answer-field.tsx';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {dayTime} from './dates.ts';

// Step 7c: the job's application form, answered ahead of time from your KB, reviewed here next to the resume.
// Needs-you rows first (asked once; questions with a known meaning are remembered for every form), then what fills
// automatically, voluntary EEO questions, and optional ones left blank. The extension applies this sheet by field id.
// Where each value really came from, in the same words everywhere.
const SRC: Record<string, string> = {kb: 'Your facts', answer: 'Your saved answer', model: 'Model suggestion'};
const DECLINE = /decline|don.t wish|prefer not|not to (say|disclose|answer|self)/i;

// Step 9f: on forms read from the page (Kula), the Education and Experience entries the extension fills entry by
// entry, from your facts, with the list choices you saved in the side panel. (Greenhouse's education is in the sheet.)
function ProfilePreview({jobId}: {jobId: string}) {
  const [p, setP] = useState<any>(null);
  useEffect(() => { void call(`/jobs/${jobId}/profile`).then(setP).catch(() => setP(null)); }, [jobId]);
  if (!p) return null;
  const pick = (v: string | null, choice?: string) => choice ? `${choice} (for ${v})` : v || '—';
  const when = (e: any) => `${e.start || '?'} – ${e.end || 'now'}`;
  return <section><h3>Entries filled one by one <span>{p.education.length + p.work.length}</span></h3><ul>
    {p.education.map((e: any) => <li key={e.key} className="fo-app-row fill"><div className="fo-app-q"><span>{e.institution}</span><em>education · from facts</em></div>
      <small>{e.degreeLevel} · {pick(e.area, e.areaChoice)} · {pick(e.location, e.locationChoice)} · {when(e)}</small></li>)}
    {p.work.map((e: any) => <li key={e.key} className="fo-app-row fill"><div className="fo-app-q"><span>{e.title} · {e.company}</span><em>experience · summary from the {p.source}</em></div>
      <small>{pick(e.location, e.locationChoice)} · {when(e)} · {e.summary.split('\n').filter(Boolean).length} bullets</small></li>)}
  </ul></section>;
}

export function ApplicationSheet({jobId, onCounts}: {jobId: string; onCounts: (c: any) => void}) {
  const [s, setS] = useState<any>(null), [edits, setEdits] = useState<Record<string, string>>({}), [busy, setBusy] = useState(''), [msg, setMsg] = useState<{text: string; error?: boolean} | null>(null);
  const load = async (refresh = false, cached = false) => {
    const d = await call(`/jobs/${jobId}/application${refresh ? '?refresh=1' : cached ? '?cached=1' : ''}`);
    setS(d); setEdits({});
    if (d.counts) onCounts({...d.counts, ready: d.ready});
    return d;
  };
  useEffect(() => { void load().catch(e => setMsg({text: e.message, error: true})); }, [jobId]);
  // Answers drafted in the background show up by themselves; not while you have unsaved edits or a button is working.
  useLive(() => !Object.keys(edits).length && !busy ? load() : undefined, jobId);
  const run = <A extends unknown[]>(name: string, f: (...a: A) => Promise<void>) => async (...a: A) => { setBusy(name); setMsg(null); try { await f(...a); } catch (e) { setMsg({text: (e as Error).message, error: true}); } finally { setBusy(''); } };


  const value = (r: any) => edits[r.id] ?? r.value ?? '';
  const save = run('save', async () => {
    // Save what you typed, plus every suggestion or sensitive KB value shown for confirmation (saving = your OK).
    const answers = s.rows.filter((r: any) => edits[r.id] !== undefined || (r.status === 'confirm' && r.value)).map((r: any) => ({id: r.id, label: r.label, value: value(r), baseValue:r.baseValue}));
    if (!answers.length) { setMsg({text: 'Nothing to save yet.'}); return; }
    const d = await call(`/jobs/${jobId}/answers`, 'PUT', {answers});
    const saved = `Saved ${d.saved} answer(s); ${d.remembered} remembered for every form, the rest for this job only.${d.restarted ? ' Nothing is left open, so Auto-apply runs this application again now.' : ''}`;
    setMsg({text: saved}); setBusy('reload');
    try { const sheet = await load(false, true);
      if (sheet.rows?.some((r: any) => r.held)) setMsg({text: `${saved} A saved answer still needs your OK below before it can fill.`});
    }
    catch (e) { setMsg({text: `${saved} The form summary could not refresh: ${(e as Error).message}`, error: true}); }
  });
  // Your saved answer disagrees with your profile: this OK covers only this job, question and answer.
  const okHeld = run('held', async (r: any) => {
    const d = await call(`/jobs/${jobId}/answers/conflict-ok`, 'POST', {label: r.label, value: r.held});
    await load(false, true); setMsg({text: `OK'd for this job only.${d.restarted ? ' Nothing is left open, so Auto-apply runs this application again now.' : ''}`});
  });
  const suggest = run('suggest', async (fresh?: boolean) => {
    const d = await call(`/jobs/${jobId}/application/suggest`, 'POST', fresh ? {fresh: true} : {});
    setS(d); setMsg({text: d.modelBlocked ? 'This employer forbids AI tools in applications: answer these yourself.' : 'Each is marked “Model suggestion”, with the line it says it came from. Edit them to sound like you, then Save to accept them.'});
  });
  // ✦ Studio draft: one written question (optional ones too) drafted from your facts into the box; Save keeps it.
  // Its own busy state: the background drafting on opening the form takes a minute or two and must not lock it.
  const [drafting1, setDrafting1] = useState<Record<string, boolean>>({});
  const draft = async (r: any) => {
    setDrafting1(x => ({...x, [r.id]: true}));
    try {
      const d = await call(`/jobs/${jobId}/application/draft`, 'POST', {id: r.id, label:r.label, type:r.type, maxLength:r.maxLength});
      if (d.value) setEdits(e => ({...e, [r.id]: d.value}));
      setMsg({text: d.value ? `${r.label.slice(0, 60)}: ${d.note}${d.evidence ? ` (the model's source: “${d.evidence}”)` : ''}. Save to keep it.` : d.note, error: !d.value && !d.opinion});
    } catch (e) { setMsg({text: (e as Error).message, error: true}); } finally { setDrafting1(x => ({...x, [r.id]: false})); }
  };
  // Open questions your KB doesn't answer (written answers, optional ones too, self-ratings, choices) get the model's pick once, as soon
  // as the form is open here (about a minute, on your machine). Sensitive and EEO questions never go to the model;
  // every pick waits for your OK.
  const drafting = useRef('');
  useEffect(() => {
    if (s?.rows?.some((r: any) => (r.status === 'ask' || (r.status === 'skip' && r.written)) && !r.sensitive && !r.eeo && !r.drafted) && drafting.current !== jobId) { drafting.current = jobId; void suggest(); }
  }, [s, jobId]);
  if (!s) return <div className="fo-app"><p className="fo-empty">{msg?.text || 'Reading this job’s application form…'}</p></div>;
  if (!s.rows) return <div className="fo-app"><p className="fo-empty">{s.note}</p><div className="fo-app-body"><ProfilePreview jobId={jobId}/></div></div>;
  const input = (r: any) => {
    const set = (v: string) => setEdits(e => ({...e, [r.id]: v}));
    if (r.slot === 'signature') return <span className="fo-app-file">Signed on the employer page</span>;
    if (r.type === 'file') return <span className="fo-app-file">{r.value || '—'}</span>;
    return <AnswerField q={r} value={value(r)} set={set}/>;
  };
  const row = (r: any) => <li key={r.id} className={`fo-app-row ${r.status}`}>
    <div className="fo-app-q"><span>{r.label}{r.required && <b className="fo-req">*</b>}</span>
      <em>{r.sensitive && !r.eeo ? 'sensitive · ' : ''}{r.approved ? 'Approved' : r.source ? SRC[r.source] || r.source : r.status === 'skip' ? 'skipped' : 'needs you'}{edits[r.id] !== undefined ? ' · edited' : ''}</em></div>
    {input(r)}
    {r.maxLength !== undefined && <small>{value(r).length} of {r.maxLength} characters</small>}
    {r.evidence && <small>The model's source: “{r.evidence}”</small>}{r.note && <small>{r.note}</small>}
    {r.held && edits[r.id] === undefined && <button className="secondary" disabled={!!busy} onClick={() => void okHeld(r)}>“{r.held}” is right for this job</button>}
    {r.written && !r.sensitive && !r.eeo && <button className="secondary" disabled={!!drafting1[r.id]} onClick={() => void draft(r)}>{drafting1[r.id] ? 'Drafting from your facts…' : '✦ Studio draft'}</button>}
    {r.eeo && r.options?.some((o: string) => DECLINE.test(o)) && <button className="secondary" onClick={() => setEdits(e => ({...e, [r.id]: r.options.find((o: string) => DECLINE.test(o))}))}>Decline to self-identify</button>}
  </li>;
  const groups: [string, any[]][] = [
    ['Needs you', s.rows.filter((r: any) => (r.status === 'ask' || r.status === 'confirm') && !r.eeo)],
    ['Voluntary (EEO)', s.rows.filter((r: any) => r.eeo && r.status !== 'fill')],
    ['Fills automatically', s.rows.filter((r: any) => r.status === 'fill')],
    ['Optional, left blank', s.rows.filter((r: any) => r.status === 'skip')],
  ];
  const dirty = Object.keys(edits).length > 0 || s.rows.some((r: any) => r.status === 'confirm' && r.value);
  return <div className="fo-app">
    <div className="fo-app-head">
      <div><b>{s.counts.requiredReady}/{s.counts.required}</b> required answers ready · {s.counts.filled} of {s.counts.fields} fields fill automatically
        <span className={`fo-pill ${s.ready ? 'ok' : 'bad'}`}>{s.ready ? 'Ready to apply' : `${s.counts.required - s.counts.requiredReady} required open`}</span></div>
      <div className="fo-tools">
        <button className="secondary" disabled={!!busy} onClick={() => void run('refresh', () => load(true))()}>Refresh form</button>
        <button className="secondary" disabled={!!busy} onClick={() => void suggest(true)}>{busy === 'suggest' ? 'Drafting from your facts (a minute or two; you can leave and come back)…' : 'Suggest from my facts'}</button>
        <button className="primary" disabled={!!busy || !dirty} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : busy === 'reload' ? 'Saved · updating form…' : 'Save answers'}</button>
      </div>
    </div>
    {msg && <div className={`fo-toast ${msg.error ? 'error' : ''}`} role="status">{msg.text}<button aria-label="Dismiss" onClick={() => setMsg(null)}>×</button></div>}
    <p className="provenance">Save answers for this application. Studio remembers answers to recognized recurring questions and asks for separate approval before filling sensitive answers across forms.</p>
    <div className="fo-app-body">
      {groups.map(([title, rows]) => rows.length > 0 && <section key={title}><h3>{title} <span>{rows.length}</span></h3><ul>{rows.map(row)}</ul></section>)}
      <p className="fo-empty">Form read from {s.source === 'ashby' ? 'Ashby' : 'Greenhouse'} ({s.board}) {dayTime(s.fetchedAt)}. Nothing is ever submitted; the extension fills these and you click Submit.</p>
    </div>
  </div>;
}
