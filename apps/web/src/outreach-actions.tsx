import React from 'react';
import {call} from './call.ts';

type Message = {id: string; subject: string | null; body: string; state: string};

export const recordMessage = (id: string, state: 'copied' | 'sent' | 'bounced') =>
  call(`/messages/${encodeURIComponent(id)}/state`, 'POST', {state});

export async function copyMessage(message: Message) {
  try { await navigator.clipboard.writeText(message.subject ? `Subject: ${message.subject}\n\n${message.body}` : message.body); }
  catch { throw new Error('Clipboard access failed. Select and copy the text in the draft.'); }
  if (message.state === 'draft') await recordMessage(message.id, 'copied');
}

export type Followup = {id: string; message_id?: string | null; state: string; kind: string; due_at: number; note: string};
export function FollowupActions({followup, busy, run}: {followup: Followup; busy: boolean;
  run: (key: string, action: () => Promise<unknown>) => () => Promise<unknown>}) {
  if (followup.state !== 'pending') return null;
  const update = (action: 'done' | 'snooze') => run(`${action}-${followup.id}`, () =>
    call(`/followups/${encodeURIComponent(followup.id)}`, 'POST', action === 'snooze' ? {action, days: 2} : {action}));
  return <><span className="dot-divider"> · </span><button className="text-button" disabled={busy} onClick={update('done')}>Done</button>
    <button className="text-button" disabled={busy} onClick={update('snooze')}>Snooze 2 days</button></>;
}
