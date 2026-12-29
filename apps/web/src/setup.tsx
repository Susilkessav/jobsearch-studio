// The setup page: ten steps from an empty Studio to a checked résumé, in any order, each saved as you go (setup.ts).
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {Choice, Columns, FoldRow, Section, SettingRow, SideCard} from './pieces.tsx';
import {dayTime} from './dates.ts';

type Line = {id?: string; text: string; problem?: string; my_part?: string; measured?: string};
type Entry = {key?: string; lines: Line[]; dates: string; [k: string]: any};
type Do = (name: string, fn: () => Promise<any>, done?: (d: any) => string) => () => Promise<void>;
type Part = {d: any; act: Do; busy: string; next: (step: string) => () => Promise<void>};
const NAMES: Record<string, string> = {ai: 'AI model', resume: 'Your résumé', facts: 'Check the facts', stronger: 'Stronger facts', profile: 'About you', sensitive: 'Sensitive answers', jobs: 'Jobs you want', look: 'Résumé look', chrome: 'Chrome', practice: 'Practice'};
// The first step not done yet, for Today.
export const nextStep = (d: {steps: string[]; done: string[]}) => { const s = d.steps.find(k => !d.done.includes(k)); return s ? {name: NAMES[s], href: `#setup/${s}`} : null; };
const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
const base64 = (f: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Your browser couldn’t read that file.')); r.readAsDataURL(f); });

export function Setup({step}: {step?: string}) {
  const [d, setD] = useState<any>(null), [busy, setBusy] = useState(''), [msg, setMsg] = useState(''), [bad, setBad] = useState(false);
  const load = async () => setD(await call('/setup'));
  useEffect(() => { void load().catch(e => { setMsg(e.message); setBad(true); }); }, []);
  // Two steps wait for something outside this page: the model's download and Chrome.
  const at = d && (d.steps.includes(step) ? step : d.steps.find((s: string) => !d.done.includes(s)) || 'look');
  useEffect(() => { if (at !== 'chrome' && at !== 'ai') return; const t = setInterval(() => { if (!document.hidden) void load().catch(() => {}); }, 4000); return () => clearInterval(t); }, [at]);
  useEffect(() => { setMsg(''); }, [step]);
  if (!d) return <p role="status">{msg || 'Loading…'}</p>;
  const act: Do = (name, fn, done) => async () => { setBusy(name); setMsg(''); setBad(false);
    try { const r = await fn(); await load(); if (done) setMsg(done(r)); } catch (e) { setMsg((e as Error).message); setBad(true); } finally { setBusy(''); } };
  const next = (s: string) => act('next', async () => { await call('/setup/done', 'POST', {step: s}); location.hash = `#setup/${d.steps[d.steps.indexOf(s) + 1] || 'look'}`; });
  const Step = STEPS[at], props = {d, act, busy, next}, left = d.steps.filter((s: string) => !d.done.includes(s)).length;
  return <><nav className="setup-track" aria-label="Setup steps">{d.steps.map((s: string) => { const done = d.done.includes(s);
      return <button key={s} className={done ? 'done' : undefined} aria-current={s === at ? 'page' : undefined} title={NAMES[s]} onClick={() => { location.hash = `#setup/${s}`; }}>
        <span className="setup-bar" aria-hidden="true"/>{done && <i className="tab-mark done" role="img" aria-label="done">✓</i>}<span className="setup-name">{NAMES[s]}</span></button>; })}</nav>
    <p className="view-purpose">{left ? `${n(d.done.length, 'step')} done, ${left} to go. Do them in any order; everything is saved on this Mac and can be changed later.` : <>All set. <a href="#inbox">Find jobs</a> or import one with the button at the top.</>}</p>
    {msg && <p role={bad ? 'alert' : 'status'} className={`banner ${bad ? 'error' : 'notice'}`}>{msg}</p>}
    <Step key={`${at}:${at === 'facts' || at === 'stronger' ? d.version + d.proposed : ''}`} {...props}/></>;
}

function Ai({d, act, busy, next}: Part) {
  const [key, setKey] = useState(''), a = d.ai;
  return <Columns side={<SideCard title="What the AI does"><p>Studio picks and lays out your résumé without it. An AI model adds rewording for a posting, cover letters and drafts of written answers. You can skip this and come back.</p></SideCard>}>
    <Section title="On this Mac: free and private" say={`This Mac has ${a.gb} GB of memory. ${a.recommend === 'mac' ? 'That is enough, so this is the one to use. Nothing about you leaves the Mac.' : 'The model needs 16 GB, so it would be very slow here. An online model suits this Mac better.'}`}>
      <SettingRow name="1. Ollama, the app that runs it">{a.running ? '✓ Running' : <>Not found. <a href="https://ollama.com/download" target="_blank" rel="noreferrer">Get Ollama</a>, open it once, and come back.</>}</SettingRow>
      <SettingRow name="2. The model" say="About 9 GB">{a.ready ? '✓ Downloaded' : a.pull && !a.pull.error ? `Downloading: ${a.pull.pct}%` : <><button className="secondary" disabled={!a.running || !!busy} onClick={act('pull', () => call('/setup/model', 'POST'))}>Download the model</button>{a.pull?.error && <p role="alert">{a.pull.error}</p>}</>}</SettingRow>
    </Section>
    <Section title="Online" say="Works on any Mac and costs a little per use. The company that runs the model receives what Studio sends it: that includes your résumé if you allow it for letters and answers.">
      <SettingRow name="Your key" say={<>From <a href="https://enter.pollinations.ai" target="_blank" rel="noreferrer">Pollinations</a>, kept in this Mac’s Keychain</>}>{a.key ? '✓ Saved in Keychain' : <><input type="password" autoComplete="off" aria-label="Your key" value={key} onChange={e => setKey(e.target.value)}/> <button className="secondary" disabled={key.trim().length < 8 || !!busy} onClick={act('key', () => call('/setup/key', 'PUT', {key: key.trim()}), () => { setKey(''); return 'Saved in Keychain. Now choose what it may do in Settings → System → AI models.'; })}>Save key</button></>}</SettingRow>
      {a.key && <SettingRow name="What it may do">Choose each task, and what may leave your Mac, in <a href="#settings">Settings → System → AI models</a>.</SettingRow>}
    </Section>
    <div className="detail-actions"><button className="primary" disabled={!!busy} onClick={next('ai')}>{a.ready || a.key ? 'Continue' : 'Continue without AI'}</button></div>
  </Columns>;
}

function Resume({d, act, busy, next}: Part) {
  const [text, setText] = useState('');
  const say = (r: any) => `Found ${n(r.jobs, 'job')}, ${n(r.projects, 'project')}, ${n(r.education, 'school')} and ${n(r.lines, 'bullet')}. Nothing is used until you check it.${r.left?.length ? ` Studio has no place for these, so add what matters by hand: ${r.left.join(', ')}.` : ''}`;
  const read = act('read', async () => { const r = await call('/setup/read', 'POST', {text}); location.hash = '#setup/facts'; return r; }, say);
  const files = (list: FileList | null) => list?.length && void act('read', async () => { let r: any; for (const f of [...list]) r = await call('/setup/read', 'POST', {name: f.name, file: await base64(f)}); location.hash = '#setup/facts'; return r; }, say)();
  return <Columns side={<SideCard title="What happens to it"><p>It is read on this Mac and copied, never rewritten. Add more than one if you have several: new jobs and bullets are added, repeated ones are not.</p></SideCard>}>
    <Section title="Add your résumé" say="PDF, Word or RTF.">
      <label className="setup-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy) files(e.dataTransfer.files); }}>
        <strong>{busy === 'read' ? 'Reading…' : 'Choose a file, or drop it here'}</strong><input type="file" multiple aria-label="Your résumé file" accept=".pdf,.doc,.docx,.rtf" disabled={!!busy} onChange={e => { files(e.target.files); e.target.value = ''; }}/></label>
    </Section>
    <Section title="Or paste it"><div className="form-grid"><textarea aria-label="Your résumé as text" rows={10} value={text} onChange={e => setText(e.target.value)}/><button className="primary" disabled={!text.trim() || !!busy} onClick={read}>Read this text</button></div></Section>
    <div className="detail-actions"><button className="secondary" disabled={!!busy} onClick={next('resume')}>{d.entered || d.proposed ? 'Continue' : 'I don’t have one: type my jobs'}</button></div>
  </Columns>;
}

const TOO_LONG = 230;
const lineSay = (t: string) => t.length > TOO_LONG ? `${t.length - TOO_LONG} characters too long: it would run past two printed lines and be left out.` : t.trim().length < 25 ? 'Very short. Say what you did, and what it was for.' : '';
const FIELDS: Record<'jobs' | 'projects', [string, string][]> = {jobs: [['employer', 'Employer'], ['title', 'Job title'], ['dates', 'Dates, like Mar 2021 -- Present'], ['location', 'Place']], projects: [['name', 'Name'], ['dates', 'Dates'], ['repo', 'Web address']]};
function Facts({d, act, busy}: Part) {
  const [f, setF] = useState<any>(d.facts), [off, setOff] = useState<Set<Line>>(new Set());
  const change = (kind: string, i: number, e: any) => setF({...f, [kind]: f[kind].map((x: any, k: number) => k === i ? e : x)}), drop = (kind: string, i: number) => setF({...f, [kind]: f[kind].filter((_: any, k: number) => k !== i)});
  const card = (kind: 'jobs' | 'projects', e: Entry, i: number) => { const name = kind === 'jobs' ? e.employer || 'New job' : e.name || 'New project', kept = e.lines.filter(l => !off.has(l));
    const line = (l: Line, change: Partial<Line>) => { const now = {...l, ...change}; if (off.has(l)) setOff(new Set([...off].map(x => x === l ? now : x))); return {...e, lines: e.lines.map(x => x === l ? now : x)}; };
    return <fieldset className="profile-group" key={i}><legend>{kind === 'jobs' && e.title ? `${e.title}, ${name}` : name}</legend>
      <div className="profile-fields">{FIELDS[kind].map(([k, label]) => <label key={k}>{label}<input value={e[k] || ''} aria-invalid={['employer', 'title', 'name'].includes(k) && !e[k]?.trim() || undefined} onChange={x => change(kind, i, {...e, [k]: x.target.value})}/></label>)}</div>
      {kind === 'jobs' && <p><label><input type="checkbox" checked={!!e.volunteer} onChange={x => change(kind, i, {...e, volunteer: x.target.checked})}/> Volunteer work, and it always says so</label></p>}
      {e.lines.map((l, k) => <div className="setup-line" key={k}><input type="checkbox" aria-label={`Use bullet ${k + 1} of ${name}`} checked={!off.has(l)} onChange={() => { const s = new Set(off); if (!s.delete(l)) s.add(l); setOff(s); }}/>
        <div><textarea rows={2} aria-label={`Bullet ${k + 1} of ${name}`} value={l.text} disabled={off.has(l)} onChange={x => change(kind, i, line(l, {text: x.target.value}))}/>{!off.has(l) && lineSay(l.text) && <p className="hint">{lineSay(l.text)}</p>}</div></div>)}
      {kind === 'projects' && kept.length < 2 && <p className="hint">A project needs two bullets before it goes on a résumé.</p>}
      <p><button className="text-button" onClick={() => change(kind, i, {...e, lines: [...e.lines, {text: ''}]})}>Add a bullet</button> · <button className="text-button" onClick={() => drop(kind, i)}>Remove {name}</button></p></fieldset>; };
  const small = (kind: string, title: string, cols: [string, string][]) => <FoldRow label={title} title={title} say={n(f[kind].length, 'entry', 'entries')}>{f[kind].map((e: any, i: number) => <div className="profile-fields" key={i}>{cols.map(([k, label]) => <label key={k}>{label}<input value={e[k] || ''} onChange={x => change(kind, i, {...e, [k]: x.target.value})}/></label>)}
    <button className="text-button" onClick={() => drop(kind, i)}>Remove</button></div>)}<button className="text-button" onClick={() => setF({...f, [kind]: [...f[kind], Object.fromEntries(cols.map(([k]) => [k, '']))]})}>Add one</button></FoldRow>;
  const missing = [...f.jobs.filter((j: any) => !j.employer.trim() || !j.title.trim()), ...f.projects.filter((p: any) => !p.name.trim())].length, count = [...f.jobs, ...f.projects].flatMap((e: Entry) => e.lines).filter((l: Line) => !off.has(l) && l.text.trim()).length;
  const keep = (e: Entry) => ({...e, lines: e.lines.filter(l => !off.has(l) && l.text.trim())}), texts = (v: string) => v.split(',').map(x => x.trimStart()).filter((x, i, a) => x || i === a.length - 1);
  const save = act('facts', async () => { await call('/setup/facts', 'PUT', {version: d.version, facts: {...f, skills: f.skills.map((s: string) => s.trim()).filter(Boolean), jobs: f.jobs.map(keep), projects: f.projects.map(keep)}}); location.hash = '#setup/stronger'; }, () => 'Saved. Résumés are made only from these lines.');
  return <Columns side={<SideCard title="Why this matters"><p>Every résumé, letter and answer comes only from what you save here. Fix a wrong date, untick a line that isn’t quite true, and add what is missing.</p><p>Newest job first: the first one leads your résumé.</p></SideCard>}>
    {d.proposed && <p className="sect-say">Read from your résumé and not used yet. Check it, then save at the bottom.</p>}
    <Section title={`Jobs · ${f.jobs.length}`} action={<button className="secondary" onClick={() => setF({...f, jobs: [{employer: '', title: '', dates: '', location: '', lines: [{text: ''}]}, ...f.jobs]})}>Add a job</button>}>{f.jobs.map((e: Entry, i: number) => card('jobs', e, i))}</Section>
    <Section title={`Projects · ${f.projects.length}`} action={<button className="secondary" onClick={() => setF({...f, projects: [...f.projects, {name: '', dates: '', repo: '', lines: [{text: ''}, {text: ''}]}]})}>Add a project</button>}>{f.projects.map((e: Entry, i: number) => card('projects', e, i))}</Section>
    <Section title="The rest">{small('education', 'Education', [['school', 'School'], ['degree', 'Degree'], ['dates', 'Dates']])}{small('certifications', 'Certifications', [['name', 'Name'], ['issuer', 'Given by'], ['dates', 'Date']])}
      <SettingRow name="Other skills" say="With commas. Ones your bullets show are found by themselves"><textarea className="setup-wide" aria-label="Other skills" rows={3} value={f.skills.join(', ')} onChange={e => setF({...f, skills: texts(e.target.value)})}/>
        {f.unknown?.length > 0 && <p>Studio doesn’t know these yet, so it won’t list them: {f.unknown.join(', ')}</p>}</SettingRow></Section>
    <div className="save-bar" role="region" aria-label="Save your facts"><span>{missing ? `${n(missing, 'entry', 'entries')} still ${missing === 1 ? 'needs' : 'need'} a name` : `${n(count, 'bullet')} to use`}</span>
      <span>{d.proposed && d.entered && <button className="text-button" disabled={!!busy} onClick={act('undo', () => call('/setup/proposal', 'DELETE'), () => 'Back to the facts you had saved.')}>Forget what was read</button>} <button className="primary" disabled={!!busy || !!missing || !count} onClick={save}>These are true: save them</button></span></div>
  </Columns>;
}

const ASK: [keyof Line, string][] = [['problem', 'What was broken, slow or missing before?'], ['my_part', 'What did you do yourself?'], ['measured', 'How did you know it worked?']];
function Stronger({d, act, busy, next}: Part) {
  const [f, setF] = useState<any>(d.facts), entries = [...f.jobs.map((e: Entry, i: number) => ['jobs', i, e]), ...f.projects.map((e: Entry, i: number) => ['projects', i, e])].filter(([, , e]) => e.lines.length) as [string, number, Entry][];
  if (d.proposed || !d.entered) return <Section title="First, check your facts" say="These questions are about the bullets you save there."><p><a href="#setup/facts">Check the facts</a></p></Section>;
  const set = (kind: string, i: number, l: Line, change: Partial<Line>) => setF({...f, [kind]: f[kind].map((e: Entry, k: number) => k === i ? {...e, lines: e.lines.map(x => x === l ? {...x, ...change} : x)} : e)});
  return <Columns side={<SideCard title="Optional"><p>What you write here helps Studio tell the story behind a bullet in letters and answers. Leave blank anything you don’t remember.</p></SideCard>}>
    <Section title="The story behind each bullet">{entries.map(([kind, i, e]) => <FoldRow key={kind + i} label={e.employer || e.name} title={e.title ? `${e.title}, ${e.employer}` : e.name} say={`${n(e.lines.filter(l => ASK.some(([k]) => l[k])).length, 'story', 'stories')} of ${e.lines.length}`}>
      {e.lines.filter(l => l.problem !== undefined).map((l, k) => <fieldset className="profile-group" key={k}><legend>{l.text}</legend><div className="profile-fields">{ASK.map(([q, label]) => <label key={q}>{label}<textarea rows={3} value={l[q] || ''} onChange={x => set(kind, i, l, {[q]: x.target.value})}/></label>)}</div></fieldset>)}</FoldRow>)}</Section>
    <div className="detail-actions"><button className="primary" disabled={!!busy} onClick={act('stories', async () => { await call('/setup/facts', 'PUT', {version: d.version, facts: f}); await call('/setup/done', 'POST', {step: 'stronger'}); location.hash = '#setup/profile'; }, () => 'Saved.')}>Save</button><button className="secondary" disabled={!!busy} onClick={next('stronger')}>Skip</button></div>
  </Columns>;
}

function Answers({part, d, act, busy, title, say, side}: Part & {part: string; title: string; say: string; side: React.ReactNode}) {
  const step = {you: 'profile', sensitive: 'sensitive', jobs: 'jobs'}[part]!, fields = d.fields.filter((f: any) => f.part === part);
  const [v, setV] = useState<Record<string, any>>(() => Object.fromEntries(fields.map((f: any) => [f.path, f.value ?? d.suggested[f.path] ?? (f.list ? [] : '')])));
  const set = (k: string, x: any) => setV({...v, [k]: x}), from = fields.filter((f: any) => f.value === null && d.suggested[f.path]).length;
  const text = (f: any) => <label key={f.path}>{f.label}{f.options ? <select value={v[f.path]} onChange={e => set(f.path, e.target.value)}><option value="">Leave blank</option>{f.options.map((o: string) => <option key={o} value={o}>{o[0].toUpperCase() + o.slice(1)}</option>)}</select>
    : <input value={f.list ? v[f.path].join(', ') : v[f.path]} placeholder={f.path === 'jobSearch.countries' ? 'US' : ''} onChange={e => set(f.path, f.list ? e.target.value.split(',').map(x => x.trimStart()) : e.target.value)}/>}{f.help && <span className="hint">{f.help}</span>}</label>;
  return <Columns side={side}><Section title={title} say={<>{say}{from > 0 && <> {n(from, 'box', 'boxes')} filled from your résumé: check {from === 1 ? 'it' : 'them'}.</>}</>}>
    {fields.filter((f: any) => f.list && f.options).map((f: any) => <fieldset className="profile-group" key={f.path}><legend>{f.label}</legend>{f.options.map((o: string) => <p key={o}><label><input type="checkbox" checked={v[f.path].includes(o)} onChange={() => set(f.path, v[f.path].includes(o) ? v[f.path].filter((x: string) => x !== o) : [...v[f.path], o])}/> {d.families[o]}</label></p>)}</fieldset>)}
    <div className="profile-fields">{fields.filter((f: any) => !(f.list && f.options)).map(text)}</div></Section>
    <div className="detail-actions"><button className="primary" disabled={!!busy} onClick={act('profile', async () => {
      await call('/setup/profile', 'PUT', {values: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Array.isArray(x) ? x.map(y => y.trim()).filter(Boolean) : x.trim() || null]))});
      await call('/setup/done', 'POST', {step}); location.hash = `#setup/${d.steps[d.steps.indexOf(step) + 1]}`; }, () => 'Saved.')}>Save and continue</button></div></Columns>;
}
const You = (p: Part) => <Answers {...p} part="you" title="About you" say="What nearly every form asks." side={<SideCard title="Where it goes"><p>On top of your résumé and into forms you ask Studio to fill. Leave anything blank: Studio then asks you when a form does.</p></SideCard>}/>;
const Sensitive = (p: Part) => <Answers {...p} part="sensitive" title="Sensitive answers" say="Every one can stay blank." side={<SideCard title="Never guessed"><p>Studio never works these out from your résumé, your name or anything else. Blank means it asks you on the form. Even a saved answer is shown for your OK the first time a form asks.</p></SideCard>}/>;
const Jobs = (p: Part) => <Answers {...p} part="jobs" title="Jobs you want" say="Studio shows you jobs that match these." side={<SideCard title="Kinds of work"><p>This early version finds and judges jobs in these four kinds only. Tick none to see all four.</p></SideCard>}/>;

const LOOK: Record<string, string> = {classic: 'Bullets may run to two lines. Suits most people.', compact: 'Small and dense. Every bullet must fill exactly one line, so it needs bullets written for it.', roomy: 'More white space, for a shorter history.'};
function Look({d, act, busy, next}: Part) {
  const now = d.fields.find((f: any) => f.path === 'resume.template').value || 'classic', [see, setSee] = useState<string>(now), l = d.looks.find((x: any) => x.look === see), making = busy === 'look';
  const own = (f?: File) => f && void act('own', async () => call('/setup/own', 'POST', {name: f.name, file: await base64(f)}), r => `${r.name} will go to every job exactly as it is. ${r.warnings.join(' ')}`)();
  return <Columns side={<SideCard title="Your own layout"><p>If you write LaTeX, put a <code>template.tex</code> beside your facts and Studio uses that. The guide has the details.</p></SideCard>}>
    <Section title="Made by Studio" say="A résumé for each job, from your saved bullets. These samples use your own facts and a made-up posting.">
      <Choice label="Résumé look" value={see} options={d.looks.map((x: any) => [x.look, x.look[0].toUpperCase() + x.look.slice(1)] as const)} set={setSee} disabled={!!busy}/>
      <p className="sect-say">{LOOK[see]}</p>
      <div className="detail-actions"><button className="secondary" disabled={!!busy || !d.entered} onClick={act('look', () => call('/setup/preview', 'POST', {look: see}))}>{making ? 'Making it: up to a minute…' : l.at ? 'Make the sample again' : 'See it with my facts'}</button>
        <button className="primary" disabled={!!busy || see === now && !d.own && d.done.includes('look')} onClick={act('use', async () => { await call('/setup/profile', 'PUT', {values: {'resume.template': see}}); if (d.own) await call('/setup/own', 'DELETE'); await call('/setup/done', 'POST', {step: 'look'}); }, () => `New résumés use the ${see} look.`)}>{see === now && !d.own && d.done.includes('look') ? 'In use' : `Use ${see}`}</button></div>
      {!d.entered && <p><a href="#setup/facts">Save your facts</a> first: a résumé is made only from them.</p>}
      {l.at && <><p role="status">{l.stale ? 'Your facts changed since this sample was made. ' : ''}{l.ok ? `✓ Passed every check. ${n(l.pages, 'page')}.` : `${n(l.fails.length, 'check')} didn’t pass, so this look doesn’t suit these bullets yet:`}</p>
        {!l.ok && <ul>{l.fails.slice(0, 5).map((x: string) => <li key={x}>{x.replace(/^✗\s*\[[A-Z]-\d\d\]\s*/, '')}</li>)}</ul>}
        {l.warnings.length > 0 && <details><summary>{n(l.warnings.length, 'suggestion')}</summary><ul>{l.warnings.map((x: string) => <li key={x}>{x.replace(/^!\s*\[[A-Z]-\d\d\]\s*/, '')}</li>)}</ul></details>}
        <iframe className="setup-pdf" title={`Sample résumé, ${see}`} src={`/api/v1/setup/preview/${see}?v=${l.at}#view=FitH&navpanes=0`}/></>}
    </Section>
    <Section title="Use my résumé exactly as it is" say="Your own PDF goes to every job unchanged. Studio then doesn’t pick bullets for a posting, and still fills the forms.">
      {d.own ? <SettingRow name="In use"><strong>{d.own.name}</strong>, {n(d.own.pages, 'page')} <button className="text-button" disabled={!!busy} onClick={act('own', () => call('/setup/own', 'DELETE'), () => 'Studio makes your résumés again.')}>Stop using it</button></SettingRow>
        : <SettingRow name="Your PDF"><input type="file" aria-label="Your own PDF" accept=".pdf" disabled={!!busy} onChange={e => { own(e.target.files?.[0]); e.target.value = ''; }}/></SettingRow>}
    </Section>
    <div className="detail-actions"><button className="secondary" disabled={!!busy} onClick={next('look')}>Continue</button></div>
  </Columns>;
}

function Chrome({d, act, busy, next}: Part) {
  const [token, setToken] = useState(''); useEffect(() => { void call('/extension/token').then(x => setToken(x.token)); }, []);
  const e = d.extension;
  return <Columns><Section title="Connect Chrome" say="The extension fills application forms while you watch. You always press Submit yourself.">
    <SettingRow name="1. Open Chrome’s extensions">In Chrome, type <code>chrome://extensions</code> in the address bar. Turn on <strong>Developer mode</strong>, at the top right.</SettingRow>
    <SettingRow name="2. Add Studio">Press <strong>Load unpacked</strong>, then ⌘ Shift G. Paste this and press Return, then Select: <code>{d.folder}</code> <button className="text-button" onClick={() => void navigator.clipboard.writeText(d.folder)}>Copy</button></SettingRow>
    <SettingRow name="3. Pair it">Click Studio’s icon beside the address bar and paste this code: <code>{token}</code> <button className="text-button" onClick={() => void navigator.clipboard.writeText(token)}>Copy</button></SettingRow>
    <SettingRow name="Connected?">{e ? `✓ Version ${e.version}, last seen ${dayTime(e.at)}${e.jobSitePermission ? '' : '. It still needs permission for job sites: open it and press Allow.'}` : 'Not yet. A tick appears here by itself.'}</SettingRow></Section>
    <div className="detail-actions"><button className="primary" disabled={!!busy} onClick={next('chrome')}>{e ? 'Continue' : 'Do this later'}</button></div></Columns>;
}

function Practice({act, busy}: Part) {
  const [rows, setRows] = useState<any[] | null>(null); useEffect(() => { void call('/setup/practice').then(r => setRows(r.rows)); }, []);
  if (!rows) return <p>Loading…</p>;
  const own = rows.filter(r => r.status === 'fill').length, ok = rows.filter(r => r.status !== 'fill' && r.value !== null).length;
  return <Columns side={<SideCard title="Then the real thing"><p>Import a job, open its form in Chrome and press Fill. You read the page, answer what is left and press Submit yourself.</p></SideCard>}>
    <Section title="A made-up form" say={`What Studio would do with ${rows.length} usual questions: fill ${own}, show ${ok} for your OK first, and leave ${rows.length - own - ok} to you. Nothing is sent anywhere, and this doesn’t use Chrome.`}>
      {rows.map(r => <SettingRow key={r.label} name={r.label}>{r.value === null ? <span className="hint">Left for you</span> : <>{r.value}{r.status !== 'fill' && <p>Asks for your OK the first time</p>}</>}</SettingRow>)}</Section>
    <div className="detail-actions"><button className="primary" disabled={!!busy} onClick={act('done', async () => { await call('/setup/done', 'POST', {step: 'practice'}); }, () => 'Practice done.')}>Done</button><a className="secondary" href="#setup/profile">Change my answers</a></div></Columns>;
}
const STEPS: Record<string, (p: Part) => React.JSX.Element> = {ai: p => <Ai {...p}/>, resume: p => <Resume {...p}/>, facts: p => <Facts {...p}/>, stronger: p => <Stronger {...p}/>, profile: You, sensitive: Sensitive, jobs: Jobs,
  look: p => <Look {...p}/>, chrome: p => <Chrome {...p}/>, practice: p => <Practice {...p}/>};
