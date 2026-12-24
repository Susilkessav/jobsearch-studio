import {personHref} from '../../../packages/contracts/src/studio-links.ts';
import {copyMessage, recordMessage, FollowupActions} from './outreach-actions.tsx';
import {ResolveSubmission} from './application-actions.tsx';
import React, {useEffect, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FindBar, Group} from './find.tsx';
import {FoldRow, Section, SettingRow} from './pieces.tsx';
import {groupAnswers, matches as textMatches, profileGroup} from './find-rules.ts';

const when = (t: number) => new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
function useAction(reload: () => Promise<void>) {
  const [busy, setBusy] = useState(''), [msg, setMsg] = useState('');
  const act = (name: string, fn: () => Promise<any>, done?: (d: any) => string) => async () => {
    setBusy(name); setMsg('');
    try { const d = await fn(); if (done) setMsg(done(d)); await reload(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); }
  };
  return {busy, msg, act};
}

// ---- Per-job: messages, contacts, submission, follow-ups
// part: the job page shows the application record under Review & submit, and messages, contacts and
// follow-ups under People & follow-up; anywhere else shows all of it.
// replyFirst: after you submitted, the job page's main button is "Log a reply" (Calm Studio phase 5): the form opens set to a reply.
export function TrackingPanel({jobId, part, replyFirst, messageId}: {jobId: string; part?: 'application' | 'contact'; replyFirst?: boolean; messageId?: string}) {
  const [recovery, setRecovery] = useState('');
  const [s, setS] = useState<any>(null), [draft, setDraft] = useState({channel: 'email', direction: replyFirst ? 'in' : 'out', subject: '', body: '', contactId: ''}), [outreach, setOutreach] = useState('');
  const [contact, setContact] = useState({name: '', email: '', relationship: 'recruiter'});
  const load = async () => setS(await call(`/jobs/${jobId}/tracking`));
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, [jobId]);
  useLive(load, jobId);
  useEffect(() => { if (messageId && s) document.getElementById(`job-message-${messageId}`)?.scrollIntoView({block: 'nearest'}); }, [messageId, !!s]);
  if (!s) return null;
  const submitted = s.events.find((e: any) => e.kind === 'submitted'), legacy = s.events.find((e: any) => e.kind === 'legacy_ledger');
  const dispatch = s.dispatch;
  const delivery = dispatch?.state === 'confirmation_pending' ? 'Confirmation pending' : dispatch ? 'Submission outcome unknown' : 'No submission recorded';
  const status = [...s.events].reverse().find((e: any) => e.kind === 'status');
  const copy = (m: any) => act('copy' + m.id, () => copyMessage(m), () => 'Copied. Mark it sent after you send it.');

  return <div className="resume-panel">
    {part !== 'contact' && <>
    <h3>Application history</h3>
    {!!s.pendingReceiptExports && <p role="status">Your application status is saved. Its receipt file still needs updating; Studio will retry while the server is running.</p>}
    <div className="evidence"><div><strong>{submitted ? `Submitted ${when(submitted.at)}` : delivery}</strong><span>{submitted ? s.submission?.current?.say || (({user_report: 'you reported it', confirmation_page: 'from the confirmation page', email: 'confirmed by email'} as Record<string, string>)[submitted.evidence] || `evidence: ${submitted.evidence}`) : status ? status.status : ''}</span></div>
      {dispatch && <p role="status">{dispatch.reason} {dispatch.url && <a href={dispatch.url} target="_blank" rel="noreferrer">Open employer page ↗</a>}</p>}
      {legacy && !submitted && <blockquote>Old Resume 2 ledger says “{legacy.ledgerStatus}” on {when(Date.parse(legacy.loggedAt))} — unverified (the old ledger logged prepared resumes as applied).</blockquote>}
    </div>
    {s.submission?.earlier.length > 0 && <details><summary>Earlier activity</summary>
      <ol>{s.submission.earlier.map((e: {at: number; say: string}, i: number) =>
        <li key={i}><time dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time> · {e.say}</li>)}</ol>
    </details>}
    {recovery && <p role="status">{recovery}</p>}
    <div className="detail-actions">
      {dispatch?.state === 'outcome_unknown' && <ResolveSubmission jobId={jobId} dispatchId={dispatch.dispatchId} busy={!!busy}
        saved={async () => { setRecovery('Recorded as not submitted.'); await load(); }} failed={setRecovery}/>}
      {!submitted && dispatch?.state !== 'confirmation_pending' && <button className="primary" disabled={!!busy} onClick={act('sub', () => call(`/jobs/${jobId}/submitted`, 'POST', {evidence: 'user_report'}), () => 'Recorded as submitted (your report). Follow-up in 7 business days.')}>{dispatch ? 'I verified it was submitted' : 'I submitted this application'}</button>}
      {submitted && <button className="text-button" disabled={!!busy} onClick={act('undo', () => call(`/jobs/${jobId}/submitted/undo`, 'POST', {}), () => 'Submission removed; its follow-up is cancelled. History keeps a note.')}>Not submitted? Undo</button>}
      {['interviewing', 'rejected', 'withdrawn'].map(st => <button key={st} className="text-button" disabled={!!busy} onClick={act(st, () => call(`/jobs/${jobId}/status`, 'POST', {status: st}), d => `Marked ${st}.${d.cancelledFollowups ? ` ${d.cancelledFollowups} follow-up(s) cancelled.` : ''}`)}>{st[0].toUpperCase() + st.slice(1)}</button>)}
    </div>
    </>}

    {part !== 'application' && <>
    <h3>Messages</h3>
    {messageId && !s.messages.some((m: any) => m.id === messageId) && <p role="status">This message is no longer available.</p>}
    {s.messages.map((m: any) => <div className="evidence" key={m.id} id={`job-message-${m.id}`}><div><strong>{m.direction === 'in' ? '← Reply' : `→ ${m.channel}`}{m.subject ? `: ${m.subject}` : ''}</strong><span>{m.state}{m.sent_at ? ` · ${when(m.sent_at)}` : ''}</span></div>
      {m.contact_id && <a href={personHref(m.contact_id, m.id)}>Open conversation</a>}
      <blockquote>{m.body}</blockquote>
      {m.direction === 'out' && <div className="detail-actions">
        {['draft', 'copied'].includes(m.state) && <><button className="secondary" disabled={!!busy} onClick={copy(m)}>Copy</button><button className="secondary" disabled={!!busy} onClick={act('sent' + m.id, () => recordMessage(m.id, 'sent'), () => 'Marked sent. Follow-up in 5 business days unless they reply.')}>Mark sent</button></>}
        {m.state === 'sent' && <button className="text-button" disabled={!!busy} onClick={act('b' + m.id, () => recordMessage(m.id, 'bounced'), () => 'Marked bounced; follow-ups to that contact cancelled.')}>Bounced</button>}
      </div>}
    </div>)}
    {s.outreachFiles.length > 0 && <div className="detail-actions">
      <select aria-label="Resume 2 outreach file" value={outreach} onChange={e => setOutreach(e.target.value)}><option value="">Import outreach draft (data/outreach)…</option>{s.outreachFiles.map((f: string) => <option key={f}>{f}</option>)}</select>
      <button className="secondary" disabled={!outreach || !!busy} onClick={act('o', () => call(`/jobs/${jobId}/outreach/import`, 'POST', {file: outreach}), d => d.check.ok ? `Imported ${d.messages.length} draft(s); outreach_check passed.` : `Imported ${d.messages.length} draft(s). outreach_check: ${d.check.fails.join(' | ')}`)}>Import drafts</button>
    </div>}
    <details id={`log-reply-${jobId}`} open={replyFirst || undefined}><summary>Write a message or log a reply</summary>
      <div className="form-grid">
        <select aria-label="Direction" value={draft.direction} onChange={e => setDraft({...draft, direction: e.target.value})}><option value="out">Draft to send</option><option value="in">Reply I received</option></select>
        <select aria-label="Channel" value={draft.channel} onChange={e => setDraft({...draft, channel: e.target.value})}><option value="email">Email</option><option value="linkedin">LinkedIn</option><option value="other">Other</option></select>
        {!!s.contacts.length && <label>Contact<select value={draft.contactId} onChange={e => setDraft({...draft, contactId: e.target.value})}>
          <option value="">Job history only</option>{s.contacts.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>}
        <input aria-label="Subject" placeholder="Subject (optional)" value={draft.subject} onChange={e => setDraft({...draft, subject: e.target.value})}/>
        <textarea aria-label="Message" placeholder="Message" rows={5} value={draft.body} onChange={e => setDraft({...draft, body: e.target.value})}/>
        <button className="secondary" disabled={!draft.body.trim() || !!busy} onClick={act('m', async () => { const d = await call(`/jobs/${jobId}/messages`, 'POST', {...draft, contactId: draft.contactId || undefined, subject: draft.subject || undefined}); setDraft({...draft, subject: '', body: ''}); return d; }, d => d.cancelledFollowups ? `Reply logged; ${d.cancelledFollowups} follow-up(s) cancelled and a reply task added.` : draft.direction === 'in' ? 'Reply logged; reply task added.' : 'Draft saved.')}>Save</button>
      </div>
    </details>

    <h3>People</h3>
    {s.contacts.map((c: any) => <p className="provenance" key={c.id}><a href={personHref(c.id)}>{c.name}</a>{c.role ? ` · ${c.role}` : ''} · {c.relationship}{c.email ? ` · ${c.email}` : ''}</p>)}
    <details><summary>Add a contact</summary><div className="form-grid">
      <input aria-label="Contact name" placeholder="Name" value={contact.name} onChange={e => setContact({...contact, name: e.target.value})}/>
      <input aria-label="Contact email" placeholder="Email (only if known)" value={contact.email} onChange={e => setContact({...contact, email: e.target.value})}/>
      <select aria-label="Relationship" value={contact.relationship} onChange={e => setContact({...contact, relationship: e.target.value})}>{['recruiter', 'hiring_manager', 'referral', 'known', 'public', 'unverified'].map(r => <option key={r}>{r}</option>)}</select>
      <button className="secondary" disabled={!contact.name.trim() || !!busy} onClick={act('c', async () => { await call(`/jobs/${jobId}/contacts`, 'POST', {name: contact.name, relationship: contact.relationship, ...(contact.email ? {email: contact.email} : {})}); setContact({name: '', email: '', relationship: 'recruiter'}); })}>Add</button>
    </div></details>

    <h3>Follow-ups</h3>
    {s.followups.length === 0 && <p className="provenance">None scheduled.</p>}
    {s.followups.map((f: any) => <p className="provenance" key={f.id}>{f.state === 'pending' ? `Due ${when(f.due_at)}` : `${f.state} (${f.closed_reason})`} · {f.note} <FollowupActions followup={f} busy={!!busy} run={act}/></p>)}
    </>}
    {msg && <p role="status" className="provenance">{msg}</p>}
  </div>;
}

// Mac notifications when something new needs you (notify.ts): one summary every 5 minutes at most, never repeated.
export function NotifySwitch() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { void call('/notifications').then(d => setOn(d.on)).catch(() => null); }, []);
  if (on === null) return null;
  return <SettingRow name="Notifications"><label><input type="checkbox" checked={on} onChange={e => void call('/notifications', 'PUT', {on: e.target.checked}).then(d => setOn(d.on))}/> Mac notification when a reply, a follow-up or an application needs you</label></SettingRow>;
}


// "Complete your profile": the profile.json values forms ask for most. Saved into the KB (resume/kb/profile.json);
// sensitive ones (preferences, EEO) are offered for your OK on each form, never filled unseen.
function ProfileBlanks() {
  const [fields, setFields] = useState<any[] | null>(null), [edit, setEdit] = useState<Record<string, string>>({});
  const load = async () => setFields((await call('/profile/blanks')).fields);
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  if (!fields) return null;
  const open = fields.filter(f => f.value === null).length;
  // Grouped by what they're about, with one Save for everything you changed (it was one Save per field).
  const changed = fields.filter(f => edit[f.path] !== undefined && edit[f.path] !== (f.value ?? ''));
  const field = (f: any) => { const v = edit[f.path] ?? f.value ?? '', set = (x: string) => setEdit(e => ({...e, [f.path]: x}));
    return <label key={f.path}><span>{f.label}{f.value === null && <em> · blank</em>}</span>
      {f.options ? <select aria-label={f.label} value={v} onChange={e => set(e.target.value)}><option value="">—</option>{f.options.map((o: string) => <option key={o}>{o}</option>)}</select>
        : <input aria-label={f.label} value={v} placeholder={f.path.startsWith('eeo.') ? 'e.g. Decline to self-identify' : ''} onChange={e => set(e.target.value)}/>}</label>; };
  const groups = new Map<string, any[]>(); for (const f of fields) groups.set(profileGroup(f.path), [...(groups.get(profileGroup(f.path)) || []), f]);
  const save = act('profile', async () => {
    for (const f of changed) await call('/profile/blanks', 'PUT', {path: f.path, value: edit[f.path] || null, baseValue: f.value ?? null});
    setEdit({});
  }, () => `Saved ${changed.length} ${changed.length === 1 ? 'field' : 'fields'}.`);
  return <FoldRow label="Your profile" title="Your profile" say={`${fields.length} answers forms ask for most · ${open ? `${open} blank` : 'all set'}${changed.length ? ` · ${changed.length} not saved yet` : ''}`}>
    <p>Forms ask these often. What you save here goes into your facts; preferences and EEO answers are still shown for your OK on each form.</p>
    {[...groups].map(([name, list]) => name === 'Demographics (EEO)'
      ? <details key={name} className="profile-group"><summary>{name} · {list.length} answers, shown for your OK on each form</summary><div className="profile-fields">{list.map(field)}</div></details>
      : <fieldset key={name} className="profile-group"><legend>{name}</legend><div className="profile-fields">{list.map(field)}</div></fieldset>)}
    {changed.length > 0 && <div className="save-bar" role="region" aria-label="Unsaved profile changes"><span>You changed {changed.length} {changed.length === 1 ? 'field' : 'fields'}</span>
      <span><button className="text-button" disabled={!!busy} onClick={() => setEdit({})}>Discard</button> <button className="primary" disabled={!!busy} onClick={save}>Save profile</button></span></div>}
    {msg && <p role="status">{msg}</p>}
  </FoldRow>;
}

// Learn from my edits: while on, the side panel saves what you change on application pages (on their own Save and
// Continue / Next / Review / Submit). Each learned edit can be undone, which puts back the answer it replaced.
function LearnedEdits({changed}: {changed: () => Promise<void>}) {
  const [d, setD] = useState<any>(null);
  const load = async () => { setD(await call('/learn-edits')); await changed(); };
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void call('/learn-edits').then(setD); }, []);
  if (!d) return null;
  const live = d.recent.filter((e: any) => !e.undone_at);
  return <FoldRow label="Learn from my edits" title="Learn from my edits" say={`${d.until ? `On until ${new Date(d.until).toLocaleDateString()}` : 'Off'}${live.length ? ` · ${live.length} learned` : ''}`}>
    <p>While on, the Chrome side panel saves what you change on an application page after Fill, when you press the page's own Save and Continue, Next, Review or Submit. Sensitive, demographic, per-job and written answers are never learned, nor your job entries.</p>
    <p><button className="text-button" disabled={!!busy} onClick={act('on', () => call('/learn-edits', 'PUT', {days: 7}), () => 'On for the next 7 days.')}>{d.until ? 'Keep on 7 more days' : 'Turn on for 7 days'}</button>
      {d.until && <> · <button className="text-button" disabled={!!busy} onClick={act('off', () => call('/learn-edits', 'PUT', {days: 0}), () => 'Stopped. Nothing more is learned.')}>Stop</button></>}</p>
    {msg && <p role="status">{msg}</p>}
    {live.map((e: any) => <div className="evidence" key={e.id}><div><strong>{e.question_text}</strong><span>{e.old_value == null ? 'new answer' : <>replaced “{e.old_value}”</>} · {new Date(e.created_at).toLocaleString()} · <button className="text-button" disabled={!!busy} onClick={act('undo' + e.id, () => call(`/learn-edits/${e.id}/undo`, 'POST', {}), () => e.old_value == null ? `Removed “${e.question_text}”.` : `Put back “${e.old_value}”.`)}>Undo</button></span></div><blockquote>{e.new_value}</blockquote></div>)}
  </FoldRow>;
}

// ---- Answer library view
export function Answers() {
  const [list, setList] = useState<any[] | null>(null), [form, setForm] = useState({question: '', answer: '',baseAnswer:null as string|null});
  const load = async () => setList((await call('/answers')).answers);
  const {busy, msg, act} = useAction(load);
  const [token, setToken] = useState(''), [q, setQ] = useState('');
  useEffect(() => { void load(); void call('/extension/token').then(d => setToken(d.token)); }, []);
  const shown = (list || []).filter(a => textMatches(`${a.question_text} ${a.answer_text}`, q));
  // Edit fills the form above the list, so it opens it and scrolls there.
  const editAnswer = (a: any) => { setForm({question: a.question_text, answer: a.answer_text, baseAnswer: a.answer_text}); document.getElementById('answer-form')?.closest('details')?.setAttribute('open', ''); document.getElementById('answer-form')?.scrollIntoView({behavior: 'smooth', block: 'center'}); };
  const one = (a: any) => <div className="evidence" key={a.id}><div><strong>{a.question_text}</strong><span>{a.confirmed ? 'confirmed' : <>{a.source === 'facts' ? 'proposed from your resume' : 'unconfirmed'} · <button className="text-button" disabled={!!busy} onClick={act('ok' + a.id, () => call('/answers', 'PUT', {question: a.question_text, answer: a.answer_text, confirmed: true,baseAnswer:a.answer_text}), () => `Confirmed “${a.question_text}”.`)}>Confirm</button></>} · <button className="text-button" onClick={() => editAnswer(a)}>Edit</button> <button className="text-button" disabled={!!busy} onClick={act('del' + a.id, () => call(`/answers/${encodeURIComponent(a.question_key)}`, 'DELETE'))}>Delete</button></span></div><blockquote>{a.answer_text}</blockquote>{a.conflict && <p role="alert" className="needs_you">Check this: {a.conflict} Edit or delete it, or it is reused on the next form.</p>}</div>;
  return <><Section title="What forms ask">
    <ProfileBlanks/>
    <LearnedEdits changed={load}/>
    <FoldRow label="Chrome extension setup" title="Chrome extension setup" say="Load it into Chrome once, and the token it needs">
      <p>Chrome → <code>chrome://extensions</code> → Developer mode → Load unpacked → pick the <code>extension</code> folder inside this Studio folder. Click its toolbar icon, then paste this token:</p>
      <p><code>{token}</code> <button className="text-button" onClick={() => void navigator.clipboard.writeText(token)}>Copy</button></p>
      <p>Form labels map to answers by their wording: save “First Name”, “Last Name”, “Email”, “Phone”, “LinkedIn Profile” and any questions you want reused, worded as the form asks.</p>
    </FoldRow></Section>
    <Section title={`Saved answers${list ? ` · ${list.length}` : ''}`} say="Reusable answers for application forms. Only confirmed answers will be autofilled. Sensitive questions (authorization, demographics) are never guessed: add them here only if you want them reused.">
    <FoldRow label="Add an answer" title="Add an answer" say={form.question || 'A question as the form asks it, and your answer'}><div className="form-grid" id="answer-form">
      <input aria-label="Question" placeholder="Question, as the form asks it" value={form.question} onChange={e => setForm({...form, question: e.target.value})}/>
      <textarea aria-label="Answer" placeholder="Your answer" rows={3} value={form.answer} onChange={e => setForm({...form, answer: e.target.value})}/>
      <button className="primary" disabled={!form.question.trim() || !form.answer.trim() || !!busy} onClick={act('save', async () => { await call('/answers', 'PUT', {...form, confirmed: true}); setForm({question: '', answer: '',baseAnswer:null}); }, () => 'Saved.')}>Save answer</button>
    </div></FoldRow>
    {msg && <p role="status" className="provenance">{msg}</p>}
    <FindBar label="Find a saved answer" value={q} onChange={setQ} shown={shown.length} total={list?.length}/>
    {/* By topic: questions worded differently that you answered the same way share one row; anything
        unconfirmed or in conflict is first, open. */}
    {groupAnswers(shown).map(g => <Group key={g.topic} title={g.topic} sub={`${g.count} saved`} open={g.topic === 'Check these'} searching={!!q.trim()} cap={6}
      rows={g.rows.map(same => same.length === 1 ? one(same[0]) : <div className="evidence answer-merged" key={same[0].id}>
        <div><strong>{same[0].answer_text}</strong><span>Used for {same.length} wordings</span></div>
        <details><summary>See the wordings</summary>{same.map(one)}</details></div>)}/>)}
  </Section></>;
}
