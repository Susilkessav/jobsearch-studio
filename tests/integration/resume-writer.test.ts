// KB rebuild phase 3: with --write, every bullet is written fresh from its work item's whole story, checked
// like any other line, and a slot whose versions all fail keeps its approved line. A stand-in for Ollama plays the
// model: it answers with the approved line it was shown, except for one item, where it invents a number.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

test('the writer writes every slot from its story, keeps what passes, and falls back to the approved line', async () => {
  const prompts: string[] = [];
  const ollama = createServer((req, res) => {
    let body = ''; req.on('data', d => body += d); req.on('end', () => {
      if (req.url === '/api/tags') return void res.end('{"models":[]}');
      const p = JSON.parse(body).messages[0].content; prompts.push(p);
      const approved = (/A line you approved for this work, for tone and density only \(write a new one, don't reuse its wording\): (.*)/.exec(p) || [])[1] || '';
      // The Copperfern failure story gets only invented numbers back: the checks must refuse them all.
      const content = /Compared failed runs by hour/.test(p) ? 'Cut failures 99% across 77 workflows by rewriting every Airflow DAG from scratch.'
        : approved;
      res.end(JSON.stringify({message: {content}}));
    });
  });
  await new Promise<void>(r => ollama.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'writer-'));
  try {
    writeFileSync(join(dir, 'jd.txt'), 'Data Engineer\nAcme\nBoston, MA\n\nRequirements\nPython, SQL and Airflow data pipelines; Spark and Databricks.\nData quality with Great Expectations; CI/CD.\nPreferred tools\nAWS Glue, Redshift, IAM and Django.\n');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(dir, 'jd.txt'), join(dir, 'out'), '--write'],
      {env: {...process.env, OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as any).port}`}, timeout: 600000}).catch(() => null);
    const c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8')), tex = readFileSync(join(dir, 'out', 'main.tex'), 'utf8');
    assert.equal(c.ok, true, c.fails.join(' | '));
    assert.ok(c.written.tried >= 15, `every slot is written (${c.written.tried})`);
    assert.ok(c.written.kept > 0 && c.bullets.some((b: any) => b.written), 'lines that pass are kept and marked written');
    assert.ok(c.written.fallback >= 1, 'the invented one falls back');
    assert.ok(!tex.includes('99\\%') && !tex.includes('77 workflows'), 'no invented number reaches the page');
    assert.doesNotMatch(tex, /\b(Django|Glue|Redshift|IAM)\b/i, 'research and JD gaps never enter resume SKILLS or bullets');
    assert.match(tex, /% f:copperfern\.late-scan/, 'its approved line stands');
    const story = prompts.find(p => p.includes('Compared failed runs by hour')) || '';
    assert.match(story, /The problem: /, 'the prompt carries the story, not only the line');
    assert.match(story, /Never contradict this: Regional freight network/, "and the employer's standing limits");
    assert.match(story, /words \(\d+ to \d+ characters\)/, 'and a word count that fills one line');
    assert.ok(prompts.every(p => p.includes("Match the posting's required responsibilities before preferred tools")),
      'every writer prompt receives the shared evidence rules');
    assert.ok(prompts.every(p => p.includes('STAR (Situation, Task, Action, Result)')
      && p.includes('purpose, never an achieved result')),
      'fresh writing receives the same STAR policy without inventing results');
    assert.ok(prompts.every(p => p.includes('learning targets are not candidate facts')),
      'learning targets cannot be presented to the writer as qualifications');
  } finally { ollama.close(); rmSync(dir, {recursive: true, force: true}); }
});
