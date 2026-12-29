// Today (docs/DASHBOARD-CLEANUP.md phase 4). One card says what needs you and starts it, five next steps of
// different kinds, everything else as one line, and the numbers at the side. Before, every kind of work was a list of its
// own here and the page was 4,700 pixels tall. #today/<step> is one kind of work, one item at a time; its whole list is
// folded under it, so nothing you could do from a list is gone. Which jobs, their stage and next step come from the server.
import type {Does} from './button-moves.ts';
import React, {useEffect, useState} from 'react';
import {jobPersonHref, personHref} from '../../../packages/contracts/src/studio-links.ts';
import {WorkingTag} from './activity.tsx';
import {call} from './call.ts';
import {CountsRow, useCounts} from './counts.tsx';
import {FlipCards} from './flip.tsx';
import {LaneList} from './lanes.tsx';
import {useLive} from './live.ts';
import {AnswerSweep, Needs} from './needs.tsx';
import {todayRows, type TodayRow} from './next-step.ts';
import {OddsMeter, useWeek} from './odds.tsx';
import {known, WhatToKnow} from './know.tsx';
import {BETA} from './beta.ts';
import {useAction} from './outreach.tsx';
import {FollowupActions} from './outreach-actions.tsx';
import {YourImports} from './own-imports.tsx';
import {Columns, OneAtATime, PageTabs, Row, Section} from './pieces.tsx';
import {type Goal} from './rings.tsx';
import {Stage} from './stage.tsx';
import {MorningSample} from './samples.tsx';
import {DailyRow} from './flow.tsx';
import {tone} from './tones.ts';

const when = (t: number) => new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Item = {key: string; jobId?: string; mark: string; title: string; href: string; say: React.ReactNode; tag?: React.ReactNode; more?: React.ReactNode; actions?: React.ReactNode};
// stage: the part of a job's way this kind belongs to, for its colour (tones.ts).
type Kind = {key: string; stage: string; name: string; unit: [string, string]; verb: string; items: Item[]; quiet?: boolean};

// What each kind of email suggests, and the button that says yes. Studio never records one of these by itself.
const SUGGEST: Record<string, [string, string]> = {rejection: ['looks like a rejection', 'Mark Rejected'], interview: ['looks like an interview invitation', 'Mark Interviewing'], assessment: ['looks like an assessment invitation', 'Mark Interviewing'],
  offer: ['looks offer-related: read it before deciding', 'Mark Offer'], reply: ['a person replied', 'Yes, stop follow-ups']};
const jobName = (j: any) => j ? `${j.company} · ${j.title}` : 'an application';

// Five to do next: the first of each kind, then the second of each, so 97 forms to submit don't hide one reply.
export function nextFive<T>(kinds: {items: T[]}[], n = 5): {kind: number; item: T}[] {
  const out: {kind: number; item: T}[] = [];
  for (let i = 0; out.length < n && kinds.some(k => k.items.length > i); i++)
    kinds.forEach((k, kind) => { if (k.items[i] && out.length < n) out.push({kind, item: k.items[i]}); });
  return out;
}

// The last Today shown, so returning to it shows it at once while it reloads.
let last: any = null;
export function Today({part = ''}: {part?: string}) {
  const [d, setD] = useState<any>(last), counts = useCounts(), week = useWeek();
  const load = async () => {
    const get = (path: string) => call(path).catch(() => null);
    const put = (more: any) => { last = {people: [], ...last, ...more}; if (last.t) setD(last); };
    // The page shows with its main list; the slower ones fill in as they come.
    for (const [key, path] of [['mail', '/mail-receipts'], ['needs', '/needs'], ['prepared', '/prepare/latest'], ['startups', '/startups/summary'], ['review', '/review']])
      void get(path).then(r => { if (r) put({[key]: r}); });
    void get('/people').then(r => { if (r) put({people: r.people}); });
    put({t: await call('/today')});
  };
  const {busy, msg, act} = useAction(load);
  // The Deck's count once: jobs are picked on another page, so it can't change while this one is open.
  const [deck, setDeck] = useState<any>(null), [setup, setSetup] = useState<any>(null);
  useEffect(() => { void load().catch(() => {}); void call('/deck/progress').then(setDeck).catch(() => {}); if (BETA) void Promise.all([call('/setup'), import('./setup.tsx')]).then(([d, m]) => setSetup(m.nextStep(d))).catch(() => {}); }, []);
  useLive(load, undefined, 3000);
  if (!d) return <div className="empty"><span className="spinner"/>Loading today…</div>;
  const {t, mail, startups} = d, off = !!busy;
  const button = (label: string, key: string, run: () => Promise<any>, done?: (r: any) => string, primary = false, does?: Does) =>
    <button key={key} data-do={does || (primary ? 'go' : undefined)} className={primary ? 'primary' : 'secondary'} disabled={off} onClick={act(key, run, done)}>{label}</button>;

  // ---- Each kind of work, as items
  const rows = todayRows(t, d.needs, d.prepared, d.review), toStart = rows.filter(r => r.status === 'To start').length;
  // Snooze 3 days or dismiss one item (it comes back only if a different need appears for the job).
  const hide = (r: TodayRow) => r.hide && <>
    {button('Snooze 3 days', 'z' + r.jobId, () => call('/today/hide', 'POST', {key: `${r.hide}:${r.jobId}`, days: 3}), () => 'Snoozed for 3 days.', false, 'snooze')}
    {button('Dismiss', 'x' + r.jobId, () => call('/today/hide', 'POST', {key: `${r.hide}:${r.jobId}`}), () => 'Dismissed.', false, 'dismiss')}</>;
  const apps = (group: TodayRow['group'], stage: string): Item[] => {
    // One role once, as Pipeline counts it, however many postings carry it.
    const roles = new Map<string, TodayRow[]>();
    for (const r of rows.filter(r => r.group === group)) { const k = `${r.company}|${r.title}`.toLowerCase(); roles.set(k, [...roles.get(k) || [], r]); }
    return [...roles.values()].map(([r, ...same]) => ({key: r.jobId, jobId: r.jobId, mark: r.company, title: `${r.company} · ${r.title}`, href: `#application/${r.jobId}/${r.section}`,
      say: <>{r.step}{same.length > 0 && <> · also at {same.map((s, i) => <a key={s.jobId} href={`#application/${s.jobId}/${s.section}`}>{i ? ', ' : ''}{same.length > 1 ? `posting ${i + 2}` : 'another posting'}</a>)}</>}</>,
      tag: <><span className={`pill ${tone(stage)}`}>{r.stageLabel || r.status}</span> <WorkingTag jobId={r.jobId}/></>, actions: hide(r)}));
  };
  const emails: Item[] = (mail?.rows || []).filter((r: any) => ['ask', 'notice', 'shadow', 'suggest'].includes(r.state)).map((r: any) => {
    const [looks, yes] = SUGGEST[r.suggest] || ['', 'Yes'], job = r.jobs[0];
    const suggest = (answer: string, label: string, jobId?: string, first = false) => button(label, 'g' + r.message_id + answer + (jobId || ''),
      () => call(`/mail-receipts/${r.message_id}/suggestion`, 'POST', jobId ? {answer, jobId} : {answer}), () => answer === 'yes' ? 'Updated from the email.' : 'Noted.', first);
    const answer = (jobId: string | null, label: string, first = false) => button(label, 'm' + r.message_id + label,
      () => call(`/mail-receipts/${r.message_id}/answer`, 'POST', {jobId}), () => jobId ? 'Recorded as submitted from the email.' : 'Noted: not a confirmation.', first);
    const [say, actions] = r.state === 'suggest' ? r.job_id
        ? [`${jobName(job)}: ${looks}`, <>{suggest('yes', yes, undefined, true)}{suggest('no', 'No')}{suggest('not_this_job', 'Not this job')}</>]
        : [`${looks}, but ${r.reason}`, <>{r.jobs.map((j: any) => suggest('yes', `${yes}: ${j.title}`, j.id))}{suggest('no', 'No')}{suggest('not_this_job', 'None of these')}</>]
      : r.state === 'shadow' ? [`Would record: ${jobName(job)}`, <>{answer(job?.id, 'Right, record it', true)}{answer(null, 'Wrong')}</>]
      : r.state === 'notice' && !job ? [`Looks like ${r.kind === 'interview' ? 'an interview' : r.kind === 'offer' ? 'an offer' : 'a test'}, but it fits none of your applications in Studio. Read it in Gmail.`, answer(null, 'Got it', true)]
      : r.state === 'notice' ? [`${job?.company} says this application isn't finished. Finish it on their site.`, answer(null, 'Got it', true)]
      : [`Not sure: ${r.reason}.`, <>{r.jobs.map((j: any) => answer(j.id, `It's ${jobName(j)}`))}{answer(null, 'Not a confirmation')}</>];
    const from = r.from_addr.replace(/<.*>/, '').replace(/"/g, '').trim() || r.from_addr;
    return {key: r.message_id, mark: from, title: `“${r.subject}”`, href: '#today/emails', say, tag: <span className="provenance">{from} · {when(r.received_at)}</span>,
      more: r.excerpt && <blockquote className="mail-text">{r.excerpt.replace(/\s+/g, ' ').trim()}</blockquote>, actions};
  });
  const quiet = new Map<string, number>((d.review?.stalled || []).map((x: any) => [x.jobId, x.days]));
  const kinds: Kind[] = [
    {key: 'check', stage: 'needs', name: 'Did it go through?', unit: ['submission to check', 'submissions to check'], verb: 'Check', items: apps('Check it went out', 'needs')},
    {key: 'replies', stage: 'people', name: 'Replies', unit: ['reply', 'replies'], verb: 'Reply', items: d.people.filter((p: any) => /^They replied/.test(p.next)).map((p: any) => ({key: p.id, mark: p.company, title: `${p.name} · ${p.company}`, href: personHref(p.id),
      say: [...p.messages].reverse().find((m: any) => m.direction === 'in')?.body?.slice(0, 160) || 'They replied'}))},
    {key: 'emails', stage: 'people', name: 'Emails', unit: ['email', 'emails'], verb: 'Read', items: emails},
    {key: 'submit', stage: 'ready', name: 'Submit', unit: ['to submit', 'to submit'], verb: 'Open', items: apps('Submit or look it over', 'ready')},
    {key: 'questions', stage: 'needs', name: 'Questions', unit: ['with questions', 'with questions'], verb: 'Answer', items: apps('Answer questions', 'needs')},
    {key: 'resumes', stage: 'resume', name: 'Resumes', unit: ['resume', 'resumes'], verb: 'Review', items: apps('Approve a resume', 'resume')},
    {key: 'finish', stage: 'yourself', name: 'Finish', unit: ['to finish', 'to finish'], verb: 'Open', items: apps('Finish on the employer page', 'yourself')},
    {key: 'followups', stage: 'people', name: 'Follow-ups', unit: ['follow-up', 'follow-ups'], verb: 'Write', items: t.followups.map((f: any) => {
      const talk = f.contact_id ? personHref(f.contact_id, f.message_id || undefined) : f.job_id && f.message_id ? jobPersonHref(f.job_id, f.message_id) : f.contact_company ? `#people/${encodeURIComponent(f.contact_company)}` : '#people';
      return {key: f.id, jobId: f.job_id || undefined, mark: f.company || f.contact_company || '?', title: [f.company || f.contact_company, f.job_id ? f.title : f.contact_name].filter(Boolean).join(' · ') || 'Open People', href: talk,
        say: `${f.kind === 'reply' ? 'Reply needed' : `Due ${when(f.due_at)}`}${quiet.get(f.job_id) ? ` · no answer in ${quiet.get(f.job_id)} days` : ''} · ${f.note}`,
        actions: <>{f.job_id && <a href={`#application/${f.job_id}`}>Open the job</a>}<FollowupActions followup={f} busy={off} run={act}/></>}; })},
    // Suggestions and Studio's own work: a step of their own, but not among what needs you.
    {key: 'quiet', stage: 'people', name: 'No answer yet', unit: ['with no answer', 'with no answer'], verb: 'Open', items: apps('Reach out or follow up', 'people'), quiet: true},
    {key: 'working', stage: 'preparing', name: 'Studio is working', unit: ['being prepared', 'being prepared'], verb: 'Open', items: apps('Studio is working', 'preparing'), quiet: true}];
  const yours = kinds.filter(k => !k.quiet && k.items.length), five = nextFive(yours);
  const ofKind = (key: string) => kinds.find(k => k.key === key)!;
  const scan = button('Check now', 'scan', () => call('/mail-receipts/scan', 'POST', {}), r => r.error ? r.error : `Checked ${plural(r.scanned, 'email')}.`);

  const step = kinds.find(k => k.key === part);
  if (step) {
    const at = kinds.indexOf(step), next = kinds.slice(at + 1).find(k => k.items.length && !k.quiet);
    return <>
      <PageTabs label="Today, one kind of work at a time" tabs={[{key: '', name: 'Overview', current: false, open: () => { location.hash = 'today'; }},
        ...kinds.filter(k => k.items.length || k === step || k.key === 'emails' && mail).map(k => ({key: k.key, name: k.name, count: k.items.length, current: k === step, open: () => { location.hash = `today/${k.key}`; }}))]}/>
      {msg && <p role="status" className="banner notice">{msg}</p>}
      {step.key === 'emails' && mail && <EmailMode mail={mail} busy={off} act={act} scan={scan}/>}
      {step.key === 'questions' ? <><p className="sect-say">{plural(step.items.length, 'application')} wait{step.items.length === 1 ? 's' : ''} only for answers. Any others below also need something else, so they count under that.</p><AnswerSweep/><Needs/>{!d.needs?.questions?.length && <OneItem key="questions" kind={step}/>}</>
        : step.key === 'resumes' ? <><FlipCards start/><p><a href="#applications/resume">See each PDF, or approve in bulk, in Pipeline</a></p></>
        : <OneItem key={step.key} kind={step}/>}
      {step.key === 'followups' && t.upcoming > 0 && <p className="sect-say">{t.upcoming} later: each one shows here on its day. <a href="#people">See them in People</a></p>}
      {next && <p><a className="secondary next-kind" href={`#today/${next.key}`}>Next: {next.name} ({next.items.length}) →</a></p>}
      {step.items.length > 0 && <details className="fold step-list"><summary>All {step.items.length} as a list</summary>
        {step.items.map(x => <Row key={x.key} jobId={x.jobId} title={<a href={x.href}>{x.title}</a>} say={<>{x.tag} {x.say}</>}>{x.actions}</Row>)}</details>}
    </>;
  }

  // ---- The page
  const state = counts?.state, twice = (mail?.rows || []).filter((r: any) => r.state === 'duplicate'), sourced = t.plan?.sourced || [], done = t.plan?.done;
  // Settle each (phase 5): after checking the employer's records, one application or two.
  const settle = (r: any, answer: 'once' | 'twice', label: string) => button(label, `settle${answer}${r.job_id}`, () => Promise.all(twice.filter((x: any) => x.job_id === r.job_id)
    .map((x: any) => call(`/mail-receipts/${x.message_id}/settle`, 'POST', {answer}))), () => answer === 'once' ? 'Noted: one application.' : 'Noted: two applications went in.');
  const goals: Goal[] = t.plan && done ? [{key: 'apply', label: 'Applications', done: done.submitted, goal: t.plan.applyADay, href: '#applications/ready'},
    {key: 'reach', label: 'Messages', done: done.sent, goal: t.plan.outreachADay, href: '#people'},
    ...(deck ? [{key: 'pick' as const, label: 'Jobs picked', done: deck.appliedToday, goal: deck.goal, href: '#deck'}] : [])] : [];
  const facts = {insights: week?.insights, counts, week: d.review?.week, setup};
  const see = (href: string, label = 'See') => <a className="row-go" href={href}>{label}</a>;
  return <>
    {t.healthNotice && <p role="alert" className="banner error">{t.healthNotice} <a href="#settings">Settings → System</a></p>}
    {t.apifyNotice && <p role="alert" className="banner error">{t.apifyNotice} <a href="#sources">Settings → Sources</a></p>}
    {t.releaseNotice && <p role="alert" className="banner error">{t.releaseNotice} <a href="#rules">Settings → Auto-apply → Site health</a></p>}
    {t.modelNotice && <p role="alert" className="banner notice">{t.modelNotice} <a href="#settings">Settings → AI models</a></p>}
    {mail?.error && <p role="alert" className="banner error">{mail.error}</p>}
    {msg && <p role="status" className="banner notice">{msg}</p>}
    <Stage goals={goals} waiting={yours.length > 0} href={yours[0] ? `#today/${yours[0].key}` : '#inbox'}>
      {state && <p className={`start-state ${state.tone}`}><b>{state.tone === 'stopped' ? 'Stopped' : state.tone === 'paused' ? 'Partly paused' : 'Running'}</b> {state.say}
        {state.next.href === '#rules' && <> <a href="#rules">{state.next.say} in Settings → Auto-apply</a></>}</p>}</Stage>
    <Columns side={<><OddsMeter week={week} held={t.plan?.heldByLimit} said={known(facts).some(k => k.key === 'answers')}/><CountsRow/></>}>
      {/* Sent twice: a second confirmation email for a role already submitted. Studio stops a second Fill now, so
          this is for checking with the employer. It stays at the top until settled. */}
      {twice.length > 0 && <div role="alert" aria-label="Possibly sent twice"><Section title="Possibly sent twice" say="A second confirmation email came for each of these. Check the employer's records, then say which.">
        {[...new Map<string, any>(twice.map((r: any) => [r.job_id, r])).values()].map(r => <Row key={r.job_id} title={<a href={`#application/${r.job_id}/tracking`}>{r.jobs[0] ? jobName(r.jobs[0]) : r.subject}</a>}
          say={`${twice.filter((x: any) => x.job_id === r.job_id).length + 1} confirmations`}>{settle(r, 'once', 'One application')}{settle(r, 'twice', 'Two went in')}</Row>)}</Section></div>}
      <WhatToKnow {...facts}/>
      {five.length > 0 && <Section title="Next steps">{five.map(({kind, item: x}) =>
        <Row key={yours[kind].key + x.key} jobId={x.jobId} mark={x.mark} tone={tone(yours[kind].stage)} title={<a href={x.href}>{x.title}</a>} say={x.say}>{see(x.href, yours[kind].verb)}</Row>)}</Section>}
      <Section title="Also today">
        <MorningSample/>
        <DailyRow/>
        {startups && <Row title={`Startups: ${startups.done} of ${startups.perDay} worked today`} say={[startups.followups && `${plural(startups.followups, 'follow-up')} due`, startups.streak && `${startups.streak}-day streak`].filter(Boolean).join(' · ') || 'Someone to write to and a draft for each'}>{see('#startups')}</Row>}
        <YourImports/>
        <LaneList/>
        {toStart > 0 && <Row title={`${toStart} of your ${counts?.toDecide ?? '…'} jobs to decide are ones the fit check likes`} say="Nothing is started until you pick one">{see('#inbox', 'Pick')}</Row>}
        {sourced.map((c: any) => <Row key={c.company} title={`Reach out: ${c.name} · ${c.company}`} say={c.reason}>
          {c.sourceUrl && <a href={c.sourceUrl} target="_blank" rel="noreferrer">Source post</a>}{see(c.href, 'Open outreach')}</Row>)}
        {t.unsent.length > 0 && <Row title={`${plural(t.unsent.length, 'message draft')} not sent`}>{see('#people')}</Row>}
        {ofKind('quiet').items.length > 0 && <Row title={`${plural(ofKind('quiet').items.length, 'application')} with no answer in two weeks`} say="Follow up once with someone there, or let it go">{see('#today/quiet')}</Row>}
        {t.quietChecks > 0 && <Row title={`${plural(t.quietChecks, 'application')} to look over once a week`} say="Studio closes these on a reply, a rejection or a closed posting">
          {button('Looked over', 'looked', () => call('/followups/looked-over', 'POST', {}), r => `Marked ${r.closed} looked over.`)}{see('#applications/submitted')}</Row>}
        {ofKind('working').items.length > 0 && <Row title={`Studio is preparing ${plural(ofKind('working').items.length, 'application')}`}>{see('#today/working')}</Row>}
        {mail && !emails.length && <Row title="No emails to check" say={mail.lastScan ? `Checked ${new Date(mail.lastScan).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'})}` : 'Not checked yet'}>{scan}{see('#today/emails')}</Row>}
        {t.trustSuggest?.length > 0 && <Row title={`${t.trustSuggest.map((s: any) => `${s.site} (${s.clean} clean submissions)`).join(', ')} earned automatic submission`} say="Nothing changes until you decide">{see('#rules', 'Decide')}</Row>}
      </Section>
    </Columns>
  </>;
}

// One item of a kind, its choices, and Later. After you act on one it leaves the list and the next takes its place.
function OneItem({kind}: {kind: Kind}) {
  const [at, setAt] = useState(0), n = kind.items.length, i = Math.min(at, n - 1), x = kind.items[i];
  if (!x) return <p role="status">Nothing left here.</p>;
  return <OneAtATime label={kind.name} page={x.key} at={i + 1} total={n} about={<>{x.tag && <div>{x.tag}</div>}<h2>{x.title}</h2><p>{x.say}</p></>} actions={<>
    {x.href !== `#today/${kind.key}` && <a className="primary" data-do="go" href={x.href}>{kind.verb}</a>}{x.actions}
    <button className="secondary" data-do="later" disabled={n < 2} onClick={() => setAt((i + 1) % n)}>Later</button></>}>{x.more}</OneAtATime>;
}

function EmailMode({mail, busy, act, scan}: {mail: any; busy: boolean; act: ReturnType<typeof useAction>['act']; scan: React.ReactNode}) {
  const acc = Object.entries(mail.accuracy || {}).map(([k, c]: [string, any]) => `${k} ${c.right}/${c.right + c.wrong}`).join(' · ');
  return <div className="email-mode"><p>{mail.mode === 'shadow' ? 'Trial mode: nothing is recorded on its own.' : 'On: clear confirmations are recorded; unsure ones ask you.'}
    {' '}{plural(mail.open, 'open application')}{mail.lastScan ? ` · checked ${new Date(mail.lastScan).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'})}` : ''}{acc && ` · read right so far (your answers): ${acc}`}</p>
    {mail.mode === 'shadow' && <button className="secondary" disabled={busy} onClick={act('mode', () => call('/mail-receipts/mode', 'PUT', {mode: 'on'}), () => 'Email receipts are on: clear confirmations are recorded; unsure ones still ask you.')}>Turn on</button>}{scan}</div>;
}
