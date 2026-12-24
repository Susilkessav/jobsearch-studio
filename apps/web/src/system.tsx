import {BETA} from './beta.ts';
// Settings → System: how Studio is doing, which model does what, and what it looks for. The first page made only of the
// shared pieces (pieces.tsx, docs/DASHBOARD-CLEANUP.md phase 3).
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {AIModels} from './models.tsx';
import {Columns, Row, Section, SettingRow, SideCard} from './pieces.tsx';

const MODE: Record<string, string> = {off: 'Off', trial: 'Trial', on: 'On'};
const when = (at: number | null) => at ? new Date(at).toLocaleString() : 'no check recorded';

function SystemStatus() {
  const [s, setS] = useState<any>(null), [error, setError] = useState('');
  const load = () => call('/system-status').then(d => { setS(d); setError(''); }).catch(() => setError('System status is unavailable. Restart Studio to load the current backend.'));
  useEffect(() => { void load(); }, []); useLive(load, undefined, 3000);
  const loaded = s?.extension.loaded, lane = s?.background?.lane, queue = s?.background?.queue;
  return <Section title="System status" action={<button className="secondary" onClick={() => void load()}>Refresh system status</button>}>
    {error && <p role="alert">{error}</p>}
    {s && <>
      <SettingRow name="Your data">Stored on this Mac · format {s.migration?.name || 'not recorded'}</SettingRow>
      <SettingRow name="Chrome extension">On disk {s.extension.onDisk || 'unknown'} · {loaded ? `running ${loaded.version}, last heard from ${when(loaded.at)}` : 'not heard from yet'}
        {(!loaded || loaded.version !== s.extension.onDisk || Date.now() - loaded.at > 10 * 60000) && ' · check Chrome and reload the extension'}
        {loaded && !loaded.jobSitePermission && ' · it may open job sites only when you click it (Chrome permission)'}</SettingRow>
      <SettingRow name="Auto-apply">{MODE[s.apply.mode] || s.apply.mode} · {s.apply.pending} sent and waiting for proof · {s.apply.unknown} not known whether sent
        {s.apply.oldestDue && ` · waiting since ${when(s.apply.oldestDue)}`} · <a href="#applications/needs">Open Pipeline</a></SettingRow>
      {!BETA && lane && <SettingRow name="Lane C picks (6 PM list)">Last ran {when(lane.lastSuccess)}{lane.lastFailure && ` · last failure ${when(lane.lastFailure)}`}{lane.error && ` · ${lane.error}`}</SettingRow>}
      {s.background && s.timing && <SettingRow name="Speed">Studio paused for {s.timing.loopP99Ms} ms at worst in 1 of 100 moments · {s.timing.loopMaxMs} ms the longest
        {s.timing.slow.length > 0 && <> · slowest recent: {s.timing.slow.map((x: any) => `${x.url} ${x.ms} ms`).join(', ')}</>}</SettingRow>}
      {queue && <SettingRow name="Auto-apply queue check">{queue.samples ? `took ${queue.lastMs} ms last time · ${queue.maxMs} ms the slowest of ${queue.samples}` : 'not run yet'}</SettingRow>}
      {!BETA && <SettingRow name="Gmail">Reading: {s.gmail.readMode} · sending: {s.gmail.sendMode} · last checked {when(s.gmail.lastScan)}
        {s.gmail.error && ` · ${s.gmail.error}`} · {s.gmail.unknown} email(s) not known whether sent · <a href="#people">Open People</a></SettingRow>}
      <SettingRow name="Sources and imports">{s.sources.total} employer board(s){s.sources.paused ? ` · ${s.sources.paused} paused` : ''} · last successful read {when(s.sources.lastSuccess)} · {s.importsFailed} failed import(s)</SettingRow>
      <SettingRow name="Writing and exports">{s.model.running ? s.model.running.label : 'Model queue idle'} · {s.model.waiting.length} queued · {s.pendingReceiptExports} receipt export(s) pending</SettingRow>
      <SettingRow name="Compiler">{s.missingTools.length ? `Missing ${s.missingTools.join(', ')}. Install Studio again: the line in its README gets them.` : 'Tectonic and Poppler tools found'}</SettingRow>
      <SettingRow name="Last local backup">{s.lastBackup || 'No backup found'} · <code>npm run backup</code></SettingRow>
      <h3>Recent activity</h3>
      {s.recent?.length ? s.recent.map((r: any, i: number) => <Row key={i} title={r.job ? <a href={`#application/${r.jobId}`}>{r.job}</a> : 'A job'} say={r.what}><time>{when(r.at)}</time></Row>) : <p>Nothing yet</p>}
    </>}
  </Section>;
}

// What Studio looks for; set in the code, shown so you know it.
const SCOPE = [['Location', 'United States'], ['Role families', 'Data engineering · Applied AI / ML · Software / backend · Analytics'], ['Work arrangements', 'Remote, hybrid, onsite'],
  ['Sponsorship', 'Prioritized; unstated and conditional evidence stays visible'], ['Entry level', '0–2 required years; 3 years flagged for review'],
  ['Personal eligibility', 'Authorization, graduation, and relocation details remain unknown'], ['Delivery', 'In-app only']];
export function System() {
  return <Columns side={<>
    <SideCard title="Discovery scope">{SCOPE.map(([k, v]) => <SettingRow key={k} name={k}>{v}</SettingRow>)}<p>These are the confirmed defaults for this first release.</p></SideCard>
    <a className="secondary export" href="/api/v1/export">Export jobs and provenance</a></>}>
    <SystemStatus/><AIModels/>
  </Columns>;
}
