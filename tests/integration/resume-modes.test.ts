// Resume modes: your default and a job's own choice reach the generator (mode.json beside the JD); a draft records
// its mode and keyword coverage; Review resumes can show the draft before it when that was another mode; and
// "I've used it, here" adds a posting term to one fact, never one your KB says you have not used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, relative} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {studio, tailor, resumeMode, addSkill, ROOT} from '../../apps/server/src/studio.ts';

test('Resume modes: default and per-job choice reach the generator; drafts carry mode and coverage; the earlier mode is comparable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'modes-')), db = database(':memory:'), store = new Store(db), app = Fastify();
  try {
    store.enqueue('import', 'manual', 'm', {title: 'Data Engineer', company: 'Example', location: 'Boston, MA', text: 'Requirements\nPython and SQL pipelines on Snowflake.'});
    await new Worker(store).run(store.claim('t')!); const job = store.jobs()[0];
    studio(app, store, undefined as any, dir);
    assert.equal(resumeMode(store, job.id), 'balanced', 'the default is how drafts were written before modes');
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/resume/mode', payload: {mode: 'truthful'}})).json().mode, 'truthful');
    assert.equal(resumeMode(store, job.id), 'truthful', 'your default applies to a job that has not chosen');
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/resume/mode', payload: {mode: 'reckless'}})).statusCode, 400);

    // A fake generator: reads the mode it was given, writes a draft with that mode and a coverage figure.
    const draft = () => tailor(store, job.id, dir, async (input, output) => {
      const mode = JSON.parse(readFileSync(join(dirname(input), 'mode.json'), 'utf8'));
      writeFileSync(join(output, 'main.tex'), `tex ${mode}`); writeFileSync(join(output, 'main.pdf'), `pdf ${mode}`);
      writeFileSync(join(output, 'checks.json'), JSON.stringify({ok: true, polish: {}, bullets: [], mode, coverage: {of: 10, onPage: mode === 'aggressive' ? 9 : 6, missing: []}}));
    });
    const first = await draft();
    assert.deepEqual([first.mode, first.coverage.onPage], ['truthful', 6]);

    const chose = (await app.inject({method: 'PUT', url: `/api/v1/jobs/${job.id}/resume/mode`, payload: {mode: 'aggressive'}})).json();
    assert.ok(chose.taskId, 'choosing a mode on a job writes a new draft');
    assert.equal(resumeMode(store, job.id), 'aggressive', "the job's choice wins over your default");
    const second = await draft();
    assert.deepEqual([second.mode, second.coverage.onPage], ['aggressive', 9]);

    // Review resumes: the current draft, and the one before it because it was another mode; both PDFs are served.
    const [item] = (await app.inject({url: '/api/v1/resumes/queue'})).json().items;
    assert.deepEqual([item.mode, item.coverage.onPage, item.prev.mode, item.prev.coverage.onPage], ['aggressive', 9, 'truthful', 6]);
    assert.equal((await app.inject({url: `/api/v1/jobs/${job.id}/draft.pdf`})).body, 'pdf aggressive');
    assert.equal((await app.inject({url: `/api/v1/jobs/${job.id}/draft.pdf?prev=1`})).body, 'pdf truthful');
    assert.equal(((await app.inject({url: `/api/v1/jobs/${job.id}/resume`})).json()).mode, 'aggressive');
    // Keywords lists the facts a missing term can be added to.
    const k = (await app.inject({url: `/api/v1/jobs/${job.id}/keywords`})).json();
    assert.ok(k.facts.length > 0 && k.facts.every((f: any) => f.id && f.where && f.how));
    for (const d of [first, second]) rmSync(join(ROOT, d.dir), {recursive: true, force: true});
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('A redraft says when it is being written or why it failed, and a second press adds no second draft', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'redraft-')), db = database(':memory:'), store = new Store(db), app = Fastify();
  let made: any;
  try {
    store.enqueue('import', 'manual', 'm', {title: 'Data Engineer', company: 'Example', location: 'Boston, MA', text: 'Requirements\nPython and SQL pipelines.'});
    await new Worker(store).run(store.claim('t')!); const job = store.jobs()[0];
    db.prepare("DELETE FROM tasks WHERE state='queued'").run(); // the import's own triage isn't part of this
    studio(app, store, undefined as any, dir);
    made = await tailor(store, job.id, dir, async (_input, output) => {
      writeFileSync(join(output, 'main.tex'), 'tex'); writeFileSync(join(output, 'main.pdf'), 'pdf');
      writeFileSync(join(output, 'checks.json'), JSON.stringify({ok: true, polish: {}, bullets: [], mode: 'balanced'}));
    });
    const item = async () => (await app.inject({url: '/api/v1/resumes/queue'})).json().items[0];
    const choose = async (mode: string) => (await app.inject({method: 'PUT', url: `/api/v1/jobs/${job.id}/resume/mode`, payload: {mode}})).json().taskId;
    const drafts = () => (db.prepare("SELECT count(*) n FROM tasks WHERE kind='tailor'").get() as any).n;
    assert.deepEqual([(await item()).writing, (await item()).redraftError], [false, null]);

    const first = await choose('aggressive');
    assert.equal(await choose('aggressive'), first, 'pressed twice: the same draft');
    assert.equal(await choose('truthful'), first, 'one still waiting reads the mode when it starts');
    assert.deepEqual([drafts(), resumeMode(store, job.id), (await item()).writing], [1, 'truthful', true]);

    const task = store.claim('t')!;
    assert.equal(task.id, first);
    assert.equal(await choose('truthful'), first, 'already being written in this mode');
    assert.notEqual(await choose('balanced'), first, 'another mode while one is being written is a new draft');
    assert.equal(drafts(), 2);
    db.prepare("DELETE FROM tasks WHERE state='queued'").run();
    store.fail(task, 'The new résumé did not pass its checks. [K-01]');
    assert.equal((await item()).writing, false);
    assert.match((await item()).redraftError, /K-01/, 'the failure is shown beside the draft that was kept');
    // A draft or edit since then is newer news than the failure.
    await new Promise(r => setTimeout(r, 5));
    store.event(job.id, 'resume_edited', {ok: true, fails: [], warnings: []});
    assert.equal((await item()).redraftError, null);
  } finally { if (made) rmSync(join(ROOT, made.dir), {recursive: true, force: true}); await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test("I've used it, here: a known term joins one fact's skills with where it came from; a never-used or unknown term is refused", () => {
  const dict = {SKILL_DICT: {kafka: ['kafka'], spark: ['spark'], ssis: ['ssis']}, KNOWN_GAPS: new Set(['ssis'])};
  const facts = () => ({facts: [{id: 'a', role: 'r', skills: ['python']}, {id: 'b', role: 'r', skills: ['sql']}]});
  const out = addSkill(facts(), 'kafka', 'b', dict, '2026-11-17');
  assert.deepEqual(out.facts[1].skills, ['sql', 'kafka']);
  assert.deepEqual(out.facts[1].skills_added, [{term: 'kafka', on: '2026-11-17', by: 'you, keywords tab'}]);
  assert.deepEqual(out.facts[0].skills, ['python'], 'only the fact you picked');
  assert.equal(addSkill(out, 'kafka', 'b', dict).facts[1].skills.length, 2, 'adding it twice changes nothing');
  assert.throws(() => addSkill(facts(), 'ssis', 'a', dict), /haven't used/);
  assert.throws(() => addSkill(facts(), 'cobol', 'a', dict), /isn't a skill Studio knows/);
  assert.throws(() => addSkill(facts(), 'spark', 'zzz', dict), /No such fact/);
});
