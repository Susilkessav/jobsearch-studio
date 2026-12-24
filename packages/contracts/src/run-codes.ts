// How an automatic run ended, in codes the server, the extension and the dashboard share (docs/UNIVERSAL-APPLYING.md
// 1.12 and 2.1). Nothing decides by reading the words beside a code. A code never changes its meaning: add a new one.
export const RUN_CODES = ['answer_conflict', 'approval_missing', 'question_open', 'form_not_found', 'identity_unknown', 'identity_conflict',
  'already_claimed', 'already_applied', 'file_mismatch', 'page_invalid', 'wall', 'site_untrusted', 'site_paused', 'limit_reached', 'trial',
  'interrupted', 'submit_unknown', 'confirmed', 'other'] as const;
export type RunCode = typeof RUN_CODES[number];

// What exactly it was, under the main code it belongs to (two of them can cut a run off or end one Fill).
export const DETAILS = {
  captcha: ['wall'], sms_or_authenticator: ['wall'], sso_only: ['wall'], terms_required: ['wall'], login_rejected: ['wall'], email_only: ['wall'], account_help: ['wall'], email_wait: ['wall'], site_refused: ['wall'],
  document_replaced: ['page_invalid'], field_not_held: ['question_open'], upload_pending: ['file_mismatch'], upload_unverified: ['file_mismatch'],
  resume_unapproved: ['file_mismatch'], wrong_file: ['file_mismatch'], upload_failed: ['file_mismatch'],
  tab_lost: ['interrupted', 'other'], network_error: ['interrupted'], internal_error: ['interrupted', 'other'],
  global_hold: ['limit_reached'], cap_reached: ['limit_reached'], frame_permission: ['other'], posting_closed: ['other'],
  still_loading: ['form_not_found'], error_page: ['form_not_found'], apply_by_email: ['form_not_found'],
} as const satisfies Record<string, readonly RunCode[]>;
export type Detail = keyof typeof DETAILS;
// A detail sent with another main code is dropped, never a reason to refuse a report. After Submit the main code is
// always "unknown", so there it says what was in the way of a confirmation.
export const detailFor = (code: RunCode | null | undefined, detail: unknown): Detail | null =>
  typeof detail === 'string' && Object.hasOwn(DETAILS, detail) && ((DETAILS[detail as Detail] as readonly string[]).includes(code || '') || code === 'submit_unknown') ? detail as Detail : null;

// The most a form may ask and a question may offer, the same for the page's scan, Fill, and the check before Submit. A
// form past these is refused as a whole and left for the owner, never read in part.
export const FIELDS_MAX = 400, OPTIONS_MAX = 5000;

// How far a run got, in order. "form": the form was found and proven to be this job's.
export const STAGES = ['opened', 'form', 'filled', 'checked', 'cleared', 'pressed'] as const;
export type Stage = typeof STAGES[number];

// Who a stop was waiting for. rule: a step the owner's rules always leave to them. help: help nobody planned.
export const stopKind = (code: string): 'rule' | 'help' | 'none' =>
  ['approval_missing', 'site_untrusted', 'site_paused', 'limit_reached', 'trial'].includes(code) ? 'rule'
    : ['confirmed', 'submit_unknown', 'already_applied', 'already_claimed'].includes(code) ? 'none' : 'help';
