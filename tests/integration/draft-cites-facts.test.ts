// A written answer grounded by citing fact ids: the model answered "In three bullet points, share … exceptional
// ability" with three strong bullets and evidence "[copperfern.scan-volume], …" instead of a quote, and the draft was
// discarded. A cited fact the model was given, whose wording the answer uses, grounds it; a cited id the answer doesn't
// use still doesn't.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

const JD = 'Data Engineer\nRequirements\nPython, Spark and Databricks pipelines on Azure\nSQL';
const Q = "In three bullet points, share how you've demonstrated evidence of exceptional ability";
const GOOD = '- I moved 7 PySpark data pipelines to Azure Synapse and Databricks.\n- I took in 18M+ parcel scans a day on those pipelines.\n- I kept loads on time 99.5% of nights.';
const UNUSED = '- I ship careful work.\n- I learn new tools quickly.\n- I help my team finish on time.';

test('Studio draft: evidence by fact id grounds the draft only when the answer uses that fact', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9';
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'Acme', {title: 'Data Engineer', company: 'Acme', location: 'Boston, MA, US', text: JD});
  await new Worker(store).run(store.claim('t')!);
  const jobId = store.jobs()[0].id;
  store.event(jobId, 'form_schema', {ats: 'ashby', board: 'acme', fetchedAt: Date.now(), fields: [{id: 'ex', label: Q, type: 'textarea', required: true, section: 'question'}]});
  let answer = GOOD, evidence = '[copperfern.scan-volume]'; const prompts: string[] = [];
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { prompts.push(JSON.parse(b).messages[0].content);
    res.end(JSON.stringify({message: {content: JSON.stringify({answers: [{id: 'ex', answer, evidence}]})}})); }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  process.env.OLLAMA_URL = `http://127.0.0.1:${(srv.address() as any).port}`;
  const app = await createApp(store);
  try {
    const d = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/draft`, payload: {id: 'ex'}})).json();
    assert.equal(d.value, GOOD); assert.match(d.note, /Drafted from your facts \(copperfern\.scan-volume\)/);
    assert.match(prompts[0], /N bullet points, give exactly N lines/);
    // Its own wording grounds it even when the model names an unrelated source ("why are you leaving").
    answer = GOOD; evidence = 'not a quote of anything';
    const own = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/draft`, payload: {id: 'ex'}})).json();
    assert.equal(own.value, GOOD);
    // A "Why Acme?" answer that is mostly about the company, resting on one cited fact it uses (one employer).
    answer = 'Acme runs its data platform on Spark and Databricks pipelines on Azure, and that is the work I want next. I moved 7 PySpark data pipelines to Azure Synapse and Databricks. Your team needs those pipelines to grow with the business.';
    evidence = '[copperfern.scan-volume]';
    const why = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/draft`, payload: {id: 'ex'}})).json();
    assert.equal(why.value, answer, why.note); assert.match(why.note, /copperfern\.scan-volume/);
    answer = UNUSED; evidence = '[copperfern.scan-volume]';
    const bad = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/draft`, payload: {id: 'ex'}})).json();
    assert.equal(bad.value, null); assert.match(bad.note, /no fact of yours backs|didn't rest on anything/);
  } finally { srv.close(); await app.close(); db.close(); delete process.env.OLLAMA_URL; }
});
