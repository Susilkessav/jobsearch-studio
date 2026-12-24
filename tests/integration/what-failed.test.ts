// What failed in the week (docs/WHAT-FAILED.md): each fix, and the case it must leave alone.
import assert from 'node:assert/strict';
import test from 'node:test';
import {livesIn, slotOf} from '../../apps/server/src/answers.ts';
import {autoTick, companyLoad, enroll} from '../../apps/server/src/auto.ts';
import {database} from '../../apps/server/src/db.ts';
import {recheckStopped, saveAnswers} from '../../apps/server/src/forms.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

const DAY = 86400000;
async function studio(company = 'Example') {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', company, {url: `https://job-boards.greenhouse.io/${company}/jobs/123`, title: 'Data Engineer', company, location: 'Boston, MA', text: 'Python and SQL.'});
  await new Worker(store).run(store.claim('import')!);
  const job = store.jobs()[0].id;
  return {db, store, job, row: () => db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(job) as {state: string; reason: string | null}};
}

test('a resume dropped because the posting changed is written again once, then its row says why', async () => {
  const {db, store, job, row} = await studio();
  const last = () => db.prepare("SELECT id, state, input_key k FROM tasks WHERE kind='tailor' ORDER BY rowid DESC LIMIT 1").get() as {id: string; state: string; k: string};
  const fails = (message: string) => { store.fail(store.claim('writer')!, message); autoTick(store); };
  try {
    enroll(store, job, 'APPLY'); store.enqueue('tailor', job, 'first'); const first = last().id;
    fails('The posting, knowledge base or draft changed during generation. Review the current version before trying again.');
    assert.deepEqual([last().k, last().state, row().reason], [`again:${first}`, 'queued', null]);
    autoTick(store);
    assert.equal((db.prepare("SELECT count(*) n FROM tasks WHERE kind='tailor'").get() as any).n, 2, 'one more, not one a tick');
    fails('The posting, knowledge base or draft changed during generation. Review the current version before trying again.');
    assert.equal(last().k, `again:${first}`, 'never a third by itself');
    assert.match(row().reason!, /^Its resume wasn't written: .*Open the job to write it again\.$/);
    store.event(job, 'resume_drafted', {dir: 'x', ok: true}); autoTick(store);
    assert.match(row().reason!, /^Approve its resume draft/, 'a draft that came after replaces the reason');
  } finally { db.close(); }
});

test('where you live: answered for one clear place, asked for anything else', () => {
  const home = {city: 'Boston', state: 'Massachusetts', stateCode: 'MA', country: 'United States'};
  const say = (label: string) => slotOf(label)?.slot === 'lives_in' ? livesIn(home, label) : null;
  for (const [label, want] of [
    ['Do you currently reside in Houston, TX?', 'No'], ['Are you located in the US?', 'Yes'], ['Are you located in the US or Canada?', 'Yes'],
    ['Do you currently reside within the continental United States?', 'Yes'], ['Do you reside in the San Diego area?', 'No'],
    ['Are you currently based in the greater San Francisco / Bay Area?', 'No'], ['Are you located in Boston, MA?', 'Yes'], ['Do you live in Massachusetts?', 'Yes'],
    // Another town in your state, a choice, a condition, an unknown place or the other way round: yours to answer.
    ['Do you live in Worcester, MA?', null], ['Are you located in either the San Francisco Bay or New York City Area?', null],
    ['Are you located in or willing to relocate to the SF Bay Area?', null], ['Are you located in the San Francisco-area and/or willing to relocate?', null],
    ['Are you currently located outside of Seattle, Washington?', null], ['Are you located in London?', null], ['Are you located in the country where this role is based?', null],
    ['Are you located within 50 miles of Austin, TX?', null], ['Are you legally residing in the United States?', null],
  ] as const) assert.equal(say(label), want, label);
});

test('a board that has listed no jobs for 3 days is checked once a day; a newer one is tried again soon', async () => {
  const {db, store} = await studio();
  const empty = 'Unexpected empty board requires review; existing jobs preserved.';
  const run = (id: string, since: number) => {
    db.prepare("INSERT INTO sources (id,source_key,connector,config_json,access_state,coverage_kind,scope_key,interval_seconds,next_due_at,last_success_at,created_at) VALUES (?,?,'lever','{}','enabled','inventory',?,10800,?,?,?)")
      .run(id, id, id, Date.now(), Date.now() - since, Date.now());
    const task = store.enqueue('collect', id, 'x'); store.fail(store.claim('c')!, empty);
    return {...db.prepare("SELECT state, json_extract(last_error_json,'$.message') say FROM tasks WHERE id=?").get(task) as any, next: (db.prepare('SELECT next_due_at n FROM sources WHERE id=?').get(id) as any).n - Date.now()};
  };
  try {
    const old = run('old', 10 * DAY), fresh = run('fresh', DAY);
    assert.equal(old.state, 'failed'); assert.ok(old.next > DAY - 60000); assert.match(old.say, /^This board has listed no jobs since .* checked once a day\.$/);
    assert.equal(fresh.state, 'queued'); assert.equal(fresh.say, empty);
  } finally { db.close(); }
});

test('an application stopped on questions is looked at again after you answer, never for another reason or twice a day', async () => {
  const {db, store, job, row} = await studio('Mine'), get = async () => ({items: []});
  const stop = (reason: string, ago: number) => db.prepare("UPDATE auto_apply SET state='left_for_you', reason=?, updated_at=? WHERE job_id=?").run(reason, Date.now() - ago, job);
  try {
    store.event(job, 'form_schema', {board: 'Mine', ghId: '123', fetchedAt: Date.now(), fields: [{id: 'why', label: 'Why this company?', type: 'textarea', required: true, section: 'question'}]});
    enroll(store, job, 'APPLY');
    const asks = '1 required question is still empty; 1 question needs your answer';
    stop(asks, 14 * DAY); assert.deepEqual(await recheckStopped(store, {get}), [], 'nothing answered since');
    saveAnswers(store, job, [{id: 'why', label: 'Why this company?', value: 'The role fits my data engineering work.'}]);
    stop(asks, 3600000); db.prepare('UPDATE job_answers SET updated_at=?').run(Date.now()); assert.deepEqual(await recheckStopped(store, {get}), [], 'stopped within the day');
    stop(`${asks}; Company limit: you have 2 Mine applications already (A; B).`, 14 * DAY); assert.deepEqual(await recheckStopped(store, {get}), [], 'the limit is your choice');
    stop(asks, 14 * DAY); assert.deepEqual(await recheckStopped(store, {get}), [job]); assert.equal(row().state, 'scheduled');
  } finally { db.close(); }
});

test('the company limit skips Clera, which hides the employer, and lets go what it held; Weekday and employers stay limited', async () => {
  for (const company of ['Clera', 'Weekday', 'Mine']) {
    const {db, store, job, row} = await studio(company);
    try {
      for (const n of [1, 2]) {
        store.enqueue('import', 'manual', `${company}${n}`, {url: `https://job-boards.greenhouse.io/${company}/jobs/99${n}`, title: `Analyst ${n}`, company, location: 'Boston, MA', text: `SQL ${n}.`});
        await new Worker(store).run(store.claim('import')!);
        store.event(store.jobs().find(j => j.title === `Analyst ${n}`)!.id, 'submitted', {});
      }
      enroll(store, job, 'APPLY');
      db.prepare("UPDATE auto_apply SET state='left_for_you', reason='Company limit: you have 2 applications already (A; B).' WHERE job_id=?").run(job);
      autoTick(store);
      const load = companyLoad(store, job);
      assert.equal(load.others.length, 2);
      assert.deepEqual([company, load.over, row().state], [company, company !== 'Clera', company === 'Clera' ? 'waiting_resume' : 'left_for_you']);
    } finally { db.close(); }
  }
});
