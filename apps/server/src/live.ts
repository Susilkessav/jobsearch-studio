// What changed, announced as it happens, so the dashboard and the side panel update themselves instead of being
// reloaded. Announced from the few places everything passes through: a job event (store.event), a background task
// starting or ending, the local model picking up or finishing a draft, and any request that changed something.
// Nothing is stored here: a listener that wasn't connected simply loads the current state when it connects.
import {EventEmitter} from 'node:events';

export type Change = {kind: string; jobId?: string; at: number};
export const live = new EventEmitter();
live.setMaxListeners(0); // one listener per open tab or side panel
export const announce = (kind: string, jobId?: string) => { live.emit('change', {kind, ...(jobId ? {jobId} : {}), at: Date.now()} as Change); };

// The job events worth a line in the dashboard's activity list, in the words used everywhere for that state.
export const SAY: Record<string, string> = {prepare_queued: 'Being prepared', resume_drafted: 'Resume drafted', resume_edited: 'Resume rebuilt', resume_linked: 'Resume approved',
  cover_approved: 'Cover letter approved', outreach_templates: 'Message templates ready', answer_drafts: 'Answers suggested', answers_saved: 'Answers saved',
  autofill: 'Form filled', auto_apply: 'Auto-apply ran', submitted: 'Submitted', message_sent: 'Message recorded as sent', reply_received: 'Reply recorded'};
