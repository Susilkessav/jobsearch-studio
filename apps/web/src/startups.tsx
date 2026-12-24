import {Outbox} from './email-schedule.tsx';
// Startups (docs/STARTUPS.md): the day's startups, each with its playbook as links to where the work is done
// (the job's Apply, the person's drafts), where every startup you've touched stands, and the ranked pool.
// #startups/<key> opens one lead's research and people (Targets, the full record).
import React, {useEffect, useRef, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FirstFew} from './find.tsx';
import {Columns, FoldRow, Row, SettingRow, useWide} from './pieces.tsx';
import {Targets, useAction} from './outreach.tsx';
import {personHref} from '../../../packages/contracts/src/studio-links.ts';
import {label} from './labels.ts';
import {StartupFacts, nextAction, nextStep} from './startup-card.tsx';
import {ApproveQueue, MIN, laterToday, queueItems} from './approve-queue.tsx';

const SKIP: [string, string][] = [['not_fit', 'Not a fit for me'], ['not_startup', 'Not a startup'], ['no_us_role', 'No US role'], ['not_hiring', 'Not hiring'], ['know_them', 'I already know them'], ['other', 'Another reason']];
// Stage words and the colour they take: amber needs you, blue is waiting on them, brand is good news.
const STAGE: Record<string, [string, string]> = {pool: ['In the pool', 'neutral'], today: ['On today\'s list', 'amber'], touched: ['Started: a step left', 'amber'],
  waiting: ['Waiting for a reply', 'blue'], replied: ['They replied', 'green'], interviewing: ['Interviewing', 'green'], closed: ['Closed', 'neutral']};
const TABS = [['today', "Today"], ['moving', 'In motion'], ['pool', 'Pool'], ['all', 'All leads']] as const;
// What each tab is for, said under the tabs ("hard to understand the purpose, how to achieve a task").
const TAB_SAY: Record<string, string> = {
  today: "Today's startups, follow-ups first. Each one's button is the next step.",
  moving: 'Startups you applied to or wrote to, newest first. Studio watches for replies and tells you when a follow-up is due.',
  pool: 'Startups waiting to be picked, best fit first. Studio picks from the top each morning; add one yourself if you like it.',
  all: 'Every saved company, for research: its signal, brief, notes and people. Add a company you found here.'};
const date = (t: number | null | undefined) => t ? new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'}) : '—';
const record = (key: string) => `#startups/${encodeURIComponent(key)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What the playbook's step asks of you, as a button: the job to apply to, the draft Studio wrote, the person to write
// to, their LinkedIn, or finding someone. Never a send: each button opens the place where you decide.
function stepAction(r: any, s: any): {label: string; href: string; external?: boolean; hint?: string} | null {
  if (s.key === 'apply') return {label: s.done ? 'Open the application' : 'Open the job and apply', href: s.href};
  if (s.key === 'idea') return {label: 'Find an idea in their product', href: record(r.key)};
  const p = r.person;
  if (!p) return {label: 'Find a person to write to', href: record(r.key), hint: 'Their site, the hiring post, or add someone you know.'};
  if (s.done) return {label: `Open the conversation with ${p.name}`, href: personHref(p.id)};
  if (r.prep?.draft) return {label: `Review the draft to ${p.name}`, href: personHref(p.id, r.prep.draft), hint: 'Studio wrote it from their own words and your facts. Nothing is sent until you approve it.'};
  if (p.email) return {label: `Write to ${p.name}`, href: personHref(p.id), hint: 'Draft an email in People, then approve it to send.'};
  if (p.profileUrl) return {label: `Open ${p.name}'s LinkedIn`, href: p.profileUrl, external: true, hint: 'Press ✦ Studio draft on their profile; you press Send.'};
  return {label: `Open ${p.name}`, href: personHref(p.id)};
}

function SkipMenu({r, run, busy}: {r: any; run: (reason: string) => void; busy: boolean}) {
  // Closes on Escape or a click outside, like a menu.
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => { const close = (e: Event) => { const el = ref.current; if (el?.open && (e instanceof KeyboardEvent ? e.key === 'Escape' : !el.contains(e.target as Node))) el.open = false; };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); }; }, []);
  return <details className="su-skip" ref={ref}><summary className="secondary" aria-label={`Skip ${r.company}`}>Skip…</summary>
    <div className="su-skip-menu" role="group" aria-label={`Why skip ${r.company}`}><p>Why skip {r.company}? The next startup takes its place.</p>
      {SKIP.map(([v, l]) => <button key={v} type="button" className="secondary" disabled={busy} onClick={() => run(v)}>{l}</button>)}</div></details>;
}

function MailReadiness() {
  const [[mail,rule,bank,hunter],set] = useState<any[]>([]);
  useEffect(() => {
    const refresh = () => void Promise.all(['/sending','/send-rule','/startups/resume-bank','/startups/hunter-auto']
      .map(path => call(path).catch(()=>null))).then(set);
    refresh();
    window.addEventListener('focus',refresh);
    return () => window.removeEventListener('focus',refresh);
  },[]);
  const intents = rule && Object.keys(rule.kinds || {}).filter(k=>rule.intents?.[k]?.version===rule.version).map(k=>k.replaceAll('_',' '));
  return <nav className="mail-ready" aria-label="Email readiness">
    <a href="#outreach/gmail">Gmail Send · {mail ? mail.connected ? mail.cap===0 ? 'cap 0' : mail.mode : 'connect' : 'check'}</a>
    <a href="#outreach/rule">Send by rule · {rule?.paused ? 'paused' : rule?.mode || 'check'} {rule && (intents.join(', ') || '· no approved templates')}</a>
    <a href="#outreach/bank">Resumes · {bank?.families && bank?.choices && bank?.bank ? bank.families.filter((f:string)=>bank.choices.some((c:any)=>c.sha===bank.bank[f])).length+'/'+bank.families.length : 'check'}</a>
    <a href="#outreach/hunter" title="Remaining monthly Studio lookup budget">Hunter · {hunter ? hunter.connected ? Math.max(0,hunter.perMonth-hunter.used)+' left' : 'connect' : 'check'}</a>
  </nav>;
}

export function Startups({focus}: {focus?: string}) {
  const [d, setD] = useState<any>(null), [tab, setTab] = useState<string>('today'), [on, setOn] = useState<string | null>(null), wide = useWide();
  const [error,setError] = useState('');
  const load = async () => {
    try {
      const next = await call('/startups');
      if (!Array.isArray(next?.today) || !Array.isArray(next?.followups)) throw new Error('Incomplete startup list.');
      setD(next);
      setError('');
    } catch (e) { setError((e as Error).message); }
  };
  const warning = error && <div role="alert" className="banner error">
    Could not refresh startups. {error} <button className="secondary" onClick={load}>Retry</button>
  </div>;
  const {busy, msg, act} = useAction(load);
  // The guided queue opens when you ask (Start working) or from the 8 AM notification, not over the page by itself.
  const [paused,setPaused] = useState(focus !== 'approve'), [target,setTarget] = useState<{key:string}>();
  useEffect(() => { if (focus==='approve') { setPaused(false); setTab('today'); } },[focus]);
  const queue = focus === 'approve';
  useEffect(() => { if (!focus || queue) void load(); }, [focus]);
  useLive(focus && !queue ? async () => {} : load, undefined, 5000);
  // #startups/approve opens the Approve queue (the 8 AM notification's target); any other key, that startup's record.
  if (focus === 'outbox') return <><p className="list-say"><a href="#startups">← Back to Startups</a></p><Outbox/><GoingOut/></>;
  if (focus === 'yc-roles') return <>
    <p className="list-say"><a href="#startups">← Back to Startups</a></p>
    <Targets ycRoles/>
  </>;
  if (focus && focus !== 'approve') return <><p className="list-say"><a href="#startups">← Back to today's startups</a></p><Targets focus={focus}/></>;
  if (!d && error) return warning;
  if (!d) return <div className="empty"><span className="spinner"/>Loading startups…</div>;
  const items = queueItems(d).filter(x => !laterToday().includes(x.id)), waiting = items.length, minutes = items.reduce((n, x) => n + MIN[x.kind], 0);
  const skip = (r: any) => (reason: string) => void act('skip' + r.key, () => call(`/startups/${encodeURIComponent(r.key)}/skip`, 'POST', {reason}), () => `${r.company} skipped. The next startup took its place.`)();
  const undoSkip = (r: any) => act('undo' + r.key, () => call('/targets', 'PUT', {company: r.company, status: 'researching'}), () => `${r.company} is back on today's list.`);
  const pick = (r: any) => act('pick' + r.key, () => call(`/startups/${encodeURIComponent(r.key)}/pick`, 'POST', {}), () => `${r.company} added to today's list.`);
  const open = d.today.filter((r: any) => r.stage === 'today'), handled = d.today.filter((r: any) => r.stage !== 'today');
  const list = [...new Map<string,any>([...d.followups,...open].map(r=>[r.key,r])).values()];
  const working = tab === 'today' && !paused && waiting > 0;
  const review = (r: any) => { setTarget({key: r.key}); setPaused(false); requestAnimationFrame(() => document.querySelector<HTMLElement>('.aq')?.focus()); };
  const shown: any[] = working || tab === 'all' ? [] : tab === 'today' ? list : tab === 'moving' ? d.inMotion : d.pool;
  // The startup you are on: its people, who else to write to, and its research, at the side or under its row.
  const current = shown.find(r => r.key === on) || (wide ? shown[0] : undefined);
  const facts = (r: any) => <StartupFacts key={r.key} r={r} act={act} busy={!!busy} skipMenu={tab !== 'moving' && <SkipMenu r={r} run={skip(r)} busy={!!busy}/>}/>;
  const row = (r: any, say: React.ReactNode, action: React.ReactNode, tag?: React.ReactNode) => <React.Fragment key={r.key}>
    <Row mark={r.company} current={r.key === current?.key} pick={() => setOn(r.key)} title={<><a href={record(r.key)}>{r.company}</a>{tag && <> {tag}</>}</>} say={say}>
      {action}{!wide && <button type="button" className="text-button">More: people, research</button>}</Row>
    {!wide && r.key === current?.key && facts(r)}</React.Fragment>;
  const today = (r: any) => row(r, <><b>{nextStep(r)}</b>{!/^Apply to/.test(nextStep(r)) && ` · ${r.signal?.text?.slice(0, 100) || r.source}`}</>, nextAction(r, () => review(r), () => setOn(r.key)));
  const moving = (r: any) => { const next = r.nextDue ? `${r.nextDue.label}, due ${date(r.nextDue.at)}` : r.stage === 'touched' ? r.steps.find((s: any) => s.required && !s.done)?.label : r.stage === 'waiting' ? 'Nothing to do until they answer' : r.stage === 'replied' ? 'Answer them' : r.stage === 'interviewing' ? 'Prepare for the interview' : '';
    const [word, tone] = STAGE[r.stage];
    const a = r.stage === 'replied' || r.nextDue ? (r.person ? {label: r.stage === 'replied' ? `Reply to ${r.person.name}` : `Follow up with ${r.person.name}`, href: personHref(r.person.id)} : null)
      : r.stage === 'touched' ? stepAction(r, r.steps.find((s: any) => s.required && !s.done)) : null;
    return row(r, <>Last touch {date(r.lastTouch)}{next ? ` · ${next}` : ''}</>, a && <a className="row-go" href={a.href} {...((a as any).external ? {target: '_blank', rel: 'noreferrer'} : {})}>{a.label}</a>, <span className={`pill ${tone}`}>{word}</span>); };
  const pool = (r: any) => row(r, <>{r.source} · fit {r.score} · {r.reasons.slice(0, 3).join(' · ') || 'No signal yet'}</>, <button type="button" className="secondary" disabled={!!busy} onClick={pick(r)}>Add to today</button>);
  const rows = (each: (r: any) => React.ReactNode) => <div className="job-list"><FirstFew key={tab} cap={25} rows={shown.map(each)}/></div>;

  return <section className="startups">
    {warning}
    {d.problems?.length > 0 && <p role="alert" className="banner error">Fewer new startups are coming in: {d.problems.map((x: any) => `${x.source}: ${x.why}`).join(' · ')}. <a href="#sources">Settings → Sources</a></p>}
    <RuleNotice/>
    {!working && <section className="start-card" aria-label="Today's startups at a glance">
      <div><h2>{d.done} of {d.perDay} startups worked today</h2>
        <p>{plural(open.length, 'startup')} to do · {plural(d.followups.length, 'follow-up')} due · {d.inMotion.length} in motion · {d.streak}-day streak{d.week && <> · this week {d.week.reached} of {d.week.goal} reached{d.week.friday ? `, ${plural(d.week.replies, 'reply', 'replies')}, ${plural(d.week.applied, 'application')}. Good week's work.` : ''}</>}</p></div>
      {waiting > 0 && <button className="primary" onClick={() => { setPaused(false); setTab('today'); }}>Start working · {plural(waiting, 'step')} · about {minutes} min</button>}
      <p className="start-state">{waiting > 0 ? 'One step at a time, follow-ups and replies first. Nothing is sent until you approve it.' : 'Nothing waits on you right now.'}</p>
    </section>}
    {msg && <p role="status" className="banner notice">{msg}</p>}
    <TuneUp/>
    <div className="tabs" role="tablist" aria-label="Startups">{TABS.map(([key, name]) => <button role="tab" key={key} aria-selected={tab === key} className={tab === key ? 'selected' : ''} onClick={() => { setTab(key); setOn(null); }}>
      {name}{key !== 'all' && <span className="su-count">{key === 'today' ? list.length : key === 'moving' ? d.inMotion.length : d.poolCount}</span>}</button>)}</div>
    {!working && <p className="list-say">{TAB_SAY[tab]}</p>}

    <Columns side={wide && current ? facts(current) : undefined}>
      {working && <ApproveQueue d={d} reload={load} target={target}
        close={() => { setPaused(true); setTarget(undefined); if(queue) location.hash='#startups'; }}/>}
      {tab === 'today' && !working && <section aria-label="Today's startups">
        {d.returned?.length > 0 && <p className="list-say">Back in the pool this morning, not worked in 3 days: {d.returned.map((r: any, i: number) => <React.Fragment key={r.key}>{i ? ', ' : ''}<a href={record(r.key)}>{r.company}</a></React.Fragment>)}. Add one back from the Pool tab.</p>}
        {rows(today)}
        {handled.length > 0 && <FoldRow label="Done today" title={`Done today · ${handled.length}`} say={`${handled.filter((r: any) => r.stage !== 'closed').length} worked, ${handled.filter((r: any) => r.stage === 'closed').length} skipped. Worked ones wait in In motion for a reply.`}>
          {handled.map((r: any) => <Row key={r.key} title={<a href={record(r.key)}>{r.company}</a>} say={r.stage === 'closed' ? `Skipped · ${r.closedReason}` : STAGE[r.stage][0]}>
            {r.stage === 'closed' && <button type="button" className="text-button" disabled={!!busy} onClick={undoSkip(r)}>Undo skip</button>}</Row>)}</FoldRow>}
      </section>}
      {tab === 'moving' && <section aria-label="In motion">{d.inMotion.length === 0 ? <p className="empty">No startup in motion yet: work one on today's list.</p> : rows(moving)}</section>}
      {tab === 'pool' && <section aria-label="Pool">
        <p className="list-say">The best {d.pool.length} of {d.poolCount}. Only companies with a sign they're a startup (YC, HN, a launch, a raise, their own words) are here.</p>
        {rows(pool)}
        {d.setAside.length > 0 && <FoldRow label="Set aside" title={`Set aside · ${plural(d.setAside.length, 'lead')}`} say="Not startups, or no sign of being one.">
          {d.setAside.slice(0, 200).map((r: any) => <Row key={r.key} title={<a href={record(r.key)}>{r.company}</a>} say={r.why}>
            <button type="button" className="text-button" disabled={!!busy} onClick={pick(r)}>Add to today anyway</button></Row>)}</FoldRow>}
      </section>}
      {tab === 'all' && <Targets/>}
      <div>
        <FoldRow label="What Startups is for" title="How this works" say="Get a reply from someone at a startup: apply, write to someone there, follow up.">
          <p>Small companies often hire through people before job boards. Each morning Studio picks {d.perDay} startups for you and prepares them: a short brief, someone to write to and a draft. For each startup:</p>
          <ol className="su-steps">
            <li><b>Apply</b> when it has a role that fits you.</li>
            <li><b>Write to one person</b>, a founder or engineer. Email: Studio drafts it and you approve it. LinkedIn: you send the note yourself, then press <em>I sent it</em>.</li>
            <li><b>Follow up</b> when Studio says so (day 5 and day 12). It stops when they reply.</li>
          </ol>
          <p>A startup counts as worked once you've applied (when there's a role) and written to one person, or they replied. Skipping one brings the next. The list turns over at 6 AM.</p>
        </FoldRow>
        <FoldRow label="More" title="More: YC roles, email outbox, email setup and daily settings">
          <div className="detail-actions">
            <a className="secondary" href="#startups/yc-roles">Browse open YC roles</a>
            <a className="secondary" href="#startups/outbox">Emails waiting to send (Outbox)</a>
            <a className="secondary" href="#posts/x">X hiring posts</a>
          </div>
          <p>Email setup (each opens its setting):</p>
          <MailReadiness/>
          <div className="detail-actions">
            <label className="su-perday">Startups a day <select value={d.perDay} disabled={!!busy}
              onChange={e => void act('perday', () => call('/startups/settings', 'PUT', {perDay: Number(e.target.value)}), x => `${x.perDay} startups a day from now on.`)()}>
              {Array.from({length: 13}, (_, i) => i + 3).map(n => <option key={n} value={n}>{n}</option>)}</select></label>
            <button type="button" className="secondary" disabled={!!busy} title="Briefs, people on their sites and drafts for tomorrow's startups, behind your own model work. Nothing is sent."
              onClick={act('prep', () => call('/startups/prepare', 'POST', {}), () => 'Preparing tomorrow\'s startups: briefs, people and drafts arrive over the next minutes. Nothing is sent.')}>Prepare tomorrow's list now</button>
          </div>
        </FoldRow>
      </div>
    </Columns>
  </section>;
}

// The resume bank (Settings → Outreach): one approved resume per role family, attached to an email about a startup
// that posted no role. Choosing one is approving it for that use.
export function ResumeBank({linked}: {linked?: boolean}) {
  const [d, setD] = useState<any>(null);
  const load = async () => setD(await call('/startups/resume-bank'));
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  return <FoldRow label="Resume bank for startups" title="Resume bank for startups" linked={linked} say={`${d.families.filter((f: string) => d.bank[f]).length} of ${d.families.length} role families have a resume`}>
    <p className="provenance">An email to a startup with no posted role attaches the resume you choose for its role family (from its hiring signal; software when it names none). With none chosen, the email goes without one.</p>
    {msg && <p role="status">{msg}</p>}
    {d.families.map((f: string) => <SettingRow key={f} name={label(f)}>
      <select aria-label={`Resume bank: ${label(f)}`} value={d.bank[f] || ''} disabled={!!busy}
        onChange={e => void act('bank' + f, () => call('/startups/resume-bank', 'PUT', {family: f, sha: e.target.value || null}), () => e.target.value ? `${label(f)}: resume chosen.` : `${label(f)}: none.`)()}>
        <option value="">None</option>
        {d.choices.filter((c: any) => c.family === f || c.sha === d.bank[f]).map((c: any) => <option key={c.sha} value={c.sha}>{c.title} · {c.company}</option>)}
        {d.choices.some((c: any) => c.family !== f) && <optgroup label="Other families">{d.choices.filter((c: any) => c.family !== f && c.sha !== d.bank[f]).map((c: any) => <option key={c.sha} value={c.sha}>{c.title} · {c.company}</option>)}</optgroup>}
      </select></SettingRow>)}
  </FoldRow>;
}

export function StartupPortfolioSources() {
  const [company, setCompany] = useState(''), [url, setUrl] = useState('');
  const {busy, msg, act} = useAction(async () => {});
  return <FoldRow label="Startup portfolio directories" title="Startup portfolio directories" say="a16z Speedrun, Eclipse and Lux Capital: browse them and save a company">
    <p>Browse these portfolios and save a company to Startups.</p>
    <ul>
      <li><a href="https://speedrun-talent-network.com/collections/speedrun-companies" target="_blank" rel="noreferrer">a16z Speedrun</a></li>
      <li><a href="https://jobs.eclipse.capital/companies" target="_blank" rel="noreferrer">Eclipse portfolio companies</a></li>
      <li><a href="https://jobs.luxcapital.com/companies" target="_blank" rel="noreferrer">Lux Capital portfolio companies</a></li>
    </ul>
    <form onSubmit={e => {
      e.preventDefault();
      void act('capture-portfolio', () => call('/startups/capture', 'POST', {company: company.trim(), url: url.trim()}),
        result => { setCompany(''); setUrl(''); return result.added ? 'Company added to Startups.' : 'Company already in Startups.'; })();
    }}>
      <label className="field">Company name<input required maxLength={120} value={company} onChange={e => setCompany(e.target.value)}/></label>
      <label className="field">Company page URL<input required type="url" maxLength={2000} value={url} onChange={e => setUrl(e.target.value)}/></label>
      <button className="secondary" type="submit" disabled={!!busy || !company.trim()}>Save to Startups</button>
    </form>
    {msg && <p role="status">{msg}</p>}
  </FoldRow>;
}

// SEC Form D (Settings → Sources): recently raised US tech startups, read once a day from EDGAR. SEC asks every
// automated client for a contact address in its requests; the one you enter is sent to sec.gov and nowhere else.
export function FormdPanel() {
  const [d, setD] = useState<any>(null), [email, setEmail] = useState('');
  const load = async () => { const x = await call('/startups/formd'); setD(x); setEmail(x.email || ''); };
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  const last = d.last;
  return <FoldRow label="Recently raised startups (SEC Form D)" title="Recently raised startups (SEC Form D)" say={!d.email ? 'Off until you enter a contact address' : d.pausedUntil > Date.now() ? 'Paused: SEC refused a request' : `On${last ? ` · last read ${new Date(last.at).toLocaleDateString()}, ${last.added} new` : ''}`}>
    <p className="provenance">Young US technology companies that reported at least $500k offered or sold become startup leads, with their executive officers named. Off until you enter a contact address: SEC asks automated readers to give one, and it is sent only to sec.gov. A separate address is fine.</p>
    <div className="form-grid"><input aria-label="Contact address for SEC" type="email" placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)}/>
      <button className="primary" disabled={!!busy || email.trim() === (d.email || '')} onClick={act('formd', () => call('/startups/formd', 'PUT', {email: email.trim() || null}), x => x.email ? 'On: the first read starts now.' : 'Off.')}>{email.trim() ? 'Save' : 'Turn off'}</button></div>
    {msg && <p role="status">{msg}</p>}
    {d.pausedUntil && d.pausedUntil > Date.now() && <p className="banner error">SEC refused a request; paused until {new Date(d.pausedUntil).toLocaleString()}.</p>}
    {last && <p className="provenance">Last read {new Date(last.at).toLocaleString()} · {last.filings} Form D filings, {last.leads} fitting, {last.added} new leads{last.error ? ` · stopped: ${last.error}` : ''}.</p>}
  </FoldRow>;
}

// Hunter on its own (Settings → Outreach, owner's hybrid decision): lookups a month for tomorrow's startups.
export function HunterAuto({linked}: {linked?: boolean}) {
  const [d, setD] = useState<any>(null);
  const load = async () => setD(await call('/startups/hunter-auto'));
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  return <FoldRow label="Hunter for tomorrow's startups" title="Hunter for tomorrow's startups" linked={linked} say={`${d.perMonth ? `Up to ${d.perMonth} lookups a month` : 'Off'} · ${d.used} used in ${d.month}${d.connected ? '' : ' · no Hunter key saved'}`}>
    <p className="provenance">Overnight, Studio looks up the work email of the best person at each of tomorrow's startups when they have a full name or LinkedIn and no address. Only a valid address is kept. Each lookup uses Hunter credits; your own "Find their email" button doesn't count here.{!d.connected && ' No Hunter key is saved yet, so nothing runs.'}</p>
    <label className="su-perday">Lookups a month <select value={d.perMonth} disabled={!!busy} onChange={e => void act('hunter', () => call('/startups/hunter-auto', 'PUT', {perMonth: Number(e.target.value)}), x => x.perMonth ? `Up to ${x.perMonth} a month.` : 'Off.')()}>
      {[0, 5, 10, 15, 25, 50, 100].map(n => <option key={n} value={n}>{n === 0 ? 'Off' : n}</option>)}</select></label>
    <p className="provenance">{d.used} used in {d.month}.</p>{msg && <p role="status">{msg}</p>}
  </FoldRow>;
}

// Your reply kit (Settings → Outreach, STARTUP-FLOW phase 5): your scheduling link and short replies in your own words,
// one click into a reply. Studio shows your approved form answers beside each as a starting point; only what you save
// is ever offered, so it never words your visa status or salary for you.
export function ReplyKit() {
  const [d, setD] = useState<any>(null), [scheduling, setScheduling] = useState(''), [saved, setSaved] = useState<{label: string; text: string}[]>([]);
  const load = async () => { const x = await call('/startups/reply-kit'); setD(x); setScheduling(x.scheduling || '');
    setSaved([...x.saved, ...x.suggestions.filter((s: any) => !x.saved.some((v: any) => v.label === s.label)).map((s: any) => ({label: s.label, text: ''}))]); };
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  const from = (label: string) => d.suggestions.find((s: any) => s.label === label)?.from || [];
  return <FoldRow label="Replies: your scheduling link and saved answers" title="Replies: your scheduling link and saved answers" say={`${d.scheduling ? 'Scheduling link saved' : 'No scheduling link'} · ${d.saved.length} saved answer${d.saved.length === 1 ? '' : 's'}`}>
    <p className="provenance">When someone replies, Studio drafts your answer and leaves times, links and anything about visa or pay in [brackets]. These fill them in one click. Write each in your own words; a blank one isn't offered.</p>
    <label className="su-kit-row"><span>Scheduling link</span><input type="url" placeholder="https://calendly.com/you/20min" value={scheduling} onChange={e => setScheduling(e.target.value)}/></label>
    {saved.map((x, i) => <label key={x.label} className="su-kit-row"><span>{x.label}</span>
      <textarea rows={2} value={x.text} placeholder="One or two sentences, as you'd say it" onChange={e => setSaved(saved.map((y, j) => j === i ? {...y, text: e.target.value} : y))}/>
      {from(x.label).length > 0 && <small className="provenance">Your approved form answers: {from(x.label).join(' · ')}</small>}</label>)}
    <button type="button" className="primary" disabled={!!busy} onClick={act('kit', () => call('/startups/reply-kit', 'PUT', {scheduling: scheduling.trim() || null, saved: saved.filter(x => x.text.trim()).map(x => ({label: x.label, text: x.text.trim()}))}), () => 'Saved.')}>Save</button>
    {msg && <p role="status">{msg}</p>}
  </FoldRow>;
}

// The Monday tune-up (STARTUP-FLOW phase 9): what your replies say about a source, and a change only on your Yes.
function TuneUp() {
  const [d, setD] = useState<any>(null), [busy, setBusy] = useState(false);
  useEffect(() => { void call('/startups/tune').then(setD).catch(() => {}); }, []);
  if (!d?.suggestions.length) return null;
  const answer = async (x: any, yes: boolean) => { setBusy(true); try { setD(await call('/startups/tune', 'POST', {source: x.source, points: x.points, yes})); } finally { setBusy(false); } };
  return <section className="panel su-tune" aria-label="Weekly tune-up"><h3>Weekly tune-up</h3>
    <p className="provenance">From your last 30 days. The ranking changes only if you say yes; you can see every weight on Insights.</p>
    {d.suggestions.map((x: any) => <div key={x.source} className="su-tune-row"><p>{x.why} <b>{x.points > 0 ? 'Rank' : 'Lower'} {x.source} leads {x.points > 0 ? 'higher' : ''} ({x.points > 0 ? '+' : ''}{x.points})?</b></p>
      <div className="su-actions"><button type="button" className="primary" disabled={busy} onClick={() => void answer(x, true)}>Yes</button><button type="button" className="secondary" disabled={busy} onClick={() => void answer(x, false)}>No</button></div></div>)}
  </section>;
}

// Sending by rule (Settings → Outreach, owner's decision): off by default; Trial shows what would go; On sends
// the approved kinds within the daily limit, each first on the Going out list for at least 12 hours.
export function SendRule({linked}: {linked?: boolean}) {
  const [d, setD] = useState<any>(null), [open, setOpen] = useState<string>('');
  const load = async () => setD(await call('/send-rule'));
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  const stale = Object.values(d.intents || {}).some((a: any) => a.version !== d.version), approved = Object.keys(d.kinds).filter(k => d.intents[k]?.version === d.version).length;
  const set = (b: object, said: string) => act('rule', () => call('/send-rule', 'PUT', b), () => said);
  return <FoldRow label="Send by rule" title="Send by rule" linked={linked} say={`${d.paused ? 'Paused' : d.mode === 'on' ? `On, up to ${d.perDay} a day` : d.mode === 'trial' ? 'Trial: shows what would go, sends nothing' : 'Off'} · ${approved} of ${Object.keys(d.kinds).length} templates approved${stale ? ' · the wording changed: approve it again' : ''}`}><div className="sr">
    <p className="provenance">Studio's own drafts, unedited, of a kind you approved below, to a named person whose address was public, confirmed or added by you, can go without approving each one. Each waits at least 12 hours on Startups → Going out, where you can remove it. Never a shared inbox, never LinkedIn. It pauses itself on bounces or a No on a sample.</p>
    {stale && <p className="banner notice">The wording changed since you approved: read each example below and approve it again. Until then those kinds wait for you one by one.</p>}
    {d.paused && <p className="banner error">Paused: {d.paused.why}. <button type="button" className="text-button" disabled={!!busy} onClick={set({resume: true}, 'Resumed.')}>Resume</button></p>}
    <div className="segmented" role="group" aria-label="Send by rule">{(['off', 'trial', 'on'] as const).map(m => <button key={m} type="button" aria-pressed={d.mode === m} disabled={!!busy}
      onClick={set({mode: m}, m === 'on' ? 'On: approved kinds go by rule, within the daily limit.' : m === 'trial' ? 'Trial: Studio shows what would go; nothing is sent.' : 'Off.')}>{m === 'off' ? 'Off' : m === 'trial' ? 'Trial' : 'On'}</button>)}</div>
    <label className="su-perday">Up to <select value={d.perDay} disabled={!!busy} onChange={e => void set({perDay: Number(e.target.value)}, `Up to ${e.target.value} a day.`)()}>
      {[1, 3, 5, 10, 15, 20].map(n => <option key={n} value={n}>{n}</option>)}</select> a day</label>
    <h4>Templates you've approved</h4>
    <ul className="sr-kinds">{Object.entries(d.kinds).map(([k, label]: [string, any]) => { const ok = d.intents[k]?.version === d.version, ex = d.examples[k];
      return <li key={k}><div><strong>{label}</strong> {ok ? <span className="pill green">approved</span> : <span className="pill neutral">not approved</span>}</div>
        {ex ? <button type="button" className="text-button" onClick={() => setOpen(open === k ? '' : k)}>{open === k ? 'Hide the example' : 'Read an example'}</button> : <span className="provenance">No example yet: approve once Studio has written one.</span>}
        {open === k && ex && <div className="aq-draft">{ex.preview && <p className="muted">{ex.preview}</p>}{ex.subject && <strong>{ex.subject}</strong>}<pre>{ex.body}</pre></div>}
        {ex && (ok ? <button type="button" className="secondary" disabled={!!busy} onClick={set({revoke: k}, `${label}: back to one by one.`)}>Stop sending these by rule</button>
          : <button type="button" className="primary" disabled={!!busy} onClick={set({approve: k}, `${label}: approved. Unedited drafts like it may go by rule.`)}>Approve this template</button>)}</li>; })}</ul>
    {d.mode === 'trial' && d.trial && <><h4>Trial: would go now · {d.trial.items.length}</h4>{d.trial.items.length ? <ul>{d.trial.items.map((x: any) => <li key={x.messageId}>{x.company} · {x.name} · “{x.subject}”</li>)}</ul> : <p className="provenance">None right now.</p>}</>}
    {msg && <p role="status">{msg}</p>}
  </div></FoldRow>;
}

// The Going out list and the "Right?" samples (Startups): what goes by rule, removable until it does.
function GoingOut() {
  const [d, setD] = useState<any>(null), [busy, setBusy] = useState(false);
  const load = async () => setD(await call('/send-rule/going-out'));
  useEffect(() => { void load().catch(() => {}); }, []);
  if (!d?.samples.length) return null;
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); await load(); } finally { setBusy(false); } };
  return <section className="panel sr-going" aria-label="Sent by rule samples">
    {d.samples.map((s: any) => <div key={s.id} className="sr-sample"><h3>Right? A sample of what went by rule</h3><p><b>{s.company}</b> · {s.name} · “{s.subject}”</p><pre>{s.body}</pre>
      <div className="su-actions"><button type="button" className="primary" disabled={busy} onClick={() => void run(() => call(`/send-rule/sample/${s.id}`, 'POST', {right: true}))}>Yes, right</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => call(`/send-rule/sample/${s.id}`, 'POST', {right: false}))}>No: pause sending by rule</button></div></div>)}
  </section>;
}

// When Studio's email wording changes (a new RULE_VERSION), approvals for the old wording no longer cover new drafts, so
// sending by rule waits. Said here, with the way to read and approve the new wording.
function RuleNotice() {
  const [d, setD] = useState<any>(null);
  useEffect(() => { void call('/send-rule').then(setD).catch(() => {}); }, []);
  if (!d || d.mode === 'off') return null;
  const stale = Object.entries(d.intents || {}).filter(([, a]: [string, any]) => a.version !== d.version).map(([k]) => d.kinds[k]);
  if (!stale.length) return null;
  return <p className="banner notice" role="status">Studio's email wording changed, so sending by rule is waiting for you to approve the new version of: {stale.join(', ')}. <a href="#outreach/rule">Read and approve it in Settings → Outreach</a>.</p>;
}
