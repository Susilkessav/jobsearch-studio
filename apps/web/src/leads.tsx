import {sourceHref} from '../../../packages/contracts/src/studio-links.ts';
// Companies to follow: employers that filed visa applications for entry-level roles like yours, which Studio
// doesn't follow yet (/api/v1/sponsors/leads). You choose: Follow uses a board Studio knows or finds, else asks for a
// link; "Not for me" sets one aside for good.
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {taskHref} from './tasks.tsx';
import {FindBar} from './find.tsx';
import {Row, Section} from './pieces.tsx';

type Lead = {key: string; name: string; fitting: number; filings: number; titles: string[]; states: string[]; medianWage: number | null;
  board: {ats: string; board: string} | null; consulting: boolean; ownSite: boolean};
const ATS: Record<string, string> = {greenhouse: 'Greenhouse', ashby: 'Ashby', lever: 'Lever', workday: 'Workday', workable: 'Workable', recruitee: 'Recruitee', smartrecruiters: 'SmartRecruiters'};

export function SponsorLeads() {
  const [d, setD] = useState<{fiscalYear: number | null; total: number; leads: Lead[]} | null>(null);
  const [q, setQ] = useState(''), [consulting, setConsulting] = useState(false), [msg, setMsg] = useState<Record<string, string>>({}), [link, setLink] = useState<Record<string, string>>({}), [busy, setBusy] = useState('');
  const [opened, setOpened] = useState<{sourceId: string; company: string; state: string; taskId?: string} | null>(null);
  const load = () => call(`/sponsors/leads?q=${encodeURIComponent(q)}${consulting ? '&consulting=1' : ''}`).then(setD).catch(() => {});
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [q, consulting]);
  if (!d) return null;
  const say = (k: string, m: string) => setMsg(x => ({...x, [k]: m}));
  const follow = async (l: Lead) => { setBusy(l.key);
    try { const r = await call(`/sponsors/leads/${encodeURIComponent(l.key)}/follow`, 'POST', {}); say(l.key, `Following their ${ATS[r.ats] || r.ats} board: fitting roles arrive at its first check.`); setOpened({...r, company: l.name}); await load(); }
    catch (e) { say(l.key, (e as Error).message); setLink(x => ({...x, [l.key]: x[l.key] ?? ''})); } finally { setBusy(''); } };
  const find = async (l: Lead) => { setBusy(l.key);
    try { const r = await call('/sources/find', 'POST', {company: l.name, url: link[l.key]}); say(l.key, `Following their ${ATS[r.ats] || r.ats} board.`); setOpened({...r, company: l.name}); await load(); }
    catch (e) { say(l.key, (e as Error).message); } finally { setBusy(''); } };
  const dismiss = async (l: Lead) => { await call(`/sponsors/leads/${encodeURIComponent(l.key)}/dismiss`, 'POST', {}); await load(); };
  return <Section title="Visa sponsors hiring people like you" say={<>Employers whose visa filings{d.fiscalYear ? ` (fiscal ${d.fiscalYear})` : ''} were for entry-level software, data or ML roles, most filings first, that Studio doesn't follow yet: {d.total} in all. Consulting and staffing firms are hidden by name, so a few may slip through.</>}>
    {opened && <p role="status">{opened.company} · {opened.state === 'paused' ? 'Board paused' : 'Following'} · <a href={sourceHref(opened.sourceId)}>Open employer board</a>{opened.taskId && <> · <a href={taskHref(opened.taskId)}>Background work</a></>}</p>}
    <FindBar label="Find an employer" value={q} onChange={setQ} shown={d.leads.length} total={d.total}>
      <label className="check-line"><input type="checkbox" checked={consulting} onChange={e => setConsulting(e.target.checked)}/> Show consulting and staffing firms</label>
    </FindBar>
    {!d.leads.length && <p role="status">{q ? 'No employer matches.' : 'Nothing to suggest.'}</p>}
    <div className="lead-list">{d.leads.map(l => <Row key={l.key} mark={l.name} title={l.name} say={<>
        {l.fitting.toLocaleString()} filings for roles like yours · {l.titles.join(', ')}{l.states.length ? ` · ${l.states.join(', ')}` : ''}{l.medianWage ? ` · median $${Math.round(l.medianWage / 1000)}k` : ''}
        {l.board ? ` · ${ATS[l.board.ats] || l.board.ats} board known` : l.ownSite ? ' · own careers site' : ''}
        {msg[l.key] && <span className="lead-msg" role="status">{msg[l.key]}</span>}
        {link[l.key] !== undefined && <span className="lead-link"><input aria-label={`Careers page or a job link for ${l.name}`} placeholder="Careers page or one of their job links" value={link[l.key]} onChange={e => setLink(x => ({...x, [l.key]: e.target.value}))}/>
          <button className="secondary" disabled={busy === l.key || !/^https?:\/\//.test(link[l.key])} onClick={() => void find(l)}>Find their board</button></span>}</>}>
      {!l.ownSite && <button className="secondary" disabled={busy === l.key} onClick={() => void follow(l)}>{busy === l.key ? 'Looking…' : 'Follow'}</button>}
      <button className="text-button" onClick={() => void dismiss(l)}>Not for me</button></Row>)}</div>
  </Section>;
}
