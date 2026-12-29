// A rewrite that is only too long is cut down, not thrown away. A stand-in model answers every bullet with a true
// sentence that runs past the line, then, asked to shorten it, with one that fits. And a line's length is measured as
// printed, by the template: capitals and m's take more room than l's and i's, and larger type leaves less of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const require = createRequire(import.meta.url);
const {lineFill} = require('../../resume/line-width.js'), {layout} = require('../../resume/kb/where.js');
const page = (name: string) => layout(readFileSync(`resume/templates/${name}.tex`, 'utf8'));

test('a line is measured by its letters and the template, not a number of characters', () => {
  const compact = page('compact'), roomy = page('roomy');
  assert.ok(lineFill('l'.repeat(140), compact) < 0.7);
  assert.ok(lineFill('M'.repeat(140), compact) > 1.5);
  assert.deepEqual([compact.size, page('classic').size, roomy.size], [9, 10, 10.8]);
  assert.ok(lineFill('a true line', roomy) > lineFill('a true line', compact) * 1.2);
  const own = layout('\\documentclass[11pt,letterpaper]{article}\n\\usepackage[left=1in, right=1in]{geometry}');
  assert.deepEqual([own.size, own.line], [11, 457], "your own LaTeX's type size and margins");
});

const FILLER = ' as part of the regular day to day work there, week after week';
for (const template of ['compact', 'classic']) test(`${template}: a rewrite that is only too long is cut down and kept`, async () => {
  const prompts: string[] = [];
  const ollama = createServer((req, res) => {
    let body = ''; req.on('data', d => body += d); req.on('end', () => {
      if (req.url === '/api/tags') return void res.end('{"models":[]}');
      const p: string = JSON.parse(body).messages[0].content; prompts.push(p);
      // The bullet as it is with the wanted term added, plus words that say nothing new; the cut drops those words.
      const now = /^Current bullet: (.*)$/m.exec(p)?.[1] || '', want = /exact JD terms where the fact supports them: ([^,.\n]+)/.exec(p)?.[1] || '';
      const content = p.startsWith('Shorten this') ? p.split('\n').at(-1)!.replaceAll(FILLER, '')
        : now.replace(/\.?$/, ` in ${want}${FILLER.repeat(template === 'compact' ? 1 : 3)}.`);
      res.end(JSON.stringify({message: {content: content.replace(/\\%/g, '%')}})); // a model often leaves % bare
    });
  });
  await new Promise<void>(r => ollama.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'cut-')), input = join(dir, 'in');
  try {
    mkdirSync(input);
    writeFileSync(join(input, 'jd.txt'), 'Machine Learning Engineer\nAcme\nRequirements\nPython, PyTorch, SageMaker, Lambda, S3, Docker, FastAPI, REST APIs, MLOps, model deployment, AWS, data warehouse, Azure.\n');
    writeFileSync(join(input, 'mode.json'), '"aggressive"');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(input, 'jd.txt'), join(dir, 'out')],
      {env: {...process.env, STUDIO_TEMPLATE: template, NO_NET: '1', OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`}, timeout: 240000}).catch(() => null);
    const c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    assert.ok(prompts.some(p => p.startsWith('Shorten this resume bullet')), 'the too-long version is sent back to be cut');
    assert.ok(c.polish.results.some((r: any) => r.kept), JSON.stringify(c.polish.results, null, 1));
    assert.ok(c.polish.results.every((r: any) => !r.kept || !r.after.includes('week after week')));
    const pct = c.polish.results.filter((r: any) => /\d% \w/.test(r.before));
    assert.ok(pct.every((r: any) => /\d% \w/.test(r.after)), 'a bare 30% does not end the sentence');
    assert.equal(c.ok, true);
  } finally { ollama.close(); rmSync(dir, {recursive: true, force: true}); }
});
