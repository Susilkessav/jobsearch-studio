// F02 requirements card: required vs preferred from the posting's own headings, evidence and real gaps, constraints
// left to you, your corrections, boilerplate ignored, and a warning when the posting changed after drafting.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {requirementRoutes} from '../../apps/server/src/requirements.ts';

const JD = `About Acme
We build payroll software.
RESPONSIBILITIES
Build data pipelines in Python and Airflow that power payroll.
REQUIRED QUALIFICATIONS
Experience with Python and SQL.
Experience with Scala and Rust in production.
3+ years of professional software experience.
Strong problem-solving skills.
PREFERRED QUALIFICATIONS
Experience with Snowflake is a plus.
Acme is an Equal Opportunity Employer. Salary range $100k-$120k.`;

test('Requirements card from the posting, your corrections, and the posting-changed warning', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {title: 'Data Engineer', company: 'Acme', location: 'US', text: JD});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); requirementRoutes(app, store);
  const get = async () => (await app.inject({url: `/api/v1/jobs/${jobId}/requirements`})).json();
  try {
    let r = await get();
    const req = (t: string) => r.required.find((x: any) => x.line.startsWith(t));
    assert.deepEqual(r.required.map((x: any) => x.line.slice(0, 20)), ['Experience with Pyth', 'Experience with Scal', '3+ years of professi', 'Strong problem-solvi'], 'responsibilities and boilerplate are not requirements');
    assert.equal(req('Experience with Python').status, 'met'); assert.ok(req('Experience with Python').evidence.length > 0, 'names the fact behind it');
    assert.equal(req('Experience with Scala').status, 'gap');
    assert.deepEqual([req('3+ years').status, req('3+ years').constraints], ['check', ['years of experience']], 'years are yours to judge');
    assert.deepEqual(r.preferred.map((x: any) => x.line), ['Experience with Snowflake is a plus.']);
    // Your correction.
    await app.inject({method: 'PUT', url: `/api/v1/jobs/${jobId}/requirements/${req('Experience with Scala').key}`, payload: {verdict: 'ignore'}});
    r = await get(); assert.equal(req('Experience with Scala').status, 'ignored');
    assert.equal(r.jdChange, null, 'no draft yet');
    // Drafted, then the posting changes.
    store.event(jobId, 'resume_drafted', {ok: true});
    db.prepare("INSERT INTO job_versions (id,job_id,version_number,input_hash,title,normalized_json,created_at) SELECT 'v2',job_id,2,'h2',title,json_set(normalized_json,'$.description',?),? FROM job_versions WHERE job_id=?").run(JD.replace('Experience with Snowflake is a plus.', 'Experience with dbt is a plus.'), Date.now() + 1000, jobId);
    r = await get();
    assert.deepEqual([r.jdChange.draftedAgainst, r.jdChange.latest, r.jdChange.added, r.jdChange.removed], [1, 2, ['Experience with dbt is a plus.'], ['Experience with Snowflake is a plus.']]);
  } finally { await app.close(); db.close(); }
});
