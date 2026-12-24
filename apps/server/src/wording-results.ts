// Which wording of a LinkedIn note gets answers (docs/BACKLOG.md). Each person counts once, by the first message
// you sent them, against any answer after it. Only reads. No rate until ENOUGH people have had WAIT to answer: with about
// 1 in 20 answering, fewer says nothing.
import type {Store} from './store.ts';

export const ENOUGH = 50, WAIT = 14 * 86400000;
// The kinds a draft can be (linkedin-draft in outreach.ts), as recorded when you send it.
export const WORDINGS = ['template', 'personal', 'post', 'short', 'quick', 'followup'] as const;
export type WordingRow = {wording: string; style: number | null; edited: boolean; people: number; answered: number; waiting: number};

export function wordingResults(store: Store, now = Date.now()): WordingRow[] {
  return (store.db.prepare(`WITH first AS (
      SELECT id, contact_id, sent_at, row_number() OVER (PARTITION BY contact_id ORDER BY sent_at, rowid) n
      FROM messages WHERE channel='linkedin' AND direction='out' AND state='sent' AND contact_id IS NOT NULL AND sent_at IS NOT NULL
    ), said AS (
      SELECT json_extract(details_json,'$.messageId') id, json_extract(details_json,'$.wording') wording, json_extract(details_json,'$.style') style,
        json_extract(details_json,'$.edited') edited FROM job_events WHERE kind='message_sent'
    )
    SELECT coalesce(s.wording,'unknown') wording, s.style, coalesce(s.edited,0) edited, sum(f.sent_at<=@old) people, sum(f.sent_at>@old) waiting,
      sum(f.sent_at<=@old AND EXISTS (SELECT 1 FROM messages r WHERE r.contact_id=f.contact_id AND r.channel='linkedin' AND r.direction='in' AND r.created_at>=f.sent_at)) answered
    FROM first f LEFT JOIN said s ON s.id=f.id WHERE f.n=1 GROUP BY 1, 2, 3 ORDER BY s.wording IS NULL, count(*) DESC`).all({old: now - WAIT}) as any[])
    .map(r => ({...r, edited: !!r.edited}));
}
