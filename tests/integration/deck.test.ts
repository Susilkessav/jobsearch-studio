// The job deck (docs/archive/JOB-DECK.md phases 1–2): the fit check's skips are never dealt and the newest posting
// comes first, whoever sponsors; Later sends a job to the back and Skip takes it out, both undone by Undo; Apply prepares it like Prepare
// does, takes it out of the deck, and its progress card moves from Being prepared to Resume to approve to Submitted, the same stages as Pipeline.
import test, {after} from 'node:test';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {ROOT} from '../../apps/server/src/studio.ts';
import {startedJobs} from '../../apps/server/src/pipeline.ts';

const GOOD = `Data Engineer (New Grad)\nRequirements\nExperience with Python, SQL and Airflow data pipelines.\nBachelor's or Master's degree in Computer Science.\n0-2 years of experience.`;
const POSTDOC = `Postdoctoral Researcher\nRequirements\nPhD required in Computer Science. Postdoctoral appointment for two years.`;

test('The deck: ranking, Later, Skip, Undo, and Apply moving through the lanes', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9'; // no model: nothing here waits on one
  const db = database(':memory:'), store = new Store(db);
  for (const [c, t] of [['Acme', GOOD], ['Visa Co', GOOD + '\nWe sponsor H-1B visas for this role.'], ['Lab', POSTDOC]]) {
    store.enqueue('import', 'manual', c, {title: t.split('\n')[0], company: c, location: 'Boston, MA, US', text: t});
    await new Worker(store).run(store.claim('t')!);
  }
  const idOf = (c: string) => store.jobs().find(j => j.company === c)!.id, acme = idOf('Acme'), visa = idOf('Visa Co');
  const app = await createApp(store);
  const deck = async () => (await app.inject({url: '/api/v1/deck?n=5&where=us'})).json().cards.map((c: any) => c.company);
  const act = async (id: string, action: string) => (await app.inject({method: 'POST', url: `/api/v1/deck/${id}`, payload: {action}})).json();
  const lane = async () => (await app.inject({url: '/api/v1/deck/progress'})).json();
  try {
    // Found an hour apart, with no posting date: the order is when each was posted, not who sponsors.
    db.prepare('UPDATE jobs SET first_seen_at=? WHERE id=?').run(Date.now() - 3600000, visa);
    assert.deepEqual(await deck(), ['Acme', 'Visa Co'], 'the newest first, though the older one sponsors; the postdoc is checked as it is dealt and passed over');
    db.prepare('UPDATE jobs SET first_seen_at=? WHERE id=?').run(Date.now() + 1000, visa);
    assert.deepEqual(await deck(), ['Visa Co', 'Acme']);
    assert.equal(startedJobs(store).has(acme), false, 'viewing a card only checks fit');
    // Posted over 30 days ago (an evergreen listing the employer never took down): not dealt.
    db.prepare("UPDATE jobs SET first_seen_at=? WHERE id=?").run(Date.now() - 31 * 86400000, acme);
    assert.deepEqual(await deck(), ['Visa Co'], 'a 31-day-old posting is out');
    // Posted within: 24 hours, a week or a month.
    db.prepare("UPDATE jobs SET first_seen_at=? WHERE id=?").run(Date.now() - 3 * 86400000, acme);
    const dealt = async (posted: string) => (await app.inject({url: `/api/v1/deck?n=5&where=us&posted=${posted}`})).json().cards.map((c: any) => c.company);
    assert.deepEqual(await dealt('1d'), ['Visa Co'], 'found 3 days ago is not within 24 hours');
    assert.deepEqual(await dealt('7d'), ['Visa Co', 'Acme']);
    db.prepare("UPDATE jobs SET first_seen_at=? WHERE id=?").run(Date.now(), acme);
    await act(visa, 'later'); assert.deepEqual(await deck(), ['Acme', 'Visa Co'], 'Later: to the back');
    await act(visa, 'undo'); assert.deepEqual(await deck(), ['Visa Co', 'Acme']);
    await act(acme, 'skip'); assert.deepEqual(await deck(), ['Visa Co'], 'Skip: out');
    await act(acme, 'undo'); assert.deepEqual(await deck(), ['Visa Co', 'Acme']);
    const r = await act(visa, 'apply');
    assert.equal(r.status, 'working', 'prepared like Prepare: the resume is queued');
    // Every Apply is your pick: Truthful, and approved by rule when its lines are your approved wording.
    assert.equal(JSON.parse((db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='resume_mode' ORDER BY rowid DESC").get(visa) as any).d).mode, 'truthful');
    assert.ok(db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='deck_pick'").get(visa));
    assert.deepEqual(await deck(), ['Acme'], 'an applied job leaves the deck');
    let p = await lane();
    assert.equal(p.appliedToday, 1);
    // Lanes are Pipeline's stages (pipeline.ts): being written is Being prepared, with a spinner (working).
    assert.deepEqual(p.jobs.map((j: any) => [j.company, j.lane, j.working]), [['Visa Co', 'preparing', true]]);
    assert.ok(p.prepared.includes(visa), 'progress names prepared jobs, so a deck dealt earlier drops them (Inbox Prepare, Nov 23)');
    db.prepare("UPDATE tasks SET state='succeeded' WHERE kind='tailor' AND entity_id=?").run(visa);
    // A real draft on disk (Review resumes and Pipeline count only those), removed after the test.
    const dir = `data/test-deck-${process.pid}`; mkdirSync(join(ROOT, dir), {recursive: true}); writeFileSync(join(ROOT, dir, 'main.tex'), '%');
    writeFileSync(join(ROOT, dir, 'main.pdf'), '%PDF fixture');
    after(() => rmSync(join(ROOT, dir), {recursive: true, force: true}));
    store.event(visa, 'resume_drafted', {ok: true, fails: [], dir});
    p = await lane(); assert.deepEqual([p.jobs[0].lane, p.jobs[0].step], ['resume', 'Review and approve the resume.']);
    const tabIn = async () => (await app.inject({url: '/api/v1/applications'})).json().applications.find((a: any) => a.id === visa)?.tab;
    assert.equal(await tabIn(), p.jobs[0].lane, 'the same stage on Pipeline and the deck');
    store.event(visa, 'submitted', {});
    p = await lane(); assert.equal(p.jobs[0].lane, 'submitted'); assert.equal(await tabIn(), 'submitted');
    const v = store.job(visa)!; store.userState(visa, 'dismissed', (v as any).userRevision);
    assert.deepEqual([(await lane()).jobs[0]?.lane, await tabIn()], ['submitted', 'submitted'], 'dismissed after sending: still Submitted on both');
    store.event(acme, 'resume_drafted', {ok: true, fails: []});
    assert.deepEqual(await deck(), [], 'work started outside Prepare also leaves the deck');
    assert.equal((db.prepare('SELECT count(*) n FROM artifacts WHERE approved_at IS NOT NULL').get() as any).n, 0, 'nothing approved');
  } finally { await app.close(); db.close(); delete process.env.OLLAMA_URL; }
});
