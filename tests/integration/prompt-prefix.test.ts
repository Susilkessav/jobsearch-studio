// A job's model prompts start the same way (you, then the posting, then the task), so Ollama can reuse the part it
// already processed: the cover letter, the written answers and the option picks for one job share their opening.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {draftLetter} from '../../apps/server/src/cover.ts';
import {kbForModels, suggest} from '../../apps/server/src/answers.ts';
import {useModels} from '../../apps/server/src/models.ts';

test('cover letter, written answers and option picks for one job share the KB-first prompt opening', async () => {
  const prompts: string[] = [];
  const ollama = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const content = JSON.parse(b).messages[0].content as string; prompts.push(content);
    res.end(JSON.stringify({message: {role: 'assistant', content: /"letter"/.test(content) ? '{"letter":"One.\\n\\nTwo.\\n\\nThree."}' : '{"answers":[]}'}}));
  }); });
  await new Promise<void>(r => ollama.listen(0, '127.0.0.1', r)); useModels(null);
  const url = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  const job = {id: 'j1', company: 'Example', title: 'Data Engineer', description: 'Build Python and SQL pipelines for analytics. '.repeat(20)} as any;
  try {
    await draftLetter(job, url, 'm').catch(() => {});
    const rows: any[] = [{id: 'w', label: 'Why do you want to work at Example?', status: 'ask', source: null}, {id: 'o', label: 'Do you have experience with Airflow?', status: 'ask', source: null}];
    await suggest(rows, [{id: 'w', type: 'textarea'}, {id: 'o', type: 'select', options: ['Yes', 'No']}] as any, job, url, 'm');
    const kb = `KNOWLEDGE BASE:\n${kbForModels()}`, withJob = `${kb}\n\nJOB DESCRIPTION (Data Engineer at Example):\n${job.description.slice(0, 4000)}`;
    assert.ok(prompts.length >= 3, `prompts: ${prompts.length}`);
    for (const p of prompts) assert.ok(p.startsWith(kb), 'every prompt opens with the KB');
    assert.ok(prompts.filter(p => p.startsWith(withJob)).length >= 2, 'the letter and the written answers also share the posting');
  } finally { ollama.close(); }
});
