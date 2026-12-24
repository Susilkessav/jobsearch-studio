import React, {useEffect, useState} from 'react';
import {ResumeMatch} from './requirements.tsx';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {ManualResume} from './resume-approval.tsx';
import {prepareApplication, preparationMessage} from './prepare.tsx';
import {Preview} from './preview.tsx';
import {Choice, SettingRow} from './pieces.tsx';

const when = (t: number) => { const d = new Date(t), time = d.toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'});
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}, ${time}`; };
// Where a job's resume stands and since when: the one wording for it, used on the job page and its checklist.
export function resumeStatus(s: any) {
  if (s.draftTask?.state === 'running') return 'Being written now…';
  if (s.draftTask?.state === 'queued') return 'Waiting to be written…';
  if (s.linked) return `Approved ${when(s.linked.approved_at)}`;
  if (s.draftMissing) return 'Draft files are no longer available';
  if (!s.drafted) return s.draftTask?.state === 'failed' ? 'The draft failed' : 'Not prepared';
  const edited = s.edited && s.edited.at > s.drafted.at, cur = edited ? s.edited : s.drafted;
  return `${edited ? 'Rebuilt after your edit' : 'Drafted'} ${when(cur.at)} · ${cur.ok ? 'every check passes' : `${cur.fails.length} check(s) fail`} · not approved yet`;
}

// The three ways a resume can be drafted (resume/generate.js reads the mode). Every one keeps the fact check.
export const MODES: Record<string, [string, string]> = {
  truthful: ['Truthful', 'Bullets exactly as your facts word them: no rewording.'],
  balanced: ['Balanced', "The lead job's bullets take up to 3 of the posting's words their own facts back (the default)."],
  aggressive: ['Aggressive', "Every bullet takes every posting term its fact backs, and bullets are picked for coverage. Takes a few minutes; add skills you've used in Keywords to reach further."],
};
export const coverageText = (c: any) => c ? `${c.onPage} of the posting's top ${c.of} skill terms on the page${c.inBullets != null ? `, ${c.inBullets} in your bullets` : ''}` : '';
// Settings → Profile & answers: how a new draft is written unless a job says otherwise.
export function ResumeModeDefault() {
  const [mode, setMode] = useState(''), [msg, setMsg] = useState('');
  useEffect(() => { void call('/resume/mode').then(d => setMode(d.mode)).catch(() => {}); }, []);
  if (!mode) return null;
  const set = async (m: string) => { try { setMode((await call('/resume/mode', 'PUT', {mode: m})).mode); setMsg('Saved. New drafts use it; a job can still choose its own.'); } catch (e) { setMsg((e as Error).message); } };
  return <SettingRow name="Resume mode"><Choice label="Resume mode" value={mode} set={m => void set(m)} options={Object.entries(MODES).map(([m, [name]]) => [m, name] as const)}/>
    <p>{MODES[mode]?.[1]}</p>{msg && <p role="status">{msg}</p>}</SettingRow>;
}

// On the job page (Documents): triage -> automatic draft -> review page -> "Use this resume" links it to the extension (R5).
export function ResumePanel({jobId, label}: {jobId: string; label: string}) {
  const [s, setS] = useState<any>(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  const [cover, setCover] = useState<any>(null);
  const load = async () => setS(await call(`/jobs/${jobId}/resume`));
  useEffect(() => { void call(`/jobs/${jobId}/cover`).then(setCover).catch(() => {}); }, [jobId]);
  useEffect(() => { void load().catch(e => setMsg(e.message)); }, [jobId]);
  useLive(load, jobId); // triage finished, the draft was written, an edit was rebuilt, it was approved
  if (!s) return <p className="provenance">{msg || 'Loading resume workflow…'}</p>;
  const t = s.triage, d = s.drafted;
  const prepare = t && !d && !s.draftTask && /^APPLY/.test(t.verdict) && !s.dismissed;
  // The draft as it is now (an edit in the studio is newer than the draft), and approving exactly that one.
  const cur = d && (s.edited && s.edited.at > d.at ? {...d, ...s.edited} : d);
  return <div className="resume-panel">
    <h3>Resume · {resumeStatus(s)}</h3>
    <div className="detail-actions">Mode: {Object.entries(MODES).map(([m, [name, hint]]) => <button key={m} title={hint} aria-pressed={s.mode === m} className={s.mode === m ? 'primary' : 'secondary'} disabled={busy || (s.draftMissing && s.dismissed)}
      onClick={async () => { if (m === s.mode && d?.mode === m) return; setBusy(true); setMsg('');
        try { await call(`/jobs/${jobId}/resume/mode`, 'PUT', {mode: m}); setMsg(`A new ${name} draft is being written${m === 'aggressive' ? ' (a few minutes)' : ''}. The current one stays until it lands.`); await load(); }
        catch (e) { setMsg((e as Error).message); } finally { setBusy(false); } }}>{name}</button>)}</div>
    <div className="detail-actions">
      <button className="secondary" disabled={busy} onClick={async () => { setBusy(true); setMsg(''); try { if (prepare) setMsg(preparationMessage(await prepareApplication(jobId)));
        else { const r = await call(`/jobs/${jobId}/triage`, 'POST', {}); setMsg(`Fit check: ${r.verdict}${r.tailorTaskId ? ' · draft queued' : ''}`); } await load(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); } }}>{busy ? 'Working…' : prepare ? 'Prepare this job (resume draft, form answers, Auto-apply queue)' : t ? 'Check the fit again' : 'Check the fit'}</button>
      {/* The fit check advises; the choice is yours. */}
      {t?.verdict === 'SKIP' && !d && !s.draftTask && !s.dismissed && !t.aiBan && <button className="primary" disabled={busy} onClick={async () => { setBusy(true); setMsg('');
        try { await call(`/jobs/${jobId}/draft/regenerate`, 'POST', {}); await load(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); } }}>Write a résumé anyway</button>}
    </div>
    {t && <div className="evidence"><div><strong>{t.verdict}</strong><span>Tier {t.tier} · {t.priority} · coverage {t.poolCoverage}</span></div><blockquote>{t.action}{t.blockers?.length ? ` Blockers: ${t.blockers.join('; ')}` : ''}{t.honestGaps?.length ? ` Gaps: ${t.honestGaps.join(', ')}` : ''}</blockquote></div>}
    {!t && ['queued', 'running'].includes(s.triageTask?.state) && <p role="status" className="provenance">Checking the fit…</p>}
    {!t && s.triageTask?.state === 'failed' && <div role="alert" className="banner error">The fit check failed: {s.triageTask.error}. Press Check the fit to try again.</div>}
    {t?.aiBan && <div role="alert" className="banner error">This employer forbids AI tools in applications: “{t.aiBan}”. No draft is generated; write the resume yourself, or skip the job.</div>}
    {['queued', 'running'].includes(s.draftTask?.state) && <p role="status" className="provenance">Writing the resume draft from your facts… (about 15–60 s)</p>}
    {s.draftTask?.state === 'failed' && <div role="alert" className="banner error">The resume draft failed: {s.draftTask.error}</div>}
    {s.draftMissing && !s.linked && <div role="alert" className="banner error">
      <p>The previous draft files are no longer available.{s.dismissed ? ' This job is skipped; restore it above before preparing a new resume.' : ' Write a new draft to review and approve.'}</p>
      {!s.dismissed && <button disabled={busy || ['queued', 'running'].includes(s.draftTask?.state) || !!t?.aiBan} onClick={async () => {
        setBusy(true); setMsg('');
        try { await call(`/jobs/${jobId}/draft/regenerate`, 'POST', {}); await load(); }
        catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
      }}>Write a new draft</button>}
    </div>}
    {d && !s.draftMissing && <div className="evidence"><div>
      <strong>{d.mode ? `${MODES[d.mode]?.[0] || d.mode} draft` : 'Draft'} {d.ok ? 'passes every check' : `has ${d.fails.length} failing check(s)`}{d.coverage ? ` · ${coverageText(d.coverage)}` : ''}</strong>
      <span>{d.pages} page · {d.pageFill}% full · leads with {d.lead === 'work' ? 'work experience' : 'projects'} · model polish {d.polish.skipped ? `skipped (${d.polish.skipped})` : `${d.polish.accepted}/${d.polish.tried} kept`}</span></div>
      {!d.ok && <blockquote>{d.fails.slice(0, 6).join('\n')}</blockquote>}
      <ResumeMatch jobId={jobId}/>
      {/* The draft beside its approval: read it here, Use this resume, or edit it in the studio (same window, Back returns). */}
      <div className="detail-actions">
        <a href={`#review/${jobId}`}>Edit in the resume studio</a><a href={`#review/${jobId}/keywords`}>Pick keywords</a>
      </div>
      {!s.linked && cur?.ok
        ? <ManualResume key={cur.texSha256} jobId={jobId} texSha256={cur.texSha256} label={label}
            saved={() => { setMsg('Resume approved.'); void load().catch(e => setMsg(e.message)); }}/>
        : <Preview key={cur?.texSha256} src={`/api/v1/jobs/${jobId}/draft.pdf?v=${cur?.texSha256.slice(0, 8)}`} label="the draft PDF" open={!s.linked}/>}
    </div>}
    {s.linked
      ? <p className="provenance">Approved and linked for Fill and Auto-apply · {new Date(s.linked.approved_at).toLocaleString()} · <Preview src={`/api/v1/artifacts/${s.linked.pdf_sha256}/resume.pdf`} label="the approved PDF"/>{s.folder && <> · <code>{s.folder}</code></>}</p>
      : d && !s.draftMissing && <p className="provenance">Not linked yet: the extension uploads a resume only after you review it and click <b>Approve resume</b>.</p>}
    {cover && <p className="provenance">Cover letter: {cover.approved ? 'approved' : cover.text ? 'drafted, not approved yet' : 'none yet'} (see Cover letter)</p>}
    {msg && <p role="status" className="provenance">{msg}</p>}
  </div>;
}
