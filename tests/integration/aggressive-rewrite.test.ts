// Aggressive drafts: a rewrite is checked before the page is built. Here a stand-in for the local model always answers
// with an invented number and "Python-based"; every such rewrite is turned back at the pre-check (no page build), the
// model is told why, and the draft that lands is the checked one with your bullets as written.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

test('Aggressive: rewrites that invent a number are stopped before the page is built; the model is told why', async () => {
  const prompts: string[] = [];
  const ollama = createServer((req, res) => {
    let body = ''; req.on('data', d => body += d); req.on('end', () => {
      if (req.url === '/api/tags') return void res.end('{"models":[]}');
      prompts.push(JSON.parse(body).messages[0].content);
      res.end(JSON.stringify({message: {content: 'Built 999 Python-based pipelines with Kafka, SageMaker and Lambda'}}));
    });
  });
  await new Promise<void>(r => ollama.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'aggr-')), input = join(dir, 'in');
  try {
    mkdirSync(input);
    // A posting whose draft leaves some terms your facts back out of the bullets, so Aggressive aims at them.
    writeFileSync(join(input, 'jd.txt'), 'Machine Learning Engineer\nAcme\nRequirements\nPython, PyTorch, SageMaker, Lambda, S3, Docker, FastAPI, REST APIs, MLOps, model deployment, AWS.\n');
    writeFileSync(join(input, 'mode.json'), '"aggressive"');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(input, 'jd.txt'), join(dir, 'out')],
      {env: {...process.env, OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`}, timeout: 240000}).catch(() => null);
    const c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    assert.equal(c.mode, 'aggressive');
    assert.ok(c.polish.tried > 0, 'some bullets were aimed at terms no bullet said');
    assert.equal(c.polish.accepted, 0);
    assert.ok(c.polish.results.length > 0 && c.polish.results.every((r: any) => r.why.some((w: string) => w.startsWith('precheck: '))), 'no rewrite reached a page build');
    assert.ok(c.polish.results.some((r: any) => r.why.some((w: string) => /adds the number\(s\) 999/.test(w))));
    assert.ok(prompts.some(p => /Your last attempt was rejected: .*999/.test(p)), 'the next round is told why');
    // What is the same for every bullet comes first (the task, then who reads it), the bullet after, so Ollama reuses
    // the start it just processed.
    const start = (p: string) => p.slice(0, p.indexOf('Current bullet:'));
    assert.ok(prompts.length > 1 && prompts.every(p => start(p).includes('Who reads this resume') && start(p) === start(prompts[0])), 'every polish prompt opens with the task and its reader');
    assert.equal(readFileSync(join(dir, 'out', 'main.tex'), 'utf8').includes('999'), false, 'the draft that lands has none of it');
    assert.equal(c.ok, true);
  } finally { ollama.close(); rmSync(dir, {recursive: true, force: true}); }
});
