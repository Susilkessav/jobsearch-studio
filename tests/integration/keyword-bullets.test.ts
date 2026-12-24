// A keyword you tick in Keywords goes into the bullet whose fact backs it, in any entry: deep learning is backed by
// Quillon and Brightkelp, not the lead job, and Balanced used to rewrite only the lead job's bullets, so it reached SKILLS only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const KB = JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8'));
const deep = new Set(KB.facts.filter((f: any) => f.skills.includes('deep learning')).map((f: any) => f.id)); // Quillon and Brightkelp, not the lead job

test('Balanced: a ticked keyword backed only by a project is aimed at that project bullet, not left to SKILLS', async () => {
  const prompts: string[] = [];
  const ollama = createServer((req, res) => {
    let body = ''; req.on('data', d => body += d); req.on('end', () => {
      if (req.url === '/api/tags') return void res.end('{"models":[]}');
      prompts.push(JSON.parse(body).messages[0].content);
      res.end(JSON.stringify({message: {content: 'Built 999 Python-based pipelines with Kafka, SageMaker and Lambda'}})); // always turned back: the draft stays checked
    });
  });
  await new Promise<void>(r => ollama.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'kwb-')), input = join(dir, 'in');
  try {
    mkdirSync(input);
    writeFileSync(join(input, 'jd.txt'), 'Data Scientist\nAcme\nRequirements\nPython, SQL, Airflow, Spark, deep learning, machine learning, LLMs.\n');
    writeFileSync(join(input, 'must.json'), JSON.stringify(['deep learning']));
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(input, 'jd.txt'), join(dir, 'out')],
      {env: {...process.env, OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`}, timeout: 240000}).catch(() => null);
    const c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    const aimed = c.polish.results.filter((r: any) => deep.has(r.fact));
    assert.ok(aimed.length > 0, 'a bullet whose fact backs deep learning was rewritten toward it');
    assert.ok(prompts.some(p => /exact JD terms[^\n]*deep learning/i.test(p)));
    assert.ok(aimed.some((r: any) => r.round === 2), 'a ticked keyword gets a third try');
    assert.equal(c.ok, true);
  } finally { ollama.close(); rmSync(dir, {recursive: true, force: true}); }
});
