import {packetControls} from '../../../packages/contracts/src/application-actions.ts';
import {changePacket, ScheduleTime} from './application-actions.tsx';
import {CoverAttachment} from './cover-review.tsx';
import {useEffect, useRef, useState} from 'react';
import {Preview} from './preview.tsx';
import type {ApplicationPacket} from '../../../packages/contracts/src/index.ts';
import {useLive} from './live.ts';

type PacketStatus = {
  mode: 'off' | 'trial' | 'on';
  runner: 'chrome' | 'studio';
  state: string | null;
  reason: string | null;
  actions?: ReturnType<typeof packetControls>;
  submission?: {say: string} | null;
  // Phase 7: may this packet submit automatically (Tested, or a site you trusted), and the site's clean submissions so far.
  tested: boolean | null; site: string | null; clean: number; need: number;
  review: {
    id: string;
    url: string;
    packet: ApplicationPacket;
    observedAt: number;
    approvedAt: number | null;
    queuedAt: number | null;
    stale: boolean;
  } | null;
  sent: {packet: ApplicationPacket; url: string; observedAt: number; evidence: string; coverAvailable: boolean} | null;
};

export function PacketReview({jobId}: {jobId: string}) {
  const base = `/api/v1/jobs/${encodeURIComponent(jobId)}`, path = `${base}/auto/packet`;
  const [status, setStatus] = useState<PacketStatus | null>(null);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  // Sensitive answers are hidden until you ask to check them (on this screen only).
  const [reveal, setReveal] = useState(false);

  const request = useRef(0);
  async function load(signal?: AbortSignal, show = reveal) {
    const version = ++request.current;
    const r = await fetch(show ? `${path}?reveal=1` : path, {signal});
    const d = await r.json();
    if (!r.ok) throw Error(d.error || 'Could not load what will be sent.');
    if (version === request.current) setStatus(d);
  }
  useLive(() => load().catch(() => {}), jobId, 3000);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [path]);

  const review = status?.review;
  // when: a local date-time for "submit at" (empty: now).
  const [when, setWhen] = useState('');
  async function update(action?: 'approve' | 'approve_queue' | 'queue' | 'revoke') {
    setBusy(true); setError(''); setNotice('');
    try {
      if (review && action) {
        const queue = action === 'queue' || action === 'approve_queue';
        await changePacket(jobId, review.id, action, queue && when ? new Date(when).getTime() : undefined);
        setNotice(queue ? 'Queued. Studio will reopen the form and check it against this packet before Submit.'
          : action === 'approve' ? 'Packet approved.' : 'Approval and automatic submission queue cleared.');
      }
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  const sent = status?.sent, snapshot = review || sent, packet = snapshot?.packet;
  const canReview = status?.state === 'would_submit' || status?.state === 'left_for_you';
  const actions = status?.actions || packetControls({...status, review});
  const {queued} = actions;

  return <section className="resume-panel" aria-labelledby="packet-heading">
    <h2 id="packet-heading">What will be sent</h2>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="detail-actions">
      <button disabled={busy} onClick={() => void update()}>Refresh</button>
    </div>
    {!status && !error && <p role="status">Loading what will be sent…</p>}
    {status && !snapshot && <p>{status.state === 'submitted' ? 'Submission recorded. See People & activity for the receipt.'
      : status.state === 'confirmation_pending' || status.state === 'outcome_unknown' ? 'Check whether it was sent (the employer page or its email), then settle it with the buttons below. Until then, no automatic submission goes out.'
      // The reason is already the job page's Next line (it was said four times on one page).
      : status.reason ? 'Nothing to send yet: what is left is under Next step.' : 'Run Auto-apply in Trial to fill the employer form; what it would send then shows here for your review.'}</p>}
    {snapshot && packet && <>
      {review && <p>Packet approval covers the answers and attachments shown here. Automatic submission is a separate choice.</p>}
      {sent && <p>{status?.submission?.say || (sent.evidence === 'user_report' ? 'Submission reported by you' : 'Submission confirmed')}. See Application history for the receipt.</p>}
      <p>Observed {new Date(snapshot.observedAt).toLocaleString()} · Job description version {packet.jobVersion.number} · <a href={snapshot.url} target="_blank" rel="noreferrer">Open employer posting ↗</a></p>
      {review?.stale && <p role="alert">The posting or documents changed. Run Fill again in Auto-apply to see what it would send now.</p>}
      {queued && <p role="status">Automatic submission queued {status?.runner === 'studio' ? 'in Studio’s browser' : 'in your Chrome. Keep Chrome open'}.</p>}
      {review && canReview && !review.stale && <p>
        {status?.tested === false ? 'Review the answers and attachments here. Use the employer’s form in Chrome to finish and submit.'
          : status?.mode === 'on' ? 'Review the answers and attachments below. Once queued, Studio will reopen the form and submit if it still matches this packet and every check passes.'
          : 'You can review and approve this packet here. Studio can only queue it for automatic submission when Auto-apply is On.'}
      </p>}
      <h3>Verified attachments</h3>
      <ul>
        {/* Anything here can be changed until it's sent: a change makes this packet stale, so Fill runs again
            and you review what it would send then. */}
        <li>{packet.resumeFile || 'Resume'} · <Preview src={`/api/v1/artifacts/${packet.resumeSha256}/resume.pdf`} label="the resume"/>{!sent && <> · <a href={`#review/${encodeURIComponent(jobId)}`}>Edit the resume</a></>}</li>
        <li>{packet.coverPdfSha256
          ? sent && !sent.coverAvailable
            ? <>{packet.coverFile || 'Cover letter'} · the PDF sent is no longer on this Mac</>
            : <>{packet.coverFile || 'Cover letter'} · <CoverAttachment jobId={jobId} sha={packet.coverPdfSha256}/></>
          : 'No cover letter attached'}{!sent && <> · <a href={`#application/${encodeURIComponent(jobId)}/cover`}>{packet.coverPdfSha256 ? 'Edit the cover letter' : 'Write one'}</a></>}</li>
      </ul>
      {/* Consent boxes ticked on the form: named on their own, so you see every one before Submit. */}
      {packet.answers.some(a => a.value === 'Ticked') && <>
        <h3>Consent boxes ticked</h3>
        <ul>{packet.answers.filter(a => a.value === 'Ticked').map(a => <li key={a.id}>✓ {a.label}</li>)}</ul>
      </>}
      <h3>Observed answers{!sent && <> <a className="h-link" href={`#application/${encodeURIComponent(jobId)}/answers`}>Change answers</a></>}</h3>
      {packet.answers.some(a => a.value === null || (a as any).revealed) && <p><button className="secondary" onClick={() => { const v = !reveal; setReveal(v); void load(undefined, v).catch(e => setError(e.message)); }}>
        {reveal ? 'Hide sensitive answers' : 'Show sensitive answers'}</button></p>}
      <dl>
        {packet.answers.map(answer => !reveal && (answer as any).revealed ? {...answer, value: null, revealed: false} : answer).map(answer => <div className="evidence" key={answer.id}>
          <dt><strong>{answer.label}</strong></dt>
          <dd style={{margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}>{answer.value === null ? 'Sensitive answer confirmed and hidden' : answer.value || 'Left blank'}{(answer as any).revealed ? ' (sensitive, shown at your request)' : ''}</dd>
        </div>)}
      </dl>
      {sent && packet.approvedAt != null && <p>Approved {new Date(packet.approvedAt).toLocaleString()}.</p>}
      {review && review.approvedAt !== null && !review.stale && <p>Approved {new Date(review.approvedAt).toLocaleString()}.</p>}
      {review && <div className="detail-actions">
        {review.approvedAt === null && <button className="primary" disabled={busy || !actions.approve}
          onClick={() => void update('approve')}>Approve this packet</button>}
        {actions.approveAndQueue && <button className="secondary" disabled={busy}
          onClick={() => void update('approve_queue')}>{when ? 'Approve and schedule' : 'Approve and submit automatically'}</button>}
        {actions.queue && <button className="primary" disabled={busy}
          onClick={() => void update('queue')}>{when ? 'Schedule automatic submission' : 'Queue automatic submission'}</button>}
        {(actions.approveAndQueue || actions.queue) && <ScheduleTime label="Submit at (leave empty for now)" value={when} set={setWhen}/>}
        {actions.revoke && <button disabled={busy} onClick={() => void update('revoke')}>
          {queued ? 'Cancel automatic submission and revoke approval' : 'Revoke approval'}</button>}

      </div>}
      {review && status?.tested === false && <p className="provenance">{status.site} isn't trusted to submit automatically yet{review.approvedAt !== null ? ': open the employer page in your Chrome, press Fill and submit it yourself' : ': approve what will be sent, then open the employer page in your Chrome, press Fill and submit it yourself'}. Clean submissions on {status.site} so far: {status.clean} of {status.need}; at {status.need}, Studio offers to trust it (Settings → Auto-apply).</p>}
      {review && status?.mode !== 'on' && <p>Auto-apply is {status?.mode === 'trial' ? 'in Trial' : 'off'}. Turn it On in <a href="#rules">Settings</a> to queue an approved packet.</p>}
    </>}
  </section>;
}
