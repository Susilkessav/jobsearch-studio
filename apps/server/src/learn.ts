// Learn from your edits (while autofill is being tuned). When "learn from my edits" is on (until a date you set, 7
// days by default), the side panel sends what you changed on an application page when you press its own Save and
// Continue / Next / Review / Submit, or Fill again. Two kinds are learned:
//   answer       a question you answered or corrected on the page (saved like "Remember my edits")
//   list_choice  a site-list pick you made for one of your values ("Site list choice for Master of Science")
// The side panel never sends job-entry fields, sensitive or demographic answers, per-job answers or files. Every
// learned edit keeps the answer it replaced, so Undo restores it exactly.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {id} from './db.ts';
import {FIELD_ID_MAX, FIELD_LABEL_MAX, norm, slotOf, isWritten, optIn} from './answers.ts';

const DAY = 86400000;
const get = (store: Store) => { const r = store.db.prepare("SELECT value_json FROM app_settings WHERE key='learn_edits_until'").get() as {value_json: string} | undefined; return r ? Number(JSON.parse(r.value_json)) || null : null; };
const set = (store: Store, until: number | null) => store.db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run('learn_edits_until', JSON.stringify(until));
export const learning = (store: Store, now = Date.now()) => { const u = get(store); return u && u > now ? u : null; };

export function learn(app: FastifyInstance, store: Store, now = () => Date.now()) {
  const db = store.db;
  const fail = (msg: string, code = 400): never => { throw Object.assign(new Error(msg), {statusCode: code}); };
  app.get('/api/v1/learn-edits', async () => ({until: learning(store, now()), recent: db.prepare('SELECT * FROM learned_edits ORDER BY created_at DESC LIMIT 100').all()}));
  // days: 1–30 from now; 0 stops.
  app.put('/api/v1/learn-edits', {schema: {body: {type: 'object', additionalProperties: false, required: ['days'], properties: {days: {type: 'integer', minimum: 0, maximum: 30}}}}}, async req => {
    const days = (req.body as any).days; set(store, days ? now() + days * DAY : null); return {until: learning(store, now())};
  });
  app.post('/api/v1/learn-edits', {schema: {body: {type: 'object', additionalProperties: false, required: ['edits'], properties: {
    jobId: {type: 'string', maxLength: 64}, url: {type: 'string', maxLength: 2000},
    edits: {type: 'array', maxItems: 60, items: {type: 'object', additionalProperties: false, required: ['kind', 'label', 'value'], properties: {
      kind: {enum: ['answer', 'list_choice']}, label: {type: 'string', minLength: 1, maxLength: FIELD_LABEL_MAX}, value: {type: 'string', minLength: 1, maxLength: 4000},
      id: {type: 'string', maxLength: FIELD_ID_MAX}, type: {type: 'string', maxLength: 20}}}}}}}}, async req => {
    if (!learning(store, now())) fail('Learning from edits is off.', 409);
    const b = req.body as any, saved: string[] = [], skipped: {label: string; why: string}[] = [];
    // Never learned, whatever the extension sends: sensitive and demographic answers (yours to OK on each form),
    // per-job answers (a referral) and written answers ("Why us?"), which belong to one job.
    const never = (e: any) => { if (e.kind !== 'answer') return null;
      if (/^\s*(select one|select|choose one|please select|search)( required)?\s*\*?\s*$/i.test(e.label) || e.label.trim().length < 3) return 'not a question (a placeholder)';
      if (optIn(e.label)) return 'a marketing or text-message opt-in';
      const s = slotOf(e.label, e.id || '');
      return s?.eeo ? 'demographic' : s?.sensitive ? 'sensitive' : s?.perJob ? 'per job' : isWritten(e.label, e.type || 'text') ? 'written for this job' : null; };
    db.transaction(() => {
      for (const e of b.edits) {
        const why = never(e); if (why) { skipped.push({label: e.label, why}); continue; }
        const label = e.kind === 'list_choice' ? `Site list choice for ${e.label}` : e.label, key = norm(label);
        const old = db.prepare('SELECT answer_text, confirmed FROM profile_answers WHERE question_key=?').get(key) as {answer_text: string; confirmed: number} | undefined;
        if (old && old.answer_text === e.value && old.confirmed) continue; // nothing new
        db.prepare(`INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,?)
          ON CONFLICT(question_key) DO UPDATE SET answer_text=excluded.answer_text, question_text=excluded.question_text, source='user', confirmed=1, updated_at=excluded.updated_at`).run(id(), key, label, e.value, now());
        db.prepare('INSERT INTO learned_edits (id,question_key,question_text,new_value,old_value,old_confirmed,kind,job_id,url,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .run(id(), key, label, e.value, old?.answer_text ?? null, old?.confirmed ?? null, e.kind, b.jobId || null, b.url || null, now());
        saved.push(label);
      }
    })();
    return {saved, skipped};
  });
  // Undo one learned edit: the answer it replaced comes back (or the answer goes, if there was none before).
  app.post('/api/v1/learn-edits/:id/undo', {schema: {body: {type: 'object', additionalProperties: false, properties: {}}}}, async req => {
    const e = db.prepare('SELECT * FROM learned_edits WHERE id=? AND undone_at IS NULL').get((req.params as any).id) as any || fail('Nothing to undo.', 404);
    db.transaction(() => {
      const current = db.prepare('SELECT answer_text FROM profile_answers WHERE question_key=?').get(e.question_key) as {answer_text: string} | undefined;
      const newer = db.prepare('SELECT 1 FROM learned_edits WHERE question_key=? AND undone_at IS NULL AND rowid>(SELECT rowid FROM learned_edits WHERE id=?)').get(e.question_key, e.id);
      if (newer || current?.answer_text !== e.new_value) fail('This answer has changed since that edit. Undo newer edits first; your current answer was kept.', 409);
      if (e.old_value == null) db.prepare('DELETE FROM profile_answers WHERE question_key=? AND answer_text=?').run(e.question_key, e.new_value);
      else db.prepare("UPDATE profile_answers SET answer_text=?, confirmed=?, source='user', updated_at=? WHERE question_key=?").run(e.old_value, e.old_confirmed ?? 1, now(), e.question_key);
      db.prepare('UPDATE learned_edits SET undone_at=? WHERE id=?').run(now(), e.id);
    })();
    return {ok: true};
  });
}
