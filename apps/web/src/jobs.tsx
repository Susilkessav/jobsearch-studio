// Jobs → To decide and All jobs (phase 4, docs/DASHBOARD-CLEANUP.md): one row of controls, one short row per job,
// and the facts of the job you are on at the side. main.tsx loads the list and keeps the filters, so they are still set
// when you come back from another page.
import {companyTone} from './tones.ts';
import React from 'react';
import type {Job} from '../../../packages/contracts/src/index.ts';
import {label, originLabel, ORIGINS, sponsorshipLabel} from './labels.ts';
import {Columns, Row, SettingRow, SideCard, useWide} from './pieces.tsx';
import {PrepareBar} from './prepare.tsx';

export type Way = 'list' | 'deck' | 'one';
// How to decide: the first control on every form of To decide, the Deck included. All jobs has no Deck.
export function DecideWay({way, set, deck}: {way: Way; set: (w: Way) => void; deck: boolean}) {
  return <div className="segmented" role="group" aria-label="How to decide">{([['list', 'List', ''], ['deck', 'Deck', 'Five at a time'], ['one', 'One at a time', '']] as const).filter(([w]) => deck || w !== 'deck').map(([w, name, title]) =>
    <button key={w} type="button" title={title || undefined} aria-pressed={way === w} onClick={() => set(w)}>{name}</button>)}</div>;
}

export type Filters = {tab: string; role: string; arrangement: string; where: string; posted: string; origin: string; sort: string; dense: boolean};
export type SetFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => void;
const KINDS: [string, string][] = [['confirmed', 'Sponsorship offered'], ['saved', 'Saved'], ['stretch', 'Stretch']];
const ORDER: Record<string, string> = {recommended: 'Best fit, sponsorship and newest first', recent: 'Newest employer posting first', found: 'Recently found first', company: 'Company A–Z'};

export function JobControls({inbox, f, set, search, setSearch, way}: {inbox: boolean; f: Filters; set: SetFilter; search: string; setSearch: (v: string) => void; way: React.ReactNode}) {
  // What narrows the list while the filters are folded is counted on the button, so a short list is never a mystery.
  const on = [f.tab !== 'all', f.role, f.arrangement, f.posted, f.origin].filter(Boolean).length;
  const chip = (key: 'tab' | 'role' | 'arrangement', value: string, name: string, off = '') => <button type="button" key={value} className="chip" aria-pressed={f[key] === value} onClick={() => set(key, f[key] === value ? off : value)}>{name}</button>;
  return <div className="inbox-controls"><div className="toolbar">
    {way}
    <label className="search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input aria-label="Search jobs" placeholder="Filter this list" value={search} onChange={e => setSearch(e.target.value)}/></label>
    {/* Closes when you go elsewhere on the page, or with Escape. */}
    <details className="filters" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
      onKeyDown={e => { if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary')!.focus(); } }}>
      <summary className={on ? 'on' : undefined}>Filters{on ? ` · ${on} on` : ''}</summary>
      <div className="filters-panel" role="group" aria-label="Filters" tabIndex={-1}>
        <div className="chips">{(inbox ? [...KINDS, ['skips', 'Fit-check skips'] as [string, string]] : KINDS).map(([k, name]) => chip('tab', k, name, 'all'))}</div>
        <div className="chips">{['data', 'ai', 'backend', 'analytics'].map(r => chip('role', r, label(r)))}</div>
        <div className="chips">{['remote', 'hybrid', 'onsite'].map(a => chip('arrangement', a, a[0].toUpperCase() + a.slice(1)))}</div>
        {/* Where the job is: the US, or every country you look in, remembered in this browser. */}
        <div className="segmented where-switch" role="group" aria-label="Where the job is">{([['us', 'US'], ['us_india', 'All my countries']] as const).map(([v, l]) =>
          <button key={v} type="button" aria-pressed={f.where === v || (v === 'us_india' && f.where === 'any')} onClick={() => set('where', v)}>{l}</button>)}</div>
        <select aria-label="Filter by posting date" title="When the employer posted it, or when Studio found it if the posting has no date" value={f.posted} onChange={e => set('posted', e.target.value)}>
          <option value="">Posted any time</option><option value="1d">Last 24 hours</option><option value="3d">Last 3 days</option><option value="7d">Last week</option><option value="30d">Last month</option></select>
        <select aria-label="Filter by source" title="Where Studio found the job" value={f.origin} onChange={e => set('origin', e.target.value)}>
          <option value="">Every source</option>{Object.entries(ORIGINS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <button type="button" className="secondary density" aria-pressed={f.dense} title="One line per job" onClick={() => set('dense', !f.dense)}>{f.dense ? 'Comfortable rows' : 'Compact rows'}</button>
      </div></details>
    <select aria-label="Sort jobs" title={ORDER[f.sort || (inbox ? 'recommended' : 'found')]} value={f.sort} onChange={e => set('sort', e.target.value)}>
      <option value="">{inbox ? 'Most recommended' : 'Recently found'}</option>{!inbox && <option value="recommended">Most recommended</option>}
      <option value="recent">Newest posted</option>{inbox && <option value="found">Recently found</option>}<option value="company">Company A–Z</option></select>
  </div></div>;
}

const ago = (time: number | null) => { if (!time) return 'not yet checked'; const m = Math.max(0, Math.floor((Date.now() - time) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`; };
const verdict = (j: Job) => j.workflow?.label || j.stage || (j.fitVerdict === 'SKIP' ? 'Fit check: skip' : j.fitVerdict === 'APPLY' ? 'Fit check: apply' : j.fitVerdict ? 'Fit check: apply with referral' : 'Not checked yet');
const jobHref = (id: string) => `#application/${encodeURIComponent(id)}`;

// "Sponsorship unstated" beside the name Sponsorship reads twice: only "Unstated".
const alone = (s: string) => { const t = s.replace(/^Sponsorship /, ''); return t.charAt(0).toUpperCase() + t.slice(1); };

// Everything the row leaves out, for the job you are on.
function JobFacts({job, inbox, open, apply, skip}: {job: Job; inbox: boolean; open: () => void; apply: () => void; skip: () => void}) {
  return <SideCard title={job.title}>
    <p>{job.company}{job.authenticity === 'employer_verified' ? ' · employer verified' : ''}</p>
    <div className="facts-actions">{inbox && <><button data-do="go" onClick={apply}>Apply</button><button data-do="skip" onClick={skip}>Skip</button></>}
      <button data-do="see" onClick={open}>See details</button></div>
    {job.appliedTwin && <SettingRow name="Already applied to this role"><a href={jobHref(job.appliedTwin.id)}>{job.appliedTwin.title}{job.appliedTwin.location ? ` (${job.appliedTwin.location})` : ''}</a>: {job.appliedTwin.label}</SettingRow>}
    <SettingRow name={job.workflow || job.stage ? 'Stage' : 'Fit'}>{verdict(job)}{job.workflow && <p><a href={`${jobHref(job.id)}/${job.workflow.next.section}`}>{job.workflow.next.say}</a></p>}
      {job.earlyCareer?.status === 'stretch' && <p>Stretch · {job.earlyCareer.evidence}</p>}</SettingRow>
    <SettingRow name="Sponsorship">{alone(sponsorshipLabel(job.sponsorship))}</SettingRow>
    <SettingRow name="Role">{label(job.family)} · {label(job.seniority)}</SettingRow>
    <SettingRow name="Where">{job.location || 'Location unstated'}{job.arrangement !== 'unknown' ? ` · ${label(job.arrangement)}` : ''}</SettingRow>
    <SettingRow name="Posting">{job.publishedAt ? `Published ${ago(job.publishedAt)}` : `Found ${ago(job.firstSeenAt)}`} · {job.availability === 'open' ? `open, checked ${ago(job.verifiedAt)}` : job.availability === 'unknown' ? 'not checked if it is still open' : label(job.availability)}{job.stale && <> <span className="pill amber">May be out of date</span></>}</SettingRow>
    <SettingRow name="Found by">{originLabel(job.origin)} · {job.sourceCount} source{job.sourceCount === 1 ? '' : 's'}</SettingRow>
  </SideCard>;
}

export function JobRows({jobs, inbox, dense, on, pick, picked, setPicked, open, save, apply, skip}: {jobs: Job[]; inbox: boolean; dense: boolean; on: string | null; pick: (id: string) => void;
  picked: string[]; setPicked: React.Dispatch<React.SetStateAction<string[]>>; open: (j: Job) => void; save: (j: Job) => void; apply: (j: Job) => void; skip: (j: Job) => void}) {
  const wide = useWide(), current = jobs.find(j => j.id === on);
  const facts = (j: Job) => <JobFacts key={j.id} job={j} inbox={inbox} open={() => open(j)} apply={() => apply(j)} skip={() => skip(j)}/>;
  // Until you pick one, the first job's facts show at the side; it isn't picked, so A and S do nothing yet.
  return <Columns side={wide && jobs.length ? facts(current || jobs[0]) : undefined}><div><PrepareBar picked={picked} clear={() => setPicked([])} restore={setPicked}/>
    <div className={`job-list${dense ? ' dense' : ''}`}>{jobs.map(j => <React.Fragment key={j.id}>
      <Row mark={j.company} tone={companyTone(j.company)} jobId={j.id} current={j.id === on} pick={() => pick(j.id)} title={<button className="job-title" onClick={() => open(j)}>{j.title}</button>}
        say={<>{j.company} · {j.location || 'Location unstated'} · {j.appliedTwin ? <b>Already applied to this role</b> : <span className={j.fitVerdict === 'SKIP' ? undefined : 'good'}>{verdict(j)}</span>}
          {j.sponsorship === 'explicit_yes' && ' · sponsorship offered'} · {j.publishedAt ? `posted ${ago(j.publishedAt)}` : `found ${ago(j.firstSeenAt)}`}</>}>
        <label className="pick" title="Pick to prepare with others"><input type="checkbox" aria-label={`Pick ${j.title} to prepare`} checked={picked.includes(j.id)}
          onChange={e => setPicked(p => e.target.checked ? [...p, j.id] : p.filter(x => x !== j.id))}/> Prepare</label>
        <button className={`save-button ${j.userState === 'saved' ? 'is-saved' : ''}`} aria-label={`${j.userState === 'saved' ? 'Unsave' : 'Save'} ${j.title}`} onClick={() => save(j)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="M6 4h12v16l-6-4-6 4z"/></svg></button>
      </Row>
      {!wide && j.id === on && facts(j)}</React.Fragment>)}</div></div></Columns>;
}
