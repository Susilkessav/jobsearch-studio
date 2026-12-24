// Universal applying 1.13: an OK you gave while a job had another posting isn't an OK for its new one. Old answers stay
// as suggestions; a conflict OK, a sensitive answer and a cover letter count only when newer than the change. Made-up data.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {allowConflict, conflictOk, heldAnswer, jobAnswers} from '../../apps/server/src/answers.ts';
import {approvedCover} from '../../apps/server/src/cover.ts';
import {buildSheet, needs, saveAnswers} from '../../apps/server/src/forms.ts';
import {postingChanged} from '../../apps/server/src/target.ts';

const at = (n: number) => `https://job-boards.greenhouse.io/acme/jobs/${n}`;
const AUTH = 'Are you authorized to work in the U.S. without company sponsorship?', WHY = 'Why this team?';
async function job(url = 'https://careers.acme.com/jobs/data-engineer') {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'a', {title: 'Data Engineer', company: 'Acme', location: 'Austin, TX', text: 'Python and SQL.', url});
  await new Worker(store).run(store.claim('t')!);
  return {db, store, id: store.jobs()[0].id};
}
const wait = () => new Promise(r => setTimeout(r, 5)); // saved times are in milliseconds

test('a sensitive answer and a conflict OK for the old posting do not pass the check before Submit', async () => {
  useAuthorization('Yes', 'Yes');
  const {db, store, id} = await job(), f = {id: 'q', label: AUTH, options: ['Yes', 'No'], value: 'Yes'};
  try {
    saveAnswers(store, id, [{id: 'q', label: AUTH, value: 'Yes'}]); allowConflict(store, id, AUTH, 'Yes');
    assert.equal(heldAnswer(store, id, f), null, "your OK for this job's posting counts");
    await wait(); assert.equal(postingChanged(store, id, at(1), at(2)).ok, true); await wait();
    assert.ok(heldAnswer(store, id, f), 'neither OK was for the new posting');
    assert.equal(conflictOk(store, id, AUTH, 'Yes'), false);
    assert.equal(jobAnswers(store, id).length, 1, 'the saved answer is kept');
    saveAnswers(store, id, [{id: 'q', label: AUTH, value: 'Yes'}]);
    assert.ok(heldAnswer(store, id, f), 'saving the answer again is not the conflict OK');
    allowConflict(store, id, AUTH, 'Yes');
    assert.equal(heldAnswer(store, id, f), null, 'both given again for the new posting');
  } finally { db.close(); }
});

test('an answer for the old posting is a suggestion on the sheet and the page, until you OK it again', async () => {
  useAuthorization('Yes', 'Yes');
  const {db, store, id} = await job(), app = await createApp(store);
  const field = {id: 'why', label: WHY, type: 'textarea', required: true};
  store.event(id, 'form_schema', {ats: 'page', fetchedAt: Date.now(), fields: [{...field, section: 'question'}]});
  const sheet = async () => (await buildSheet(store, id, {cached: true}))!.rows.find(r => r.id === 'why')!;
  const page = async () => { const r = await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: {host: '127.0.0.1:4328', origin: 'chrome-extension://x', 'x-studio-token': extensionToken()}, payload: {jobId: id, fields: [field]}});
    assert.equal(r.statusCode, 200, r.body); return r.json().fields[0]; };
  try {
    saveAnswers(store, id, [{id: 'why', label: WHY, value: 'I like the work.'}]);
    assert.deepEqual([(await sheet()).status, (await page()).status], ['fill', 'fill']);
    await wait(); assert.equal(postingChanged(store, id, at(1), at(2)).ok, true); await wait();
    for (const r of [await sheet(), await page()]) { assert.deepEqual([r.status, r.value], ['confirm', 'I like the work.']); assert.match(r.note!, /old posting/); }
    saveAnswers(store, id, [{id: 'why', label: WHY, value: 'I like the work.'}]);
    assert.deepEqual([(await sheet()).status, (await page()).status], ['fill', 'fill'], "OK'd again for the new posting");
  } finally { await app.close(); db.close(); }
});

test('a cover letter approved for the old posting is not approved for the new one; its file stays', async () => {
  const {db, store, id} = await job(), root = mkdtempSync(join(tmpdir(), 'old-cover-')), dir = join(root, 'data/covers', id);
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  try {
    mkdirSync(dir, {recursive: true}); writeFileSync(join(dir, 'cover.txt'), 'Letter'); writeFileSync(join(dir, 'cover.pdf'), 'pdf');
    const approve = () => store.event(id, 'cover_approved', {textSha: sha('Letter'), pdfSha: sha('pdf'), file: 'cover.pdf'});
    approve(); assert.ok(approvedCover(store, id, root));
    assert.equal(postingChanged(store, id, at(1), at(2)).ok, true);
    assert.equal(approvedCover(store, id, root), null);
    approve(); assert.ok(approvedCover(store, id, root), 'the same file, approved again');
  } finally { db.close(); rmSync(root, {recursive: true, force: true}); }
});

test("Needs you shows a stuck sign-in on a shared host for that employer's job only", async () => {
  const {db, store, id} = await job('https://wd5.myworkdaysite.com/recruiting/acme/External/job/Austin/Data-Engineer_R123');
  try {
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','scheduled',1,1)").run(id);
    const row = db.prepare("INSERT INTO ats_accounts (host,email,state,note,created_at,updated_at) VALUES (?,'a@example.com','needs_you','Wrong password',1,1)");
    row.run('wd5.myworkdaysite.com/acme'); row.run('wd5.myworkdaysite.com/other');
    assert.deepEqual((await needs(store, {get: async () => ({})})).accounts.map(a => a.host), ['wd5.myworkdaysite.com/acme']);
  } finally { db.close(); }
});
