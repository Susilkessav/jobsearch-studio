import {BETA} from './beta.ts';
import {StartupInsights} from './startup-insights.tsx';
import React, {useEffect, useState} from 'react';
import {useLive} from './live.ts';
import {answerTips} from './mock.ts';
import {RunMeasures} from './run-measures.tsx';
import {Columns, FoldRow, Section, Table} from './pieces.tsx';
import {Figures, meaning, WeekBars, wrote} from './report-top.tsx';
import {dayOf, dayTime} from './dates.ts';

// R5: the funnel (Insights view) and the interview packet (a workspace tab).
const pct = (g: any) => g.n ? `${g.replyRate}% employer replies, ${g.interviewRate}% interviews` : '';
// Let the numbers pick the default mode: once a mode has enough applications, the one with the most interviews per
// application (then replies) is offered as the default. It changes only when you press the button.
function ModePick({pick}: {pick: any}) {
  const [cur, setCur] = useState(''), [msg, setMsg] = useState('');
  useEffect(() => { void fetch('/api/v1/resume/mode').then(r => r.json()).then(d => setCur(d.mode)).catch(() => {}); }, []);
  const name = (m: string) => m[0].toUpperCase() + m.slice(1);
  if (!cur) return null;
  if (!pick) return <p className="provenance">A comparison needs two modes with at least 10 applications each, at least 14 days old, and a difference in outcomes. New drafts stay {name(cur)}.</p>;
  if (pick.mode === cur) return <p className="provenance">Tentative: {name(cur)}, your default, leads among applications at least 14 days old ({pct(pick)} of {pick.n}).</p>;
  const set = async () => { const r = await fetch('/api/v1/resume/mode', {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({mode: pick.mode})});
    if (r.ok) { setCur(pick.mode); setMsg('Saved. New drafts use it; a job can still choose its own.'); } else setMsg('Could not save the default.'); };
  return <p>Tentative: {name(pick.mode)} drafts lead among applications at least 14 days old ({pct(pick)} of {pick.n}); your default is {name(cur)}. <button className="secondary" onClick={() => void set()}>Make {name(pick.mode)} the default</button> {msg && <span role="status">{msg}</span>}</p>;
}

// What each rule stopped in the last 7 days (server rules.ts). One that stops 10 or more is flagged: keep it, or ask
// for it to warn instead. A bug is flagged to fix, not to relax. Five minutes a week (docs/RULES-FRICTION.md).
function RuleCost() {
  const [r, setR] = useState<any>(null);
  useEffect(() => { void fetch('/api/v1/insights/rules').then(x => x.ok ? x.json() : null).then(setR).catch(() => {}); }, []);
  if (!r) return null;
  const flagged = r.rules.filter((x: any) => x.flagged);
  return <FoldRow label="What rules stopped" title={`What rules stopped · last ${r.days} days`} say={`${r.rules.reduce((n: number, x: any) => n + x.stops, 0)} stops by ${r.rules.length} rule${r.rules.length === 1 ? '' : 's'}${flagged.length ? ` · ${flagged.length} stopped ${r.flag} or more` : ''}`}>
    <p className="provenance">{flagged.length ? `${flagged.length} rule${flagged.length === 1 ? '' : 's'} stopped ${r.flag} or more: keep each, or ask for it to only warn.` : r.rules.length ? `No rule stopped ${r.flag} or more.` : 'Nothing was stopped.'}</p>
    {r.rules.length > 0 && <Table><thead><tr><th scope="col">Rule</th><th scope="col">Stops</th><th scope="col">Jobs</th><th scope="col">Protects</th><th scope="col">Newest</th></tr></thead>
      <tbody>{r.rules.map((x: any) => <tr key={x.id}><th scope="row">{x.flagged ? (x.bug ? '🔧 ' : '⚑ ') : ''}{x.name}</th><td>{x.stops}</td><td>{x.jobs}</td>
        <td>{x.bug ? 'Not a rule: something to fix' : x.protects}</td>
        <td><details><summary>{x.examples[0]?.job}</summary><ul>{x.examples.map((e: any, i: number) => <li key={i}>{e.job}: {e.reason}</li>)}</ul></details></td></tr>)}</tbody></Table>}
  </FoldRow>;
}

// How often each kind of guess was right, by your own decisions (server sure.ts), with how many beside every rate.
type Sure = {key: string; name: string; right: number; checked: number; waiting?: number; says: string};
function HowSure() {
  const [s, setS] = useState<{rows: Sure[]; few: number} | null>(null);
  useEffect(() => { void fetch('/api/v1/insights/sure').then(x => x.ok ? x.json() : null).then(setS).catch(() => {}); }, []);
  if (!s) return null;
  const rate = (r: Sure) => !r.checked ? 'None checked yet' : r.checked < s.few ? 'Too few to say' : `${Math.round(100 * r.right / r.checked)}%`;
  const known = s.rows.filter(r => r.checked >= s.few);
  return <FoldRow label="How sure is Studio" title="How sure is Studio" say={known.length ? `${known.length} of ${s.rows.length} kinds of guess checked often enough to say` : 'Too little checked by you to say yet'}>
    <p className="provenance">Right by your own decisions, all time. Fewer than {s.few} checked says nothing yet.</p>
    <Table><thead><tr><th scope="col">Guess</th><th scope="col">Right</th><th scope="col">Checked</th><th scope="col">What counts as right</th></tr></thead>
      <tbody>{s.rows.map(r => <tr key={r.key}><th scope="row">{r.name}</th><td>{rate(r)}</td>
        <td>{r.right} of {r.checked}{r.waiting ? <small> · {r.waiting} waiting for you</small> : null}</td><td>{r.says}</td></tr>)}</tbody></Table>
  </FoldRow>;
}

// Which wording of a LinkedIn note gets answers (server wording-results.ts). A rate only once enough people have had it.
type Wording = {wording: string; style: number | null; edited: boolean; people: number; answered: number; waiting: number};
const WORDING: Record<string, string> = {template: "The job's template", personal: 'Written for that person (personalise)', post: 'Opens with their hiring post', short: 'Short note', quick: 'Quick note',
  followup: 'Follow-up', unknown: 'Wording not recorded (before Dec 23, or sent without Studio draft)'};
function Wordings() {
  const [w, setW] = useState<{rows: Wording[]; enough: number} | null>(null);
  useEffect(() => { void fetch('/api/v1/insights/wordings').then(x => x.ok ? x.json() : null).then(setW).catch(() => {}); }, []);
  if (BETA || !w?.rows.length) return null;
  const known = w.rows.filter(r => r.wording !== 'unknown'), ready = known.filter(r => r.people >= w.enough);
  return <FoldRow label="Which wording gets answers" title="Which wording gets answers" say={ready.length > 1 ? `${ready.length} wordings to compare` : `${known.reduce((n, r) => n + r.people + r.waiting, 0)} LinkedIn notes recorded with their wording so far`}>
    <p className="provenance">Each person once, by your first LinkedIn message to them. A rate shows once {w.enough} people have had 14 days to answer; you choose who gets which, so it is a hint, not proof.</p>
    <Table><thead><tr>{['Wording', 'People', 'Answered', 'Rate', 'Under 14 days'].map(x => <th scope="col" key={x}>{x}</th>)}</tr></thead>
      <tbody>{w.rows.map(r => <tr key={`${r.wording}${r.style}${r.edited}`}><th scope="row">{WORDING[r.wording] || r.wording}{r.style ? ` (style ${r.style})` : ''}{r.edited ? ', edited by you' : ''}</th>
        <td>{r.people}</td><td>{r.answered}</td><td>{r.people >= w.enough ? `${(100 * r.answered / r.people).toFixed(1)}%` : `Too few (${r.people} of ${w.enough})`}</td><td>{r.waiting}</td></tr>)}</tbody></Table>
  </FoldRow>;
}

// The weekly review: what moved this week. What waits on you (no answer in 14+ days, a resume approved a week ago
// and not used) is on Today; Insights says how many and links there.
function WeeklyReview() {
  const [r, setR] = useState<any>(null);
  useEffect(() => { void fetch('/api/v1/review').then(x => x.json()).then(setR).catch(() => null); }, []);
  if (!r) return null;
  const quiet = r.stalled.length, unused = r.unapplied.length;
  return <Figures label="This week" say="since Monday" items={[['Applications sent', r.week.submitted, 'tone-sent'], ['Messages sent', r.week.sent, 'tone-prepare'], ['Interviews', r.week.interviews, 'tone-people']]}>
    <p>{wrote(r.week.replies, r.week.people)}</p>
    {quiet + unused > 0 && <p className="to-do">{quiet > 0 && <>{quiet} {quiet === 1 ? 'application has' : 'applications have'} had no answer for 14 days or more. </>}{unused > 0 && <>{unused} approved {unused === 1 ? 'resume is' : 'resumes are'} not used yet. </>}<a href="#today">See them on Today</a></p>}
  </Figures>;
}

export function Insights() {
  const [f, setF] = useState<any>(null);
  const [error, setError] = useState('');
  const load = () => fetch('/api/v1/insights').then(r => {
    if (!r.ok) throw new Error('Insights could not be loaded.');
    return r.json();
  }).then(d => { setF(d); setError(''); }).catch(e => setError(e.message));
  useEffect(() => { void load(); }, []);
  useLive(load, undefined, 5000); // a submission, a reply or a new job changes the counts
  if (error) return <p role="alert">{error}</p>;
  if (!f) return <p role="status">Loading…</p>;
  const table = (title: string, groups: Record<string, any>) => <FoldRow label={title} title={title} say={Object.entries(groups).map(([k, g]: [string, any]) => `${k} ${g.n}`).join(' · ')}><Table><thead><tr><th></th><th>Attempts</th><th>Employer replies</th><th>People you wrote to answered</th><th>Interviews</th><th>Offers</th><th>Rejections</th><th></th></tr></thead>
    <tbody>{Object.entries(groups).map(([k, g]: [string, any]) => <tr key={k}><td>{k}</td><td>{g.n}</td><td>{g.replied}</td><td>{g.person}</td><td>{g.interview}</td><td>{g.offer}</td><td>{g.rejected}</td><td>{g.tooFew ? 'too few to compare' : pct(g)}</td></tr>)}</tbody></Table></FoldRow>;
  return <Columns><div className="report-top">
    <Figures label="All your applications" items={[['Applications sent', f.all.n, 'tone-sent'], ['Interviews', f.all.interview, 'tone-people'], ['Offers', f.all.offer, 'tone-review'], ['Rejections', f.all.rejected, 'tone-rest']]}>
      <p><strong>{meaning(f.all)}</strong> {f.all.n > 0 && wrote(f.all.replied, f.all.person)}</p></Figures>
    <WeeklyReview/>
    <WeekBars weeks={Object.entries(f.submittedPerWeek)}/></div>
    <Section title="More details" say="Open a line to see its numbers.">
    <FoldRow label="How we count" title="How we count" say="What counts as an application, a reply and a fair comparison"><p>Each time you send an application, it counts once. If you apply to the same job again, that counts as one more. An answer belongs to the last application you sent before it. A group with fewer than 10 applications is too small to compare.</p></FoldRow>
    <HowSure/>
    <RuleCost/>
    {f.cohorts && <FoldRow label="Applications with time to hear back" title="Applications with time to hear back" say={Object.values(f.cohorts).map((g: any) => `${g.days} days: ${g.replied} of ${g.n} answered by the employer`).join(' · ')}>
      <p className="provenance">Each row includes applications at least that old. Recent applications with no outcome are pending, rather than evidence a mode failed. These groups overlap.</p>
      <Table><thead><tr><th scope="col">Minimum age</th><th scope="col">Attempts</th><th scope="col">Employer replies</th><th scope="col">Interviews</th><th scope="col">Newer, pending</th></tr></thead>
        <tbody>{Object.values(f.cohorts).map((g: any) => <tr key={g.days}><th scope="row">{g.days} days</th><td>{g.n}</td><td>{g.replied}</td><td>{g.interview}</td><td>{g.pending}</td></tr>)}</tbody></Table></FoldRow>}
    {f.weekly && <>{(() => { const cols = ['collected', 'relevant', 'triaged', 'approved', 'submitted', 'replied'], head = (submission: string) => <tr><th></th>{cols.map(c => <th key={c} scope="col">
      {c === 'submitted' ? submission : ({collected: 'Found', relevant: 'Fit your filters', triaged: 'Fit-checked', approved: 'Resume approved', replied: 'Employer replies'} as Record<string, string>)[c]}</th>)}</tr>;
      return <><FoldRow label="Weekly funnel" title="Weekly funnel" say="What was found, checked, approved, sent and answered, week by week"><p className="provenance">Weeks start on Monday; the last row is this week so far. Approvals count jobs whose resumes were first approved that week. Each recorded submission counts as one attempt, so a week can send more than it approved (a resume approved earlier, or one you sent yourself).</p>
        <Table><thead>{head('Attempts')}</thead><tbody>{f.weekly.weeks.filter((w: any) => cols.some(c => w[c])).map((w: any) => <tr key={w.week}><th scope="row">Week of {dayOf(`${w.week}T12:00`)}</th>{cols.map(c => <td key={c}>{w[c]}</td>)}</tr>)}</tbody></Table></FoldRow>
        <FoldRow label="By source" title="By source" say="The same steps for each place jobs come from, all time, each job once"><Table><thead>{head('Jobs submitted')}</thead><tbody>{[...f.weekly.bySource, {source: 'all', ...f.weekly.total}].map((g: any) => <tr key={g.source}><th scope="row">{g.source}</th>{cols.map(c => <td key={c}>{g[c]}</td>)}</tr>)}</tbody></Table></FoldRow></>; })()}</>}
    {/* Results only (Calm Studio phase 7): a breakdown needs two rows with enough applications to compare anything; the
       others fold under More breakdowns until they do. */}
    {(() => {
      const all = ([['By lane (which kind of approval sent it)', f.byLane], ['By where you applied', f.byPlatform], ['Outreach before the same application', f.byOutreach], ['By resume mode', f.byMode],
        ['By role (the profile each resume was written for)', f.byRole], ["By match (the posting's required lines your facts meet)", f.byMatch], ['By referral', f.byReferral],
        ['By posting age when you applied (is “over 30 days” really worse for you?)', f.byAge], ['By whether you ticked keywords', f.byKeywords], ['Best fits trial', f.byTrial]] as [string, any][])
        .filter(([, g]) => g && Object.keys(g).length);
      const enough = all.filter(([, g]) => Object.values(g).filter((x: any) => !x.tooFew).length >= 2), few = all.filter(x => !enough.includes(x));
      return <>{enough.map(([t, g]) => <React.Fragment key={t}>{table(t, g)}</React.Fragment>)}
        <ModePick pick={f.modePick}/>
        {few.length > 0 && <FoldRow label="More breakdowns" title={`More breakdowns · ${few.length}`} say="Too few applications to compare yet">{few.map(([t, g]) => <React.Fragment key={t}>{table(t, g)}</React.Fragment>)}</FoldRow>}</>;
    })()}
    {f.pilot && <FoldRow label="Application pilot" title="Application pilot · last 14 days" say={`${f.pilot.confirmed} of ${f.pilot.armed} sent by Studio confirmed`}>
      <p>{f.pilot.armed} dispatches authorized · {f.pilot.confirmed} confirmed · {f.pilot.reported} reported by you · {f.pilot.unresolved} unresolved · {f.pilot.aborted} aborted</p>
      <p>{f.pilot.inTime} of {f.pilot.completedWindow} confirmed within one business day. The denominator includes dispatches with a full business day to confirm and excludes aborted attempts.</p>
      {f.pilot.medianMinutes !== null && <p>Median time from approving what will be sent to confirmation was {f.pilot.medianMinutes} minutes.</p>}
      {f.pilot.handoffs.length > 0 && <details><summary>Handoff reasons</summary><ul>
        {f.pilot.handoffs.map((entry:{reason:string;count:number}) => <li key={entry.reason}>{entry.reason} · {entry.count}</li>)}
      </ul></details>}
    </FoldRow>}
    <StartupInsights/>
    {f.outreachByChannel?.length > 0 && <FoldRow label="Outreach with time to hear back" title="Outreach with time to hear back" say={f.outreachByChannel.map((g: any) => `${g.channel}: ${g.replied} of ${g.contacted} replied`).join(' · ')}>
      <p className="provenance">One person per channel, first contacted at least 14 days ago. Outcomes reflect what Studio recorded on that channel, and each person can count in several outcome columns.</p>
      <Table>
        <thead><tr>{['Channel', 'People', 'Replies', 'Useful replies', 'Referrals offered', 'Referrals confirmed', 'Screens scheduled'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{f.outreachByChannel.map((g: any) => <tr key={g.channel}><th scope="row">{g.channel}</th>
          <td>{g.contacted}</td><td>{g.replied}</td><td>{g.useful}</td><td>{g.offered}</td><td>{g.confirmed}</td><td>{g.screens}</td>
        </tr>)}</tbody>
      </Table>
    </FoldRow>}
    <Wordings/>
    {f.startupOutreach?.length > 0 && <FoldRow label="Startup outreach by signal" title="Startup outreach by signal" say={f.startupOutreach.map((g: any) => `${g.source}: ${g.replied} of ${g.contacted} replied`).join(' · ')}><Table>
      <thead><tr><th scope="col">Signal</th><th scope="col">People contacted</th><th scope="col">Message replies</th><th scope="col">Useful replies</th><th scope="col">Referrals</th><th scope="col">Linked applications</th><th scope="col">Interviews</th></tr></thead>
      <tbody>{f.startupOutreach.map((g: any) => <tr key={g.source}><th scope="row">{g.source}</th><td>{g.contacted}</td><td>{g.replied}</td><td>{g.qualified}</td><td>{g.referred}</td><td>{g.applications}</td><td>{g.interviews}</td></tr>)}</tbody>
    </Table></FoldRow>}
  </Section>
  <Section title="Study it yourself" say="One file with your profile, what you did each day, every application and these results, to study yourself or give to an AI. It leaves out your phone, email, address, work authorization, salary, demographic answers, messages and the names of people you wrote to."
    action={<a className="secondary export" href="/api/v1/export/research">Download my data</a>}>{null}</Section></Columns>;
}

// Autofill in numbers: the last 30 days of Fills by site, and (on request) every form read replayed with today's answers.
// How Studio itself is doing, so it is under Settings → System, not Insights.
export function Autofill() {
  const [f, setF] = useState<any>(null), [r, setR] = useState<any>(null), [busy, setBusy] = useState(false);
  // A failed read shows nothing rather than breaking the page it sits on.
  useEffect(() => { void fetch('/api/v1/insights/fills').then(x => x.ok ? x.json() : null).then(setF).catch(() => {}); }, []);
  const pct = (n: number, of: number) => `${Math.round(100 * n / Math.max(1, of))}%`;
  const measure = async () => { setBusy(true); try { setR(await fetch('/api/v1/insights/forms').then(x => x.json())); } finally { setBusy(false); } };
  return <><RunMeasures/><h2>Autofill by site</h2>
    {f && (f.sites.length ? <Table><thead><tr><th scope="col">Site</th><th scope="col">Fills ({f.days} days)</th><th scope="col">No required question open</th><th scope="col">Fields left for you</th><th scope="col">Left open most</th></tr></thead>
      <tbody>{f.sites.map((s: any) => <tr key={s.site}><th scope="row">{s.site}</th><td>{s.fills}</td><td>{s.complete} ({pct(s.complete, s.fills)})</td><td>{s.leftForYou}</td><td>{s.top.map((t: any) => `${t.label} (${t.n})`).join(' · ')}</td></tr>)}</tbody></Table>
      : <p className="provenance">No Fills in the last {f.days} days.</p>)}
    <p><button className="secondary" disabled={busy} onClick={() => void measure()}>{busy ? 'Measuring…' : 'Measure every form read with today\'s answers'}</button></p>
    {r && <><p>{r.forms} forms read. Every required question answered: <strong>{r.complete} ({pct(r.complete, r.forms)})</strong> now · {r.afterOnce} ({pct(r.afterOnce, r.forms)}) after you answer {r.reusable} reusable questions once in Needs you · {r.afterOnceAndTicks} ({pct(r.afterOnceAndTicks, r.forms)}) with the consent boxes you tick on the page.</p>
      <p className="provenance">Left open most: {r.top.map((t: any) => `${t.label} (${t.n}, ${({once: 'answer once', tick: 'your tick', form: 'per employer'} as Record<string, string>)[t.kind]})`).join(' · ')}</p></>}
  </>;
}

// The spoken mock interview: each likely question read aloud (the browser's own voice), your answer written down as you
// speak, tips after each (mock.ts), and the whole practice saved to this job's notes. Speech recognition runs on this
// Mac when Chrome offers it; otherwise Chrome's online recognition sends the audio to Google, so it waits for your OK.
// No microphone or no recognition: type the answer instead.
function MockInterview({jobId, questions, stories, onSaved}: {jobId: string; questions: {question: string}[]; stories: {story: string}[]; onSaved: () => void}) {
  const SR = (globalThis as any).SpeechRecognition || (globalThis as any).webkitSpeechRecognition;
  const [i, setI] = useState(-1), [text, setText] = useState(''), [listening, setListening] = useState(false), [where, setWhere] = useState<'local' | 'online' | 'none' | null>(null);
  const [online, setOnline] = useState(false), [done, setDone] = useState<{q: string; a: string; tips: string[]}[]>([]), [msg, setMsg] = useState('');
  const rec = React.useRef<any>(null), started = React.useRef(0);
  useEffect(() => { (async () => {
    if (!SR) return setWhere('none');
    const a = await SR.available?.({langs: ['en-US'], processLocally: true}).catch(() => null);
    setWhere(a === 'available' ? 'local' : 'online');
  })(); }, []);
  const q = questions[i]?.question, story = stories[i % Math.max(1, stories.length)]?.story;
  const say = (t: string) => { try { speechSynthesis.cancel(); speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(t), {rate: 0.95})); } catch {} };
  const listen = () => {
    if (!SR || (where === 'online' && !online)) return;
    const r = new SR(); r.lang = 'en-US'; r.continuous = true; r.interimResults = true; if (where === 'local') r.processLocally = true;
    let base = text; r.onresult = (e: any) => { let fin = '', mid = ''; for (const x of e.results) (x.isFinal ? (fin += x[0].transcript + ' ') : (mid += x[0].transcript)); setText((base + ' ' + fin + mid).trim()); };
    r.onend = () => setListening(false); r.onerror = (e: any) => { setListening(false); setMsg(`Speech: ${e.error}. Type the answer instead.`); };
    rec.current = r; r.start(); setListening(true);
  };
  const ask = (n: number) => { rec.current?.stop(); setI(n); setText(''); setMsg(''); started.current = Date.now(); if (questions[n]) { say(questions[n].question); setTimeout(listen, 600); } };
  const next = () => {
    rec.current?.stop();
    const tips = answerTips(text, (Date.now() - started.current) / 1000, story).map(t => (t.ok ? '✓ ' : '• ') + t.say);
    setDone(d => [...d, {q: q!, a: text.trim() || '(no answer)', tips}]); ask(i + 1);
  };
  const save = async () => {
    const note = `Practice (mock interview, ${dayOf(Date.now())}):\n\n` + done.map(d => `Q: ${d.q}\nA: ${d.a}\n${d.tips.join('\n')}`).join('\n\n');
    const r = await fetch(`/api/v1/jobs/${jobId}/interview/notes`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({round: 1, note: note.slice(0, 8000)})});
    setMsg(r.ok ? 'Saved to your notes below.' : 'Could not save.'); if (r.ok) { setDone([]); setI(-1); onSaved(); }
  };
  if (!questions.length) return null;
  return <div className="checklist"><h2>Practice out loud</h2>
    {i < 0 && <><p className="provenance">{questions.length} questions, read aloud one at a time; answer as you would in the interview. {where === 'local' ? 'Your speech is turned into text on this Mac.' : where === 'online' ? "Chrome can only turn speech into text online here: the audio goes to Google's speech service." : 'This browser has no speech recognition: type your answers.'}</p>
      {where === 'online' && <label className="provenance" style={{display: 'block'}}><input type="checkbox" checked={online} onChange={e => setOnline(e.target.checked)}/> Use Chrome's online speech recognition (or leave it off and type)</label>}
      <button className="primary" onClick={() => ask(0)}>Start practice</button></>}
    {q && <><p><strong>Question {i + 1} of {questions.length}:</strong> {q} <button className="text-button" onClick={() => say(q)}>Hear it again</button></p>
      <textarea aria-label="Your answer" rows={5} style={{width: '100%'}} value={text} onChange={e => setText(e.target.value)} placeholder={listening ? 'Listening… speak your answer' : 'Type or speak your answer'}/>
      <div className="detail-actions">{SR && (where === 'local' || online) && <button className="secondary" onClick={() => listening ? rec.current?.stop() : listen()}>{listening ? 'Stop listening' : 'Speak'}</button>}
        <button className="primary" onClick={next}>{i + 1 < questions.length ? 'Next question' : 'Finish'}</button></div></>}
    {done.length > 0 && <><ul>{done.map((d, k) => <li key={k}><strong>{d.q}</strong><div style={{fontSize: 'var(--type-small)', color: 'var(--ink-muted)'}}>{d.tips.join(' ')}</div></li>)}</ul>
      {!q && <button className="primary" onClick={() => void save()}>Save practice to notes</button>}</>}
    {msg && <p role="status" className="provenance">{msg}</p>}
  </div>;
}

export function InterviewPacket({jobId}: {jobId: string}) {
  const [p, setP] = useState<any>(null), [note, setNote] = useState(''), [round, setRound] = useState(1), [when, setWhen] = useState('');
  const load = () => fetch(`/api/v1/jobs/${jobId}/interview`).then(r => r.json()).then(setP);
  useEffect(() => { void load(); }, [jobId]);
  if (!p) return <p role="status">Building the packet…</p>;
  return <section>
    <p>{p.sent ? <>Built from what you sent on {dayOf(p.sent.at)}: job description version {p.sent.jobVersion ?? '?'}, resume {p.sent.resumePdfSha256 ? 'the approved PDF' : 'not recorded'}{p.sent.coverPdfSha256 ? ', the approved cover letter' : ''}, {p.sent.answers.length} answers.</> : 'Not submitted yet: built from the current posting.'}</p>
    <h2>Your stories that fit</h2><ul>{p.stories.map((s: any) => <li key={s.fact}><strong>{s.where}:</strong> {s.story}{s.hook ? <div style={{fontSize: 'var(--type-small)', color: 'var(--ink-muted)'}}>Why it's worth telling: {s.hook}</div> : null}</li>)}</ul>
    {p.prepare.length > 0 && <><h2>Prepare for (gaps in the posting)</h2><ul>{p.prepare.map((x: any) => <li key={x.line}>{x.line}{x.gaps.length ? <div style={{fontSize: 'var(--type-small)', color: 'var(--bad-ink)'}}>No exposure yet: {x.gaps.join(', ')}. Have an honest answer: what's closest you've done, and how you'd learn it.</div> : null}</li>)}</ul></>}
    {p.likelyQuestions.length > 0 && <><h2>Likely questions (the model's prediction from the posting)</h2><ul>{p.likelyQuestions.map((q: any) => <li key={q.question}>{q.question}{q.why ? <div style={{fontSize: 'var(--type-small)', color: 'var(--ink-muted)'}}>{q.why}</div> : null}</li>)}</ul></>}
    <MockInterview jobId={jobId} questions={p.likelyQuestions} stories={p.stories} onSaved={() => void load()}/>
    {p.askThem.length > 0 && <><h2>Questions to ask them</h2><ul>{p.askThem.map((q: string) => <li key={q}>{q}</li>)}</ul></>}
    {p.messages.length > 0 && <><h2>Your messages with {p.job.company}</h2><ul>{p.messages.map((m: any, i: number) => <li key={i}>{dayOf(m.sent_at || m.created_at)} · {m.direction === 'in' ? `from ${m.name || 'them'}` : `to ${m.name || 'them'}`} ({m.channel}){m.subject ? `: ${m.subject}` : ''}</li>)}</ul></>}
    <h2>Notes by round</h2>
    {p.notes.map((n: any) => <div key={n.id} className="checklist"><strong>Round {n.round}</strong>{n.at ? <> · {dayTime(n.at)} · <a href={`/api/v1/jobs/${jobId}/interview/${n.id}.ics`}>Add to calendar</a></> : ''}<div style={{whiteSpace: 'pre-wrap'}}>{n.note}</div></div>)}
    <div className="detail-actions"><label>Round <input type="number" min={1} max={20} value={round} onChange={e => setRound(Number(e.target.value))} style={{width: 50}}/></label>
      <label>When <input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)}/></label>
      <textarea aria-label="Note" rows={3} style={{flex: 1, minWidth: 260}} value={note} onChange={e => setNote(e.target.value)} placeholder="Who you met, what they asked, what to follow up"/>
      <button className="secondary" disabled={!note.trim()} onClick={async () => { await fetch(`/api/v1/jobs/${jobId}/interview/notes`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({round, note, ...(when ? {at: new Date(when).getTime()} : {})})}); setNote(''); setWhen(''); await load(); }}>Save note</button></div>
  </section>;
}
