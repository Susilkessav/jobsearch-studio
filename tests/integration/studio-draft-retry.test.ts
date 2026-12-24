// Owner: a pressed ✦ Studio draft whose claim no fact backs was discarded with no second try, and "What has been
// your favorite project or proudest accomplishment?" was never drafted (taken as a taste question). Now the draft is
// rewritten once with the problem named, and a favorite project is drafted from your facts; a favorite book is still yours.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

const JD = 'Data Engineer\nRequirements\nPython, Spark and Databricks pipelines on Azure\nSQL';
const BAD = 'I built a quantum compiler in Rust for satellite firmware that every launch now uses.';
const GOOD = 'I moved 7 PySpark data pipelines to Azure Synapse and Databricks.';

test('Studio draft: an unbacked claim is rewritten once; a favorite project is drafted, a favorite book is not', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'Acme', {title: 'Data Engineer', company: 'Acme', location: 'Boston, MA, US', text: JD});
  await new Worker(store).run(store.claim('t')!);
  const jobId = store.jobs()[0].id;
  const fields = [{id: 'ui', label: "Describe the most impactful work you've built and how you built it technically.", type: 'textarea', required: true, section: 'question'},
    {id: 'fav', label: 'What has been your favorite project or proudest accomplishment? Why?', type: 'textarea', required: true, section: 'question'},
    {id: 'book', label: "What's your favorite book?", type: 'textarea', required: true, section: 'question'}];
  store.event(jobId, 'form_schema', {ats: 'ashby', board: 'acme', fetchedAt: Date.now(), fields});
  const prompts: string[] = [];
  // The first answer to a question claims made-up work; a rewrite request (it names the problem) gets the true one.
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const p = JSON.parse(b).messages[0].content as string; prompts.push(p);
    const id = /"id":"fav"/.test(p) ? 'fav' : 'ui', answer = /no fact of yours backs/.test(p) ? GOOD : BAD;
    res.end(JSON.stringify({message: {content: JSON.stringify({answers: [{id, answer, evidence: '[copperfern.scan-volume]'}]})}})); }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  process.env.OLLAMA_URL = `http://127.0.0.1:${(srv.address() as any).port}`;
  const app = await createApp(store);
  const draft = async (id: string) => (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/application/draft`, payload: {id}})).json();
  try {
    const ui = await draft('ui');
    assert.equal(ui.value, GOOD, ui.note); assert.equal(prompts.length, 2, 'one rewrite, not two');
    assert.match(prompts[1], /quantum compiler/, 'the rewrite names the unbacked sentence');
    const fav = await draft('fav');
    assert.equal(fav.value, GOOD, fav.note);
    const n = prompts.length, book = await draft('book');
    assert.equal(book.value, null); assert.equal(book.opinion, true); assert.equal(prompts.length, n, 'the model is not asked');
  } finally { srv.close(); await app.close(); db.close(); delete process.env.OLLAMA_URL; }
});
