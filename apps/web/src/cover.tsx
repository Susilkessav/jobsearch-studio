import React, {useEffect, useRef, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FoldRow, Section} from './pieces.tsx';
import {CoverAttachment, JOB_LETTER_SCOPE} from './cover-review.tsx';
import {dayOf, dayTime} from './dates.ts';

// The job's cover letter: drafted once by the local model from the facts that fit this job, checked on every save
// (claims your KB doesn't back block approval; tone notes don't), and approved into the PDF the extension attaches.

const ruleId = (line: string) => /\[([A-Z]-\d\d)\]/.exec(line)?.[1];
const message = (line: string) => line.replace(/^[✗!]\s*\[[A-Z]-\d\d\]\s*/, '');

export function CoverLetter({jobId}: {jobId: string}) {
  const [rules, setRules] = useState<Record<string, string>>({});
  useEffect(() => { void call('/rules').then(setRules).catch(() => {}); }, []);
  const [s, setS] = useState<any>(null), [text, setText] = useState(''), [busy, setBusy] = useState(''), [msg, setMsg] = useState<{text: string; error?: boolean} | null>(null);
  const load = async () => { const d = await call(`/jobs/${jobId}/cover`); setS(d); setText(d.text || ''); return d; };
  const run = (name: string, f: () => Promise<void>) => async () => { setBusy(name); setMsg(null); try { await f(); } catch (e) { setMsg({text: (e as Error).message, error: true}); } finally { setBusy(''); } };
  const draft = run('draft', async () => {
    const d = await call(`/jobs/${jobId}/cover/draft`, 'POST', {});
    setS({...s, ...d, approved: null}); setText(d.text);
    setMsg({error: !!d.checks.fails.length, text: d.checks.fails.length
      ? 'The draft needs corrections before approval. Review the checks below; your letter has not been approved.'
      : d.fallback ? 'The model draft failed its checks. A shorter draft using your recorded fact wording is ready for review. Check the fit and wording before approving.'
      : 'Draft ready for review. Automated checks passed; read it for accuracy and fit before approving.'});
  });
  const save = run('save', async () => { const d = await call(`/jobs/${jobId}/cover`, 'PUT', {text, baseSha:s.textSha}); setS({...s, ...d, approved: null}); setMsg({text: d.checks.fails.length ? 'Saved. Fix the failing rules before approving.' : 'Saved and checked against the cover letter rules.'}); });
  const approve = run('approve', async () => { const d = await call(`/jobs/${jobId}/cover/approve`, 'POST', {textSha: s.textSha}); const latest = await call(`/jobs/${jobId}/cover`);
    setS(latest); setText(t => t === (s.text || '') ? latest.text || '' : t);
    setMsg({text: `Approved · the extension attaches ${d.file} to Cover letter uploads`}); });
  // First open with no letter: draft one only when the form requires one (most forms offer an optional upload) and no
  // draft is already being written; otherwise you press Write.
  const started = useRef('');
  useEffect(() => { void load().then(d => { if (d.text === null && !d.aiBan && !d.writing && d.asked === 'required' && started.current !== jobId) { started.current = jobId; void draft(); } }).catch(e => setMsg({text: e.message, error: true})); }, [jobId]);
  // A draft started elsewhere (another tab, Auto-apply) lands here by itself; unsaved typing is never replaced.
  useLive(async () => { const d = await call(`/jobs/${jobId}/cover`); setS(d); setText(t => t === (s?.text || '') ? d.text || '' : t); }, jobId);
  if (!s) return <div className="fo-app"><p className="fo-empty">{msg?.text || 'Opening the cover letter…'}</p></div>;

  const dirty = text !== (s.text || ''), c = s.checks, blocked = !!c?.fails?.length, writing = busy === 'draft' || s.writing;
  const wait = s.waitSeconds >= 90 ? `about ${Math.round(s.waitSeconds / 60)} min, after what the model is doing now` : 'about a minute';
  const ASKED: Record<string, string> = {required: 'This form requires a cover letter.', optional: "This form offers an optional cover-letter upload: write one only if you want to.", no: "This form doesn't ask for a cover letter.", unknown: ''};
  return <div className="fo-app">
    <div className="fo-app-head">
      <div>{c ? <><b>{c.words}</b> words</> : 'No letter yet'}
        <span className={`fo-pill ${s.approved && !dirty ? 'ok' : dirty || blocked ? 'bad' : ''}`}>{s.approved && !dirty ? 'Approved' : dirty ? 'Unsaved changes' : blocked ? `${c.fails.length} rule(s) to fix` : s.text ? 'Not approved yet' : 'Empty'}</span></div>
      <div className="fo-tools">
        <button className="secondary" disabled={!!busy || writing || s.aiBan} title={s.aiBan ? 'This employer forbids AI tools' : ''} onClick={() => { if (!dirty || confirm('Replace your unsaved text with a fresh draft?')) void draft(); }}>{writing ? `Being written (${wait})…` : s.text ? 'Redraft' : 'Write from my facts'}</button>
        <button className="secondary" disabled={!!busy || !dirty} onClick={() => void save()}>{busy === 'save' ? 'Checking…' : 'Save & check'}</button>
        <button className="primary" disabled={!!busy || dirty || !s.text || blocked || !!s.approved} title={dirty ? 'Save first' : blocked ? 'Fix the failing rules first' : ''} onClick={() => void approve()}>{busy === 'approve' ? 'Compiling…' : s.approved ? 'Approved ✓' : 'Approve letter'}</button>
      </div>
    </div>
    {msg && <div className={`fo-toast ${msg.error ? 'error' : ''}`} role="status">{msg.text}<button aria-label="Dismiss" onClick={() => setMsg(null)}>×</button></div>}
    <div className="fo-app-body fo-cover">
      <p className="fo-empty">{JOB_LETTER_SCOPE}</p>
      {ASKED[s.asked] && <p className="fo-empty">{ASKED[s.asked]}</p>}
      {s.aiBan && <p className="fo-empty">This employer forbids AI tools in applications: “{s.aiBan}”. Write the letter yourself; the checks still run when you save.</p>}
      <p className="fo-empty">Body only: the date, “Dear Hiring Manager,” and your signature are added under your resume’s header. Separate paragraphs with a blank line.</p>
      <textarea aria-label="Cover letter" value={text} onChange={e => setText(e.target.value)} placeholder="Three short paragraphs: what draws you to this job, the two results that answer its top asks, and a direct close." onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (dirty && !busy) void save(); } }}/>
      {c && !dirty && (c.fails.length > 0 || c.warnings.length > 0) && <ul>
        {[...c.fails.map((f: string) => [f, 'fails · blocks approval']), ...c.warnings.map((f: string) => [f, 'warning'])].map(([f, level]) => { const id = ruleId(f); return <li key={f} className={`fo-app-row ${level.startsWith('fails') ? 'ask' : ''}`}><div className="fo-app-q"><span><b>{id}</b> {message(f)}</span><em>{level}</em></div>{id && rules[id] && <small>{rules[id]}</small>}</li>; })}
      </ul>}
      {c && !dirty && !c.fails.length && !c.warnings.length && <p className="fo-empty">Every cover letter rule passes (resume/kb/COVER_RULES.md).</p>}
      {s.approved && !dirty && <p className="fo-empty">Approved {dayTime(s.approved.at)} · {s.approved.file} · editing the text unapproves it. <CoverAttachment jobId={jobId} sha={s.approved.pdfSha}/></p>}
    </div>
  </div>;
}

// The letter bank (docs/archive/STEADY-APPLYING.md phase 4): one letter per role family, approved once. Every job whose
// form takes a letter then gets it with its own company and role, already approved, and Fill attaches it.
export function LetterBank() {
  const [d, setD] = useState<any>(null), [text, setText] = useState<Record<string, string>>({}), [busy, setBusy] = useState(''), [msg, setMsg] = useState('');
  const load = async () => setD(await call('/letter-bank'));
  useEffect(() => { void load().catch(e => setMsg(e.message)); }, []);
  const run = (name: string, f: () => Promise<string>) => async () => { setBusy(name); setMsg(''); try { setMsg(await f()); await load(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); } };
  if (!d) return null;
  return <div className="letter-bank"><Section title="Cover letters" say={<>One letter per kind of role, approved once. Studio puts in each employer's name where it says {'{{Company}}'} and the job title where it says {'{{Role}}'}, and Fill attaches it wherever a form takes a letter. Postings that forbid AI help never get one, and a letter you write for one job always wins.</>}>
    {msg && <p role="status" className="banner notice">{msg}</p>}
    {d.families.map((f: any) => { const t = text[f.family] ?? f.text, edited = t !== f.text, fails = f.checks?.fails || [], warns = f.checks?.warnings || [];
      return <FoldRow key={f.family} label={`${f.label} cover letter`} title={f.label} say={`${f.approved ? `Approved ${dayOf(f.at)}` : f.text ? 'Waiting for your approval' : 'Not written yet'}${edited ? ' · changes not saved' : ''}`}>
        <textarea aria-label={`${f.label} letter`} rows={12} value={t} onChange={e => setText(x => ({...x, [f.family]: e.target.value}))} placeholder="Draft it from your facts, or write it here with {{Company}} and {{Role}}."/>
        {fails.map((x: string) => <small key={x} className="source-error">{x}</small>)}
        {warns.map((x: string) => <small key={x}>{x}</small>)}
        <div className="detail-actions">
          <button className="secondary" disabled={!!busy} onClick={run('d' + f.family, async () => { await call('/letter-bank/draft', 'POST', {family: f.family}); setText(x => { const n = {...x}; delete n[f.family]; return n; }); return `${f.label}: drafted from your facts and recent postings. Read it, edit, then approve.`; })}>{busy === 'd' + f.family ? 'Writing… (about a minute)' : f.text ? 'Draft again' : 'Draft from my facts'}</button>
          {edited && <button className="secondary" disabled={!!busy} onClick={run('s' + f.family, async () => { await call('/letter-bank', 'PUT', {family: f.family, text: t}); setText(x => { const n = {...x}; delete n[f.family]; return n; }); return 'Saved and checked.'; })}>Save</button>}
          {f.text && !f.approved && !edited && <button className="primary" disabled={!!busy || fails.length > 0} onClick={run('a' + f.family, async () => { const r = await call('/letter-bank/approve', 'POST', {family: f.family, textSha: f.textSha}); return `Approved. ${r.applying} open application${r.applying === 1 ? '' : 's'} for ${f.label.toLowerCase()} roles get it now.`; })}>Approve this letter</button>}
        </div>
      </FoldRow>; })}
  </Section></div>;
}
