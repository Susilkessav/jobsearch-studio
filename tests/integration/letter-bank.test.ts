// Steady applying phase 4 (docs/archive/STEADY-APPLYING.md): letters by default, from a bank. One letter per role
// family, approved once, with {{Company}} and {{Role}}; a job whose form takes a letter gets it with its own names,
// approved, and Fill can attach it. Never on a posting that forbids AI help, never over a letter of the job's own, and
// an edit to the bank needs approval again.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {cover} from '../../apps/server/src/cover.ts';

const JD = 'Data Engineer I. You will build Airflow pipelines in Python and SQL. 1 year of experience.';
const BANK = [
  "{{Company}}'s plan to run its reporting on Airflow pipelines written in Python and SQL is the data work I want to own next as your {{Role}}. I finished an MS in Data Analytics and Policy at Example State, and at Copperfern I cut failed loads 31% across 9 nightly Airflow workflows.",
  "Those failures looked random until I compared 5 weeks of failed runs by depot, hour and error. The pattern pointed at a clock change and not at slow depots, so I stored scan times in UTC and the lost parcel scans came back. Later I moved 7 PySpark pipelines to Databricks for 18M+ parcel scans a day, and I learned to treat schema checks and retries as part of the pipeline from the first commit.",
  "Your team wants pipelines in Python and SQL that stay reliable as the data grows, and that is the work I have been doing every week. I would welcome a conversation about the role and how I could help. Thank you for reading.",
].join('\n\n');

test('the letter bank: approve once, every data job gets its letter with its own names; never AI-ban or over its own', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bank-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), app = Fastify();
  // The model writes to a stand-in employer and title (it rewrote "{{Company}}"); Studio puts the placeholders back.
  let told: string[] = [];
  cover(app, store, {draft: async (_job: any, _o?: string, _m?: string, extra: string[] = []) => { told = extra; return {text: BANK.replaceAll('{{Company}}', 'Northwind Labs').replaceAll('{{Role}}', 'Data Engineer'), checks: {} as any, facts: []}; }}, dir);
  const add = async (company: string, text = JD) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer I', company, location: 'Chicago, IL', text});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  const bankOf = async () => (await app.inject({url: '/api/v1/letter-bank'})).json().families.find((f: any) => f.family === 'data');
  const fromBank = async (id: string) => (await app.inject({method: 'POST', url: `/api/v1/jobs/${id}/cover/bank`, payload: {}})).json();
  try {
    const initech = await add('Initech'), banned = await add('Hooli', JD + ' The use of AI tools during applications is strictly prohibited.');
    assert.match((await fromBank(initech)).why, /No approved bank letter/, 'nothing until you approve one');

    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/letter-bank', payload: {family: 'data', text: BANK.replace("{{Company}}'s", 'Your')}})).statusCode, 422, 'it must name the company');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/letter-bank/draft', payload: {family: 'data'}})).statusCode, 200);
    let f = await bankOf(); assert.equal(f.approved, false); assert.deepEqual(f.checks.fails, []); assert.equal(f.text, BANK, 'placeholders back where the names were');
    assert.match(told.join(' '), /MANY employers/, 'told to name nothing that belongs to one posting');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/letter-bank/approve', payload: {family: 'data', textSha: f.textSha}})).statusCode, 200);
    assert.equal((await bankOf()).approved, true);

    const r = await fromBank(initech);
    assert.equal(r.ok, true, JSON.stringify(r));
    const letter = (await app.inject({url: `/api/v1/jobs/${initech}/cover`})).json();
    assert.match(letter.text, /^Initech's plan .* as your Data Engineer I\./);
    assert.ok(letter.approved, 'every word but the names was approved by you, so it is approved with them');
    assert.ok((await app.inject({url: `/api/v1/documents?jobId=${initech}`})).json().documents.some((d: any) => d.name === 'cover-letter'), 'Fill can attach it');
    assert.match((await fromBank(initech)).why, /already has its own letter/, 'once per job');
    assert.match((await fromBank(banned)).why, /forbids AI tools/);

    // A number in the job's title ("New Grad 2027") is the posting's, not a claim of yours.
    const grad = await add('Umbrella'); db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.title','Data Engineer, New Grad 2027') WHERE job_id=?").run(grad);
    assert.equal((await fromBank(grad)).ok, true);
    // A form read with no letter upload gets none.
    const plain = await add('Globex'); store.event(plain, 'form_schema', {fields: [{id: 'first_name', label: 'First Name', type: 'text'}]});
    assert.match((await fromBank(plain)).why, /doesn't take a cover letter/);

    // Editing the bank letter needs your approval again.
    await app.inject({method: 'PUT', url: '/api/v1/letter-bank', payload: {family: 'data', text: BANK.replace('Thank you for reading.', 'Thank you for your time.')}});
    assert.equal((await bankOf()).approved, false);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});
