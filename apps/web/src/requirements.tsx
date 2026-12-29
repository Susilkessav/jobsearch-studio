import React, {useEffect, useState} from 'react';
import {BETA} from './beta.ts';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {dayOf} from './dates.ts';

// F02: what the posting requires and prefers, line by line, with your evidence and real gaps. Lines are the posting's
// own words; correct any of them (you have it, it's a gap, it doesn't matter for you).
const LABEL: Record<string, string> = {met: 'You have it', partial: 'Partly', gap: 'Gap', check: 'Check yourself', ignored: "Doesn't matter"};
const COLOR: Record<string, string> = {met: 'var(--brand-ink)', partial: 'var(--you-ink)', gap: 'var(--bad-ink)', check: 'var(--ink-muted)', ignored: 'var(--ink-faint)'};
const ON_PAGE: Record<string, string> = {shown: 'On this resume', listed: 'Only in your SKILLS list, no bullet shows it', missing: 'Not on this resume, though your facts back it'};
// The match in the posting's own lines, not dictionary words: what you have, what this resume shows, what's a gap.
export const matchText = (s: any) => `Required: ${s.requiredMet} of ${s.required ?? '?'} lines you have${s.resume ? ` (${s.resume.shown} shown by a bullet on this resume${s.resume.listed ? `, ${s.resume.listed} only in SKILLS` : ''}${s.resume.missing ? `, ${s.resume.missing} not on it` : ''})` : ''} · ${s.requiredGaps} gaps · ${s.requiredCheck} to check yourself.`;

// With the draft: the honest match, and a recruiter's 30-second check on the top third of the page.
export function ResumeMatch({jobId}: {jobId: string}) {
  const [r, setR] = useState<any>(null), [m, setM] = useState<any>(null);
  // By meaning (local embeddings): slower than the rest, so it loads on its own and the card shows without it.
  useEffect(() => { setM(null); fetch(`/api/v1/jobs/${jobId}/meaning`).then(x => x.ok ? x.json() : null).then(setM).catch(() => {}); }, [jobId, r?.glance?.top]);
  const load = () => fetch(`/api/v1/jobs/${jobId}/requirements`).then(x => x.json()).then(setR).catch(() => {});
  useEffect(() => { void load(); }, [jobId]);
  useLive(load, jobId);
  if (!r?.glance) return null;
  // A section, not a div: inside the draft's row a div would be laid out as one of its columns.
  return <section className="evidence" style={{marginTop: 10, fontSize: 'var(--type-small)', color: 'var(--ink-muted)'}}>
    <p style={{margin: 0}}><strong>Match</strong> · {r.summary.required ? matchText(r.summary) : 'The posting has no required section this reader found; see Fit for its lines.'}</p>
    <p style={{margin: '8px 0 0'}}><strong>A recruiter's 30-second check · {r.glance.score}</strong> · the top third of the page, what someone skimming reads first</p>
    <ul style={{margin: '4px 0 0', paddingLeft: 18}}>{r.glance.checks.map((c: any) => <li key={c.name}><span style={{color: c.ok ? 'var(--brand-ink)' : 'var(--you-ink)', fontWeight: 600}}>{c.ok ? '✓' : '✗'}</span> {c.name}: {c.detail}</li>)}</ul>
    {m && <Meaning m={m}/>}
    <Judge jobId={jobId}/>
  </section>;
}

// The required lines by meaning: how many have a bullet close to them, and the ones that don't, with the nearest
// bullet. A far line is worth a look: a fact may prove it in other words, or it's a real gap.
function Meaning({m}: {m: any}) {
  if (!m.available) return <p style={{margin: '8px 0 0'}}><strong>By meaning</strong> · not checked: {m.why}</p>;
  if (!m.lines.length) return null;
  const close = m.lines.filter((l: any) => l.band === 'close').length, weak = m.lines.filter((l: any) => l.band !== 'close').sort((a: any, b: any) => a.score - b.score);
  return <>
    <p style={{margin: '8px 0 0'}}><strong>By meaning</strong> · {close} of {m.lines.length} required lines have a bullet close to them (local {m.model}, advice only)</p>
    {weak.length > 0 && <ul style={{margin: '4px 0 0', paddingLeft: 18}}>{weak.slice(0, 5).map((l: any) => <li key={l.key}>
      <span style={{color: l.band === 'far' ? 'var(--you-ink)' : 'var(--ink-muted)', fontWeight: 600}}>{l.band === 'far' ? 'far' : 'some'} {l.score.toFixed(2)}</span> {l.line.slice(0, 110)}
      {l.bullet && <div style={{opacity: 0.75}}>nearest: {l.bullet.slice(0, 110)}</div>}</li>)}</ul>}
  </>;
}

// A hiring manager's read (E2): on your click, the model scores every bullet as the role's reader and names the 3
// weakest with one reason each. About half a minute on the local model; advice only, it changes nothing.
function Judge({jobId}: {jobId: string}) {
  const [j, setJ] = useState<any>(null), [busy, setBusy] = useState(false);
  useEffect(() => setJ(null), [jobId]);
  const read = () => { setBusy(true); fetch(`/api/v1/jobs/${jobId}/judge`, {method: 'POST'}).then(x => x.json()).then(setJ).catch(() => setJ({available: false, why: 'Studio did not answer.'})).finally(() => setBusy(false)); };
  return <div style={{margin: '8px 0 0'}}>
    <strong>A hiring manager's read</strong> · {busy ? 'reading every bullet (about half a minute)…' : j ? (j.available ? `bullets average ${j.average} of ${j.outOf} as a ${j.role.replace(/_/g, ' ')} reader would score them` : `not read: ${j.why}`) : 'each bullet scored for specifics, difficulty, ownership, result and this reader'}
    {!busy && <button style={{marginLeft: 8}} onClick={read}>{j ? 'Read again' : 'Read it'}</button>}
    {j?.available && <ul style={{margin: '4px 0 0', paddingLeft: 18}}>{j.weakest.map((w: any) => <li key={w.bullet}>
      <span style={{color: w.total <= 4 ? 'var(--you-ink)' : 'var(--ink-muted)', fontWeight: 600}}>{w.total}/{j.outOf}</span> {w.bullet.slice(0, 110)}
      <div style={{opacity: 0.75}}>{w.why}</div></li>)}</ul>}
  </div>;
}

// H-1B history from the Labor Department's public LCA file (npm run sponsors): how often this employer files, and for
// titles like this one. Filing is not a promise to sponsor you; no filings is worth asking about before applying.
function Sponsorship({jobId}: {jobId: string}) {
  const [d, setD] = useState<any>(null);
  useEffect(() => { void fetch(`/api/v1/jobs/${jobId}/sponsorship`).then(x => x.json()).then(setD).catch(() => null); }, [jobId]);
  if (!d) return null;
  if (!d.loaded) return BETA ? null : <p className="provenance">Sponsorship history: not loaded yet. Download the Labor Department's LCA file into data/lca/ and run npm run sponsors.</p>;
  const s = d.sponsor, money = (n: number | null) => n ? ` ${'$'}${Math.round(n / 1000)}k` : '';
  const span = d.loaded.quarters.join(', ');
  if (!s?.found) return <p className="provenance">Sponsorship history ({span}): no H-1B filings under this employer's name in those months. Check the posting or ask before applying.</p>;
  return <p className="provenance">Sponsorship history ({span}, public LCA data): {s.filings.toLocaleString()} H-1B filings, {s.certified.toLocaleString()} certified
    {s.similar ? ` · ${s.similar.filings} for titles like this one (${s.similar.titles.slice(0, 3).map((t: any) => t.title + money(t.medianWage)).join('; ')})` : ' · none for titles like this one'}
    {Object.keys(s.earlier).length ? ` · earlier: ${Object.entries(s.earlier).map(([y, n]) => `FY${y} ${n}`).join(', ')}` : ''}
    {s.names.length > 1 ? ` · filed as ${s.names.slice(0, 3).join(', ')}` : ''}
    {d.points ? ` · adds ${d.points} points to this job's priority` : ''}</p>;
}

// How old the posting is, and whether it is a repost (freshness.ts). Old is a rule of thumb; Insights checks it on
// your own replies.
function Freshness({jobId}: {jobId: string}) {
  const [f, setF] = useState<any>(null);
  useEffect(() => { void fetch(`/api/v1/jobs/${jobId}/freshness`).then(x => x.json()).then(setF).catch(() => null); }, [jobId]);
  if (!f || f.days === null) return null;
  return <p className="provenance">Posted {f.days === 0 ? 'today' : `${f.days} day${f.days === 1 ? '' : 's'} ago`}{f.fromBoard ? '' : ' (first seen by Studio)'}
    {f.old ? ' · over 30 days old: apply soon or ask someone there whether it is still open' : ''}
    {f.repostOf ? ` · a repost: the same role here was first seen ${dayOf(f.repostOf.firstSeenAt)}` : ''}</p>;
}

// The same counts as matchText, as numbers with one bar: a piece for each kind of required line, as long as its count.
function AskSum({s, preferred}: {s: any; preferred: number}) {
  const all = s.required || 0, parts = [['sent', s.requiredMet], ['people', s.requiredGaps], ['answer', s.requiredCheck], ['rest', all - s.requiredMet - s.requiredGaps - s.requiredCheck]].filter(([, n]) => Number(n) > 0);
  const tile = (tone: string, n: string | number, say: string) => <div><dt><i className={`tone-${tone}`} aria-hidden="true"/>{say}</dt><dd>{n}</dd></div>;
  return <div className="ask-sum">
    {parts.length > 0 && <div className="ask-bar" aria-hidden="true">{parts.map(([tone, n]) => <i key={tone} className={`tone-${tone}`} style={{flexGrow: Number(n)}}/>)}</div>}
    {(all > 0 || preferred > 0) && <dl>{all > 0 && <>{tile('sent', `${s.requiredMet} of ${all}`, 'Required you have')}{tile('people', s.requiredGaps, 'Gaps')}{tile('answer', s.requiredCheck, 'To check yourself')}</>}{preferred > 0 && tile('prepare', `${s.preferredMet} of ${preferred}`, 'Preferred you have')}</dl>}
    {s.resume && <p>On this resume: {s.resume.shown} shown by a bullet{s.resume.listed ? `, ${s.resume.listed} only in SKILLS` : ''}{s.resume.missing ? `, ${s.resume.missing} not on it` : ''}.</p>}
    <p>A missing line is not a rejection, and a match is not a promise.</p></div>;
}

export function Requirements({jobId}: {jobId: string}) {
  const [r, setR] = useState<any>(null), [err, setErr] = useState('');
  // call() throws on a refusal; reading an error as the posting's lines took the whole page down.
  const load = () => call(`/jobs/${jobId}/requirements`).then(d => { setR(d); setErr(''); }).catch(e => setErr(e.message));
  useEffect(() => { void load(); }, [jobId]);
  useLive(load, jobId); // a new draft changes what the page shows
  const mark = async (key: string, verdict: string | null) => { await fetch(`/api/v1/jobs/${jobId}/requirements/${key}`, {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({verdict})}); await load(); };
  if (err) return <p role="alert">{err}</p>;
  if (!r) return <p role="status">Reading the posting…</p>;
  const line = (x: any) => <li key={x.key} style={{marginBottom: 12}}>
    <span style={{color: COLOR[x.status], fontWeight: 600, marginRight: 8}}>{LABEL[x.status]}</span>{x.line}
    {x.have.length > 0 && <div style={{fontSize: 'var(--type-small)', color: 'var(--ink-muted)'}}>Backed by your facts: {x.have.join(', ')}{x.evidence.length ? ` (${x.evidence.map((e: any) => e.where).join(', ')})` : ''}</div>}
    {x.resume && <div style={{fontSize: 'var(--type-small)', color: x.resume === 'shown' ? 'var(--brand-ink)' : 'var(--you-ink)'}}>{ON_PAGE[x.resume]}{x.proof[0] ? `: “${x.proof[0]}”` : ''}</div>}
    {x.gaps.length > 0 && <div style={{fontSize: 'var(--type-small)', color: 'var(--bad-ink)'}}>No exposure in your facts: {x.gaps.join(', ')}</div>}
    {x.constraints.length > 0 && <div style={{fontSize: 'var(--type-small)', color: 'var(--ink-muted)'}}>Yours to judge: {x.constraints.join(', ')}</div>}
    <div className="ask-yours" role="group" aria-label="Your answer">{(['have', 'gap', 'ignore'] as const).map(v => <button key={v} className={`tone-${v === 'have' ? 'sent' : v === 'gap' ? 'people' : 'rest'}`} aria-pressed={x.yours?.verdict === v} onClick={() => void mark(x.key, x.yours?.verdict === v ? null : v)}>{x.yours?.verdict === v ? '✓ ' : ''}{v === 'have' ? 'I have it' : v === 'gap' ? "It's a gap" : "Doesn't matter"}</button>)}</div>
  </li>;
  const s = r.summary;
  return <section>
    <Freshness jobId={jobId}/>
    <Sponsorship jobId={jobId}/>
    {r.jdChange && <div role="alert" className="checklist" style={{borderColor: 'var(--you-ink)'}}>
      <strong style={{color: 'var(--you-ink)'}}>The posting changed after your resume was drafted</strong> (version {r.jdChange.draftedAgainst} → {r.jdChange.latest}, {dayOf(r.jdChange.changedAt)}). Check whether the resume still fits.
      {r.jdChange.added.length > 0 && <><div>Added:</div><ul>{r.jdChange.added.map((l: string) => <li key={l}>{l}</li>)}</ul></>}
      {r.jdChange.removed.length > 0 && <><div>Removed:</div><ul>{r.jdChange.removed.map((l: string) => <li key={l}>{l}</li>)}</ul></>}
    </div>}
    <AskSum s={s} preferred={r.preferred.length}/>
    <h2>Required</h2>{r.required.length ? <ul>{r.required.map(line)}</ul> : <p>No required section found in the posting.</p>}
    {r.preferred.length > 0 && <><h2>Preferred</h2><ul>{r.preferred.map(line)}</ul></>}
    {r.constraints.length > 0 && <><h2>Elsewhere in the posting</h2><ul>{r.constraints.map(line)}</ul></>}
  </section>;
}
