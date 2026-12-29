import {BETA} from './beta.ts';
import React, {useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {Row} from './pieces.tsx';
import {dayTime} from './dates.ts';

export function EmailSchedule({id, saved, disabled}: {id:string; saved:()=>Promise<void>; disabled?:boolean}) {
  const [preview,setPreview]=useState<any>(null), [later,setLater]=useState('');
  const [busy,setBusy]=useState(false), [note,setNote]=useState('');
  const path=`/messages/${encodeURIComponent(id)}/approve-send`;
  const run=async (approve:boolean)=>{
    setBusy(true);
    setNote('');
    try {
      if (!approve) { setPreview(await call(path)); return; }
      const result=await call(path,'POST',{expected:preview.snapshot,...(later ? {laterAt:new Date(later).getTime()} : {})});
      setNote(`Email ${result.state} · ${dayTime(result.due_at)}`);
      setPreview(null);
      await saved();
    } catch(e) {setNote((e as Error).message); }
    finally {setBusy(false);}
  };
  if (BETA) return null; // copy the message and send it from your own mail
  return <div>
    {!preview ? <button className="secondary" disabled={busy||disabled} onClick={()=>void run(false)}>Review email schedule</button> : <>
      {preview.alreadyApproved ? <p>Already approved. <a href="#startups/outbox">Open Outbox</a></p> : <>
        <p>To {preview.to} · {preview.subject} · {preview.file || 'No attachment'}</p>
        <pre style={{whiteSpace:'pre-wrap'}}>{preview.body}</pre>
        <p>Next suggested time {dayTime(preview.earliest)} · Sending window in {preview.zone}</p>
        {(!preview.connected || preview.mode==='off' || !preview.cap) && <p>Delivery needs attention. <a href="#outreach/gmail">Check Gmail sending settings</a></p>}
        <label>Choose a later time in your browser time zone (optional)<input type="datetime-local" value={later} onChange={e=>setLater(e.target.value)}/></label>
        <button className="primary" disabled={busy||disabled} onClick={()=>void run(true)}>Approve &amp; schedule</button>
      </>}
      <button className="secondary" disabled={busy} onClick={()=>setPreview(null)}>Close preview</button>
    </>}
    {note && <p role="status">{note} <a href="#startups/outbox">Open Outbox</a></p>}
  </div>;
}

export function Outbox() {
  const [data,setData]=useState<any>(null), [error,setError]=useState(''), [busy,setBusy]=useState('');
  const load=async()=>{try {setData(await call('/sends/outbox'));setError('');}catch(e){setError((e as Error).message);}};
  React.useEffect(()=>{void load();},[]);
  useLive(load);
  const cancel=async(id:string)=>{
    setBusy(id);
    try { await call(`/sends/${encodeURIComponent(id)}/cancel`,'POST',{}); await load(); }
    catch(e){setError((e as Error).message);}
    finally{setBusy('');}
  };
  return <section aria-label="Email Outbox">
    <h2>Outbox</h2>
    {error && <p role="alert">{error} <button className="secondary" onClick={load}>Retry</button></p>}
    {!data && !error && <p role="status">Loading scheduled emails…</p>}
    {data && (data.mode==='off' || !data.connected || !data.cap) && <p>Sending is held. <a href="#outreach/gmail">Check Gmail sending settings</a></p>}
    {data?.sends.length===0 && <p>No emails awaiting delivery.</p>}
    {data?.sends.map((send:any)=><Row key={send.id} mark={send.name} title={send.subject}
      say={<>{send.name} · {send.to_addr} · {send.attach_sha ? 'approved résumé attached' : 'no attachment'} · {send.by_rule ? 'By rule' : 'Approved individually'} · {send.state}
        <br/><span>{send.reason || (send.state==='unknown' ? 'Check Gmail Sent before retrying.' : dayTime(send.due_at))}</span></>}>
      {['queued','held'].includes(send.state) && <button className="secondary" disabled={!!busy} onClick={()=>void cancel(send.id)}>Cancel scheduled email</button>}</Row>)}
    {data?.sent?.length>0 && <><h3>Sent in the last 7 days</h3><ul className="outbox-sent">{data.sent.map((send:any)=><li key={send.id}>
      {dayTime(send.sent_at)} · {send.name}{send.company_name ? `, ${send.company_name}` : ''} · {send.subject}{send.by_rule ? ' · by rule' : ''}</li>)}</ul></>}
  </section>;
}
