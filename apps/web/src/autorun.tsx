import {runControls} from '../../../packages/contracts/src/application-actions.ts';
import {changeRun, ScheduleTime} from './application-actions.tsx';
// The job page's Auto-apply run (docs/archive/AUTO-APPLY-AGENTS.md phases 1–2): what a run can do on this job's site,
// Run now or Schedule for a time you pick, and the latest run's steps as they happen (signing in, waiting for the
// emailed code, each page filled, the check before Submit). After a run stops, "Run Auto-apply again" (RunAgain in
// workspace.tsx) stays the button; this panel shows the steps and the time controls.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FoldRow, Row, Section} from './pieces.tsx';
import {FieldCheck} from './run-measures.tsx';

type Run = {site: {kind: string; say: string; block: string | null}; employer: string | null; ad: boolean; standing?: boolean; state: string | null; due: number | null; mode: string; runner: string;
  resumeApproved: boolean; actions?: ReturnType<typeof runControls>; steps: {at: number; text: string; end?: string}[];
  warning?: string | null; last?: {id: string; started_at: number; ended_at: number | null; code: string | null; reason: string | null; submit: 'no' | 'maybe' | 'yes' | null; detail?: string | null; stage?: string | null} | null};
const SUBMIT = {no: 'No, not pressed', maybe: 'Maybe: check the employer page or confirmation email', yes: 'Yes, pressed'};
const time = (t: number) => new Date(t).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit', second: '2-digit'});
const when = (t: number) => new Date(t).toLocaleString(undefined, {weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
// The date-time box wants local time without a zone: an hour from now, rounded to the minute.
const local = (ms: number) => new Date(Date.now() + ms - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16), later = () => local(3600000);

export function RunPanel({jobId, submitted}: {jobId: string; submitted: boolean}) {
  const [r, setR] = useState<Run | null>(null), [at, setAt] = useState(later), [busy, setBusy] = useState(''), [msg, setMsg] = useState('');
  const [same, setSame] = useState<{jobs: {id: string; company: string; title: string; location: string; ad: boolean}[]; waiting: {url: string; title: string}[]}>({jobs: [], waiting: []});
  const load = () => call(`/jobs/${jobId}/auto/run`).then(setR).catch(() => {});
  const loadSame = () => call(`/jobs/${jobId}/same-opening`).then(setSame).catch(() => {});
  useEffect(() => { setSame({jobs: [], waiting: []}); void load(); void loadSame(); }, [jobId]);
  useLive(load, jobId, 1500);
  if (!r) return null;
  const schedule = (time?: number) => async () => {
    setBusy(time ? 'schedule' : 'now'); setMsg('');
    try { await changeRun(jobId, 'schedule', time); setMsg(time ? `Scheduled for ${when(time)}.` : 'Starting now: the steps show below as it works.'); await load(); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(''); }
  };
  // An ad's job (LinkedIn, Indeed …): look for the employer's own posting now, instead of waiting for the hourly search.
  const find = async () => { setBusy('find'); setMsg('');
    try { const x = await call(`/jobs/${jobId}/employer-posting`, 'POST', {}); setMsg(x.found ? `Found what may be it (${x.how}). It's its own job, with its own resume and approvals: choose one of the two.` : `Not found: ${x.how}. Apply from the ad's own "Apply" link.`); await load(); await loadSame(); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(''); } };
  const running = r.state === 'running';
  const canRun = !submitted && (r.actions || runControls({...r, resumeApproved: !!r.resumeApproved, blocked: r.site.block})).schedule;
  const where = r.runner === 'studio' ? "in Studio's own browser" : 'in your Chrome';
  return <div className="run-panel">
    {same.jobs?.map(o => <p className="provenance" key={o.id}>May be the same opening as {o.ad ? 'the ad' : "the employer's own posting"}: <a href={`#application/${o.id}`}>{o.company} · {o.title}</a>{o.location ? ` (${o.location})` : ''}. It's its own job, with its own resume and approvals. Choose one: only one of them can be applied to.</p>)}
    {same.waiting?.map(w => <p className="provenance" key={w.url}>This may be the employer's own posting: <a href={w.url} target="_blank" rel="noreferrer">{w.title} ↗</a>. Studio is importing it as its own job. If it doesn't appear, import that link yourself.</p>)}
    {r.employer && <p className="provenance">The employer's page saved for this job: <a href={r.employer} target="_blank" rel="noreferrer">{(() => { try { return new URL(r.employer).hostname; } catch { return r.employer; } })()} ↗</a>. Nothing proves it's this job's posting, so only your own Fill can use it.</p>}
    {r.site.block && r.ad && !submitted && <p><button className="secondary" disabled={!!busy} onClick={() => void find()}>{busy === 'find' ? 'Searching the employer’s boards…' : 'Find the employer’s own posting'}</button></p>}
    {r.site.block ? <p className="banner notice">{r.site.block}</p> : !submitted && <p className="provenance">{r.site.kind === 'tested' && r.standing ? 'Tested site, and you allowed it to submit without asking: it submits by itself when every check passes; otherwise it stops and says why.' : r.site.say} Runs {where}{r.mode === 'trial' ? ', in Trial: it stops before Submit' : ''}.</p>}
    {r.due && r.state === 'scheduled' && <p><strong>Auto-apply runs {r.due <= Date.now() + 60000 ? 'in a moment' : `at ${when(r.due)}`}.</strong></p>}
    {canRun && <div className="run-controls">
      <button className="primary" disabled={!!busy} onClick={schedule()}>{busy === 'now' ? 'Starting…' : 'Run now'}</button>
      <ScheduleTime label="Run Fill at" value={at} set={setAt} min={local(0)}/>
      <button className="secondary" disabled={!!busy || !at} onClick={schedule(new Date(at).getTime())}>{busy === 'schedule' ? 'Scheduling…' : r.state === 'scheduled' ? 'Change the time' : 'Schedule'}</button>
    </div>}
    {!submitted && !r.site.block && !r.resumeApproved && <p className="provenance">Approve the resume first; then you can run or schedule Auto-apply here.</p>}
    {!submitted && r.mode === 'off' && !r.site.block && <p className="provenance">Auto-apply is Off. Turn it on under <a href="#rules">Settings → Auto-apply</a> to run it.</p>}
    {msg && <p role="status">{msg}</p>}
    {r.warning && <p role="alert" className="banner error">{r.warning}</p>}
    {/* The latest run's record: one main reason, and whether Submit was pressed. */}
    {r.last?.ended_at && r.last.submit && <p className="provenance">Run record ({r.last.id.slice(0, 8)}, {when(r.last.started_at)}): {r.last.code?.replace(/_/g, ' ')}{r.last.detail ? ` (${r.last.detail.replace(/_/g, ' ')})` : ''}: {r.last.reason}
      {' '}<strong>Submit: {SUBMIT[r.last.submit]}.</strong></p>}
    <FieldCheck jobId={jobId}/>
    {r.steps.length > 0 && <div className="run-steps"><h4>{running ? 'Working now' : 'Last run'}</h4>
      <ol aria-live="polite">{r.steps.map((s, i) => <li key={i} className={s.end ? `end ${s.end}` : ''}>
        <time>{time(s.at)}</time><span>{running && i === r.steps.length - 1 && <span className="spinner"/>}{s.text}</span></li>)}</ol></div>}
  </div>;
}

// Settings → Auto-apply (phase 5): the way to the application the navigator chose on each site. Approve one
// and it is used without asking the model again (while the page still shows those words); Forget drops it.
export function NavMemory() {
  const [sites, setSites] = useState<{host: string; text: string; uses: number; at: number; approved: boolean; why?: string}[] | null>(null), [error, setError] = useState('');
  const load = () => call('/navigate/memory').then(d => setSites(d.sites)).catch(() => {});
  useEffect(() => { void load(); }, []);
  if (!sites?.length) return null;
  const act = (host: string, action: string) => async () => { setError(''); try { await call(`/navigate/memory/${encodeURIComponent(host)}`, 'POST', {action}); await load(); } catch (e) { setError((e as Error).message); } };
  return <FoldRow label="Ways to the application Studio learned" title="Ways to the application Studio learned" say={`${sites.length} site${sites.length === 1 ? '' : 's'} · ${sites.filter(s => !s.approved).length} not approved yet`}>
    <p className="provenance">Where Fill found no form, the navigator chose which link or button opens the application (from the page's words only, never your answers). Approve one and that site no longer asks the model.</p>
    {error && <p role="alert">{error}</p>}
    <table><thead><tr><th scope="col">Site</th><th scope="col">Pressed</th><th scope="col">Times</th><th scope="col"></th></tr></thead>
      <tbody>{sites.map(s => <tr key={s.host}><th scope="row">{s.host}</th><td>"{s.text}"{s.why ? <small> · {s.why}</small> : null}</td><td>{s.uses}</td>
        <td>{s.approved ? 'Approved ' : <button className="secondary" onClick={act(s.host, 'approve')}>Approve</button>} <button className="text-button" onClick={act(s.host, 'forget')}>Forget</button></td></tr>)}</tbody></table>
  </FoldRow>;
}

// Site health (reliability plan step 4): per site and extension version over 7 days, runs that reached the form,
// how many broke on Studio's side, submissions and the top stops. A site that may submit by itself pauses when its
// clean share halves (the server's checkSiteHealth); it shows above with its reason.
type Tally = {runs: number; clean: number; broken: number};
type Health = {site: string; week: Tally; before: Tally; versions: ({version: string} & Tally)[]; submitted: number; confirmed: number; codes: {code: string; n: number}[]};
const pct = (t: Tally) => t.runs ? `${Math.round(100 * t.clean / t.runs)}%` : '—';
function SiteHealth({health}: {health: Health[]}) {
  if (!health.length) return null;
  const runs = health.reduce((n, h) => n + h.week.runs, 0), clean = health.reduce((n, h) => n + h.week.clean, 0);
  return <FoldRow label="Site health, last 7 days" title="Site health, last 7 days" say={`${clean} of ${runs} runs clean, on ${health.length} site${health.length === 1 ? '' : 's'}`}>
    <p className="provenance">Clean: the run reached the form and nothing broke on Studio's side (a question waiting for you counts as clean). Broken: no form, a changed page, the resume not shown, the wrong form, or a field that failed to fill.</p>
    <table><thead><tr><th scope="col">Site</th><th scope="col">Clean</th><th scope="col">Week before</th><th scope="col">By extension version</th><th scope="col">Submitted</th><th scope="col">Top stops</th></tr></thead>
      <tbody>{health.map(h => <tr key={h.site}><th scope="row">{h.site}</th>
        <td>{pct(h.week)} <small>of {h.week.runs}</small></td><td>{pct(h.before)}</td>
        <td>{h.versions.map(v => <small key={v.version}>{v.version}: {v.clean}/{v.runs} </small>)}</td>
        <td>{h.submitted}{h.confirmed ? <small> ({h.confirmed} confirmed)</small> : null}</td>
        <td><small>{h.codes.map(c => `${c.code.replace(/_/g, ' ')} ${c.n}`).join(', ')}</small></td></tr>)}</tbody></table>
  </FoldRow>;
}

// Settings → Auto-apply (phase 7, owner's decision): clean submissions per site. Three on a site
// (you approved what Studio would send, then submitted it yourself, with nothing changed) and Studio offers to trust it:
// then Auto-apply may submit there by itself, still only after your approval of each application and every check.
export function SiteTrust() {
  const [d, setD] = useState<{need: number; sites: {site: string; clean: {jobId: string; company: string; title: string; at: number}[]; builtIn: boolean; trusted: {at: number} | null; suggest: boolean}[]; submits?: string[]; paused?: {site: string; at: number; why: string}[]; health?: Health[]} | null>(null), [error, setError] = useState('');
  const load = () => call('/auto/trust').then(setD).catch(() => {});
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  const act = (site: string, action: string) => async () => {
    if (action === 'trust' && !confirm(`Let Auto-apply submit on ${site} by itself? Each application still needs your approval of what will be sent, and every check before Submit still runs.`)) return;
    setError(''); try { await call(`/auto/trust/${encodeURIComponent(site)}`, 'POST', {action}); await load(); } catch (e) { setError((e as Error).message); } };
  // A site ready to be trusted is yours to decide, so it is a row of its own, never inside the fold.
  return <Section title="Sites that may submit automatically" say={<>Greenhouse is Tested. Another site earns it with {d.need} clean submissions: you approved what Studio would send, then submitted it yourself with the same resume and no answer changed. Workday stops at its Review page for you by design.</>}>
    {error && <p role="alert">{error}</p>}
    {/* Any of them can be paused, Greenhouse too: it also stops a Submit not pressed yet, and changes nothing sent. */}
    {(d.submits || []).map(site => <Row key={site} title={site} say="May submit by itself">
      <button className="secondary" onClick={act(site, 'pause')} aria-label={`Pause automatic submission on ${site}`}>Pause</button></Row>)}
    {d.sites.filter(s => s.suggest && !s.trusted && !s.builtIn).map(s => <Row key={s.site} title={s.site} say={`${s.clean.length} clean submissions: it can submit by itself if you say so`}>
      <button className="primary" onClick={act(s.site, 'trust')}>Let it submit automatically</button></Row>)}
    {/* A morning sample you marked wrong pauses automatic submission there (phase 6). */}
    {(d.paused || []).map(p => <p key={p.site} role="status" className="banner notice">Automatic submission on <b>{p.site}</b> is paused since {new Date(p.at).toLocaleDateString()}: {p.why}. <button className="secondary" onClick={act(p.site, 'resume')} aria-label={`Resume automatic submission on ${p.site}`}>Resume</button></p>)}
    <SiteHealth health={d.health || []} />
    <FoldRow label="Clean submissions by site" title="Clean submissions by site" say={d.sites.length ? `${d.sites.length} site${d.sites.length === 1 ? '' : 's'} · ${d.need} needed to submit by itself` : 'None yet'}>
    {!d.sites.length ? <p className="provenance">No clean submissions yet. On a site that isn't Tested, Auto-apply fills the form and shows what it would send; approve it, then press Submit on the page yourself.</p>
    : <table><thead><tr><th scope="col">Site</th><th scope="col">Clean submissions</th><th scope="col"></th></tr></thead>
      <tbody>{d.sites.map(s => <tr key={s.site}><th scope="row">{s.site}</th>
        <td>{s.clean.length} of {d.need}{s.clean.length ? <small> · {s.clean.slice(-3).map(c => c.company).join(', ')}</small> : null}</td>
        <td>{s.builtIn ? 'Tested' : s.trusted ? <>Trusted {new Date(s.trusted.at).toLocaleDateString()} <button className="text-button" onClick={act(s.site, 'untrust')}>Stop</button></>
          : s.suggest ? 'Ready: yours to decide above' : 'not yet'}</td></tr>)}</tbody></table>}</FoldRow>
  </Section>;
}

// Settings → Auto-apply (UNIVERSAL-APPLYING.md 1.4): employer links saved for a job board's ad that nothing
// proves. A list to look through, with nothing to press: the links stay as history, and no automatic run uses them.
type SavedLink = {jobId: string; company: string; title: string; location: string; link: string; why: string; opened: boolean; status: string; use: {id: string; title: string} | null};
export function SavedLinks() {
  const [links, setLinks] = useState<SavedLink[]>([]);
  useEffect(() => { void call('/employer-links').then(d => setLinks(d.links)).catch(() => {}); }, []);
  if (!links.length) return null;
  const open = links.filter(l => l.status === 'open'), rest = links.filter(l => l.status !== 'open'), n = new Set(open.map(l => l.jobId)).size;
  const table = (rows: SavedLink[]) => <table><thead><tr><th scope="col">Job</th><th scope="col">Saved link</th><th scope="col">Why it isn't used</th></tr></thead>
    <tbody>{rows.map(l => <tr key={`${l.jobId} ${l.link}`}><th scope="row">{l.company} · <a href={`#application/${l.jobId}`}>{l.title}</a>{l.location ? <small> · {l.location}</small> : null}</th>
      <td><a href={l.link} target="_blank" rel="noreferrer">{(() => { try { return new URL(l.link).hostname; } catch { return 'link'; } })()} ↗</a>{l.opened ? null : <small> · no longer opened</small>}</td>
      <td>{l.why}{l.use ? <> Job: <a href={`#application/${l.use.id}`}>{l.use.title}</a></> : null}{l.status === 'open' ? null : <small> · {l.status}</small>}</td></tr>)}</tbody></table>;
  return <FoldRow label="Saved employer links to review" title="Saved employer links to review" say={`${n} open job${n === 1 ? '' : 's'}`}>
    <p className="provenance">Two openings can have the same employer, title and place, so a link found that way doesn't prove which job it is. Auto-apply doesn't use these links. Your own Fill can, unless something conflicts. Nothing here is deleted. Run <code>npm run backup</code> before you change any of these jobs.</p>
    {open.length > 0 && table(open)}
    {rest.length > 0 && <details><summary>{rest.length} applied to or dismissed</summary>{table(rest)}</details>}
  </FoldRow>;
}
