import type {FastifyInstance} from 'fastify';
import {batchPick, BATCH_FIT} from '../../../packages/contracts/src/resume-batch.ts';
import type {Store} from './store.ts';
import {approvalReceipt, approveChecked} from './checked-approval.ts';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT} from './studio.ts';
import {reworded} from './flip.ts';

const HASH = {type: 'string', pattern: '^[0-9a-f]{64}$'};
const ID = {type: 'string', pattern: '^[a-zA-Z0-9-]{1,64}$'};
type Selection = {jobId: string; texSha256: string; reviewVersion: string};
type Draft = Selection & {company: string; title: string; fit: number; ok: boolean; earlyCareer?: {status: string}};
type Item = {batch_id: string; job_id: string; company: string; title: string; tex_sha: string;
  review_version: string; state: 'pending' | 'approved' | 'changed' | 'failed'; reason: string | null};
const fail = (message: string, statusCode: number): never => { throw Object.assign(new Error(message), {statusCode}); };
const eligibleFit = (row: Draft) => row.ok && row.fit >= BATCH_FIT && row.earlyCareer?.status !== 'stretch';

// Bulk review: a bullet in new wording is shown to you once, with every draft that uses it. Your OK covers that
// exact wording for that exact fact binding, for drafts you approve in a batch here. Lane C and Deck keep their own rule.
const SCHEMA = `CREATE TABLE IF NOT EXISTS resume_wordings (fact TEXT NOT NULL, text TEXT NOT NULL, approved_at INTEGER NOT NULL,
  PRIMARY KEY (fact, text))`;
export function newWordings(store: Store, jobId: string) {
  const r = store.db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='resume_drafted' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(jobId) as {d: string} | undefined;
  const dir = r && JSON.parse(r.d).dir, file = dir ? join(ROOT, dir, 'main.tex') : '';
  if (!file || !existsSync(file)) return [];
  const ok = store.db.prepare('SELECT 1 FROM resume_wordings WHERE fact=? AND text=?');
  return reworded(readFileSync(file, 'utf8')).filter(w => !ok.get(w.fact, w.now));
}

export function resumeBatchRoutes(app: FastifyInstance, store: Store) {
  const db = store.db;
  db.exec(SCHEMA);
  const eligible = (row: Draft) => eligibleFit(row) && !newWordings(store, row.jobId).length;
  const lookup = db.prepare('SELECT id FROM resume_approval_batches WHERE id=?');
  const pending = db.prepare("SELECT * FROM resume_approval_items WHERE state='pending' ORDER BY batch_id,position LIMIT 1");
  const latest = () => (db.prepare('SELECT id FROM resume_approval_batches ORDER BY rowid DESC LIMIT 1').get() as {id: string} | undefined)?.id;
  const status = (id?: string) => ({
    id: id ?? null,
    items: id ? db.prepare('SELECT * FROM resume_approval_items WHERE batch_id=? ORDER BY position').all(id) : [],
  });
  const queue = async (query: string) => {
    const r = await app.inject('/api/v1/resumes/queue?' + query);
    if (r.statusCode !== 200) fail('Could not read the current resume queue.', 503);
    return r.json().items as Draft[];
  };
  const update = db.prepare('UPDATE resume_approval_items SET state=?,reason=? WHERE batch_id=? AND job_id=? AND state=\'pending\'');
  let work: Promise<boolean> | undefined, timer: ReturnType<typeof setInterval> | undefined;
  function advance() {
    if (work) return work;
    const item = pending.get() as Item | undefined;
    if (!item) return Promise.resolve(false);
    const {batch_id: batch, job_id: jobId, tex_sha: base, review_version: version} = item;
    const decision = 'batch:' + batch;
    work = Promise.resolve().then(async () => {
      if (approvalReceipt(store, jobId, 'decision', decision)?.texSha256 === base) {
        update.run('approved', null, batch, jobId);
        return true;
      }
      try {
        const [row] = await queue(new URLSearchParams({brief: '1', ids: jobId}).toString());
        if (!row || row.texSha256 !== base || row.reviewVersion !== version || !eligible(row)) {
          update.run('changed', 'The selected draft changed or is no longer eligible.', batch, jobId);
          return true;
        }
        const r = await approveChecked(app, jobId, base, {decision, reviewVersion: version});
        if (r.statusCode === 429) return false; // The next tick gets another chance beside interactive review.
        if (r.statusCode === 200) update.run('approved', null, batch, jobId);
        else update.run([404, 409].includes(r.statusCode) ? 'changed' : 'failed',
          r.json().message || 'Approval failed.', batch, jobId);
      } catch (e) { update.run('failed', (e as Error).message, batch, jobId); }
      return true;
    }).finally(() => { work = undefined; });
    return work;
  }

  // A durable pending item is its own work record. The resume receipt commits with the artifact before progress advances.
  app.addHook('onListen', async () => {
    timer = setInterval(() => { void advance().catch(e => app.log.error(e)); }, 1000);
  });
  app.addHook('preClose', async () => { clearInterval(timer); await work; });

  // Every waiting draft with its new wordings, and each new wording once with the drafts that use it.
  app.get('/api/v1/resumes/bulk', async () => {
    const rows = await queue('brief=1'), wordings = new Map<string, {fact: string; now: string; approved: string; jobs: string[]}>();
    const items = rows.map(row => {
      const fresh = newWordings(store, row.jobId).map(w => {
        const key = w.fact + '\n' + w.now, seen = wordings.get(key) || {...w, jobs: []};
        seen.jobs.push(row.jobId); wordings.set(key, seen);
        return key;
      });
      return {...row, newWordings: fresh, eligible: eligibleFit(row)};
    });
    return {items, wordings: [...wordings.entries()].map(([key, w]) => ({key, ...w}))
      .sort((a, b) => b.jobs.length - a.jobs.length)};
  });
  app.post('/api/v1/resumes/wordings', {schema: {body: {type: 'object', required: ['fact', 'text'], additionalProperties: false,
    properties: {fact: {type: 'string', maxLength: 400}, text: {type: 'string', minLength: 1, maxLength: 2000}}}}}, async req => {
    const {fact, text} = req.body as {fact: string; text: string};
    db.prepare('INSERT OR IGNORE INTO resume_wordings VALUES (?,?,?)').run(fact, text, Date.now());
    return {ok: true};
  });

  app.get('/api/v1/resumes/batch', async () => status(latest()));
  app.post('/api/v1/resumes/batch', {schema: {body: {type: 'object', required: ['id', 'items'], additionalProperties: false,
    properties: {id: ID, items: {type: 'array', minItems: 1, maxItems: 5000, items: {
      type: 'object', additionalProperties: false, required: ['jobId', 'texSha256', 'reviewVersion'],
      properties: {jobId: ID, texSha256: HASH, reviewVersion: HASH},
    }}}}}}, async (req, reply) => {
    const {id, items} = req.body as {id: string; items: Selection[]};
    if (lookup.get(id)) return status(id);
    if (pending.get()) fail('A resume approval batch is already running.', 409);
    const byId = new Map((await queue('brief=1')).map(row => [row.jobId, row]));
    const selected = new Map(items.map(item => [item.jobId, item]));
    const valid = batchPick([...selected.values()].flatMap(s => {
      const row = byId.get(s.jobId);
      return row && eligible(row) && row.texSha256 === s.texSha256 && row.reviewVersion === s.reviewVersion ? [row] : [];
    }));
    const admitted = new Set(valid.map(row => row.jobId));
    db.transaction(() => {
      if (lookup.get(id)) return;
      if (pending.get()) fail('A resume approval batch is already running.', 409);
      db.prepare('INSERT INTO resume_approval_batches VALUES (?,?)').run(id, Date.now());
      const add = db.prepare('INSERT INTO resume_approval_items VALUES (?,?,?,?,?,?,?,?,?)');
      [...valid, ...[...selected.values()].filter(s => !admitted.has(s.jobId))].forEach((s, i) => {
        const j = byId.get(s.jobId) || store.job(s.jobId), ok = admitted.has(s.jobId);
        add.run(id, s.jobId, i, j?.company || '', j?.title || s.jobId, s.texSha256, s.reviewVersion,
          ok ? 'pending' : 'changed', ok ? null : 'The selected draft changed or is outside the bulk approval rules.');
      });
    }).immediate();
    return reply.code(202).send(status(id));
  });
  app.post('/api/v1/resumes/batch/:id/retry', async req => {
    const {id} = req.params as {id: string};
    if (!lookup.get(id)) fail('Batch not found.', 404);
    if (pending.get()) fail('Wait for the active resume batch to finish.', 409);
    db.prepare("UPDATE resume_approval_items SET state='pending',reason=NULL WHERE batch_id=? AND state='failed'").run(id);
    return status(id);
  });

  return advance;
}
