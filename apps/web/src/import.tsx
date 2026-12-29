import React, {useEffect, useRef, useState} from 'react';
import {BETA} from './beta.ts';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {taskAction, taskHref, taskStatus, type Task} from './tasks.tsx';
import {clock} from './dates.ts';

type ImportedJob = {id: string; title: string; company: string};
const linksIn = (s: string) => [...new Set(s.split(/\s+/).filter(x => /^https?:\/\/\S+\.\S+/.test(x)))];

export function ImportBox({onImported, openJob, close}: {onImported: () => void; openJob: (id: string) => void; close: () => void}) {
  const [links, setLinks] = useState(''), [rows, setRows] = useState<Task[]>([]), [jobs, setJobs] = useState<ImportedJob[]>([]);
  const [paste, setPaste] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [connection, setConnection] = useState(''), [failedLinks, setFailedLinks] = useState<{url: string; error: string}[]>([]);
  const [tsentaStatus, setTsentaStatus] = useState('');
  const [tsentaNextPage, setTsentaNextPage] = useState<number | null>(null);
  const [form, setForm] = useState({url: '', title: '', company: '', location: '', text: ''});
  const requests = useRef(new Map<string, string>()), waiting = useRef(new Set<string>()), solo = useRef('');
  const active = useRef(false), request = useRef(0);

  const load = async () => {
    const version = ++request.current;
    try {
      const d = await call('/tasks?scope=imports') as {tasks: Task[]; jobs: ImportedJob[]};
      if (!active.current || version !== request.current) return;
      setRows(d.tasks); setJobs(d.jobs ?? []); setConnection('');
      const finished = d.tasks.filter(t => t.state === 'succeeded' && waiting.current.delete(t.id));
      if (finished.length) onImported();
      const next = finished.find(t => t.id === solo.current)?.result?.jobIds[0];
      if (next) { solo.current = ''; openJob(next); }
    } catch {
      if (active.current && version === request.current) setConnection('Checking import progress again when Studio reconnects.');
    }
  };
  useEffect(() => {
    active.current = true;
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 5000);
    return () => { active.current = false; clearInterval(timer); };
  }, []);
  useLive(load, undefined, 600, {kinds: ['task', 'api']});

  const enqueue = async (body: object) => {
    const input = JSON.stringify(body), key = requests.current.get(input) || `import-${crypto.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2)}`;
    requests.current.set(input, key);
    const {taskId} = await call('/imports', 'POST', body, key);
    requests.current.delete(input);
    waiting.current.add(taskId);
    return taskId as string;
  };
  const importLinks = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setFailedLinks([]); solo.current = '';
    const urls = linksIn(links);
    if (!urls.length) { setError('Paste at least one job link (https://…).'); return; }
    setBusy(true);
    const failed: {url: string; error: string}[] = [];
    for (const url of urls) {
      try { const id = await enqueue({url}); if (urls.length === 1) solo.current = id; }
      catch (err) { failed.push({url, error: (err as Error).message}); }
    }
    setFailedLinks(failed); setLinks(failed.map(f => f.url).join('\n')); setBusy(false); await load();
  };
  const importText = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      solo.current = await enqueue(Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim())));
      setForm({url: '', title: '', company: '', location: '', text: ''}); setPaste(false); await load();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const retry = async (id: string) => {
    setBusy(true); setError('');
    try { await taskAction(id, 'retry'); waiting.current.add(id); await load(); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const importTsenta = async (page: number) => {
    setBusy(true); setError(''); setTsentaStatus('');
    try {
      const {taskIds, matches, alreadyQueued, nextPage, skipped} = await call('/imports/tsenta', 'POST', {page}) as {skipped?: number;
        taskIds: string[]; matches: number; alreadyQueued: number; nextPage: number | null;
      };
      taskIds.forEach(id => waiting.current.add(id));
      setTsentaNextPage(nextPage);
      setTsentaStatus(matches
        ? `Tsenta page ${page} (last 24 hours) · ${taskIds.length} newly queued · ${skipped ?? 0} not your roles or too senior · ${alreadyQueued} already queued or processed`
        : page === 1 ? 'Tsenta returned no matches from the past 24 hours.' : 'Tsenta returned no matches on this page.');
      await load();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  const pasteFor = (url: string | null) => { setForm(current => ({...current, url: url || ''})); setPaste(true); };
  const field = (k: keyof typeof form, label: string, props: Record<string, unknown> = {}) => <label className="field">{label}<input value={form[k]} onChange={e => setForm({...form, [k]: e.target.value})} {...props}/></label>;

  return <>
    {error && <div role="alert" className="banner error">{error}</div>}
    {!paste ? <form onSubmit={importLinks}>
      <label className="field">Job links <span className="hint-inline">one per line · Greenhouse, Lever, Ashby, Workday, SmartRecruiters, or any careers page</span>
        <textarea rows={4} value={links} onChange={e => setLinks(e.target.value)} placeholder={'https://jobs.lever.co/company/…\nhttps://careers.kula.ai/company/…'} autoFocus/></label>
      <button className="primary submit" disabled={busy}>{busy ? 'Queuing…' : `Import ${linksIn(links).length > 1 ? `${linksIn(links).length} jobs` : 'job'}`}</button>
      <button type="button" className="text-button" onClick={() => setPaste(true)}>Or paste a description instead</button>
    </form> : <form onSubmit={importText}>
      {field('url', 'Job link (kept with the job)', {type: 'url', placeholder: 'https://…'})}
      <div className="form-row">{field('title', 'Job title', {required: true})}{field('company', 'Company', {required: true})}</div>
      {field('location', 'Hiring location')}
      <label className="field">Original job description<textarea rows={7} required value={form.text} onChange={e => setForm({...form, text: e.target.value})} placeholder="Paste the posting as written, including requirements and sponsorship wording."/></label>
      <button className="primary submit" disabled={busy}>{busy ? 'Queuing…' : 'Import job'}</button>
      <button type="button" className="text-button" onClick={() => setPaste(false)}>Back to links</button>
    </form>}
    {!BETA && <><button type="button" className="text-button" disabled={busy} onClick={() => void importTsenta(1)}>
      Import recent Tsenta matches
    </button>
    {tsentaNextPage !== null && <button type="button" className="text-button" disabled={busy}
      onClick={() => void importTsenta(tsentaNextPage)}>Import next Tsenta page</button>}
    <details>
      <summary>Tsenta setup guide</summary>
      <p>Use your existing account to get a client ID and refresh token through
        the <a href="https://tsenta.com/agents#by-hand" target="_blank" rel="noreferrer">two Tsenta verification requests</a>.
        In macOS Keychain Access, create a password item named <code>jobsearch-studio-app.tsenta</code>.
        Use the client ID as the account name and the refresh token as the password.</p>
    </details></>}
    {tsentaStatus && <p role="status">{tsentaStatus}</p>}
    {connection && <p role="status">{connection}</p>}
    {failedLinks.length > 0 && <ul>{failedLinks.map(f => <li key={f.url}>{f.url} · {f.error}</li>)}</ul>}
    {rows.length > 0 && <ul className="import-results" aria-label="Import results">{rows.map(t => {
      const id = t.result?.jobIds[0], job = jobs.find(j => j.id === id);
      const restored = id && t.result?.restored?.includes(id), existing = id && t.result?.existing?.includes(id);
      const pending = t.state === 'queued' || t.state === 'running';
      return <li key={t.id} className={t.state}>
        <span className="import-url">{t.posting?.title || t.posting?.url || (job && `${job.company} · ${job.title}`) || 'Job posting'}</span>
        {id ? <span>{restored ? 'Restored to Saved' : existing ? 'Already in Studio' : 'Imported'}{' · '}
          <a href={`#application/${encodeURIComponent(id)}`} onClick={e => { e.preventDefault(); openJob(id); }}>{job ? `${job.company} — ${job.title}` : 'Open job'}</a>
          {t.result?.fromText?.includes(id) && <small>Read from the page text. Check the title and company.</small>}</span>
          : <span role={pending ? 'status' : undefined}>{t.state === 'running' ? 'Running · reading the page…' : taskStatus(t)}
            {t.state === 'queued' && t.error && ` · next check ${clock(t.due_at)}`}
            {pending && t.id === solo.current && <small>The job opens when it is in.</small>}</span>}
        {t.error && <small>{t.error}</small>}
        {['failed', 'cancelled'].includes(t.state) && <>
          <button className="text-button" disabled={busy} onClick={() => void retry(t.id)}>Retry import</button>
          {t.state === 'failed' && <button className="text-button" onClick={() => pasteFor(t.posting?.url ?? null)}>Paste the description</button>}
        </>}
        <a href={taskHref(t.id)} onClick={close}>Background work</a>
      </li>;
    })}</ul>}
  </>;
}
