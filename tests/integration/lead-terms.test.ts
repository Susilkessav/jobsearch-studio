// Plaud's draft and six redrafts all failed K-01. Two approved bullets in its first entry named a term their
// fact wasn't tagged with, so T-05 had them swapped out, and the posting's top terms went with them; the writer then
// switched to a first entry that could never show two of its terms, and stayed there.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';

const require = createRequire(import.meta.url);
const {skillsIn, withImplied} = require('../../resume/kb/skill_dict.js');
const FACTS = require('../../resume/kb/facts.json');
const plain = (s: string) => s.replace(/\\([%&_])/g, '$1').replace(/\\[a-zA-Z]+\{([^}]*)\}/g, '$1').replace(/[{}]/g, '');

// A speech-model posting: "llm" and "streaming" lead with the sports project; of "model serving" and "machine
// learning", the top terms work experience can prove, its approved bullets say only the second.
const JD = `Machine Learning Engineer, Speech
Acme
San Francisco, CA

You may be a good fit if you
Have trained LLM based speech models
Know text LLM pretraining and LLM tuning
Optimize inference for real-time streaming
Ship streaming audio to millions of people
Find hard problems by debugging training runs
Export models to ONNX for edge devices

About us
We use machine learning.
`;

// Runs the writer, on a copy of resume/ when the test changes its facts.
async function draft(change?: (facts: any) => void, must: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'lead-terms-'));
  try {
    let root = resolve('.');
    if (change) {
      root = dir; cpSync('resume', join(dir, 'resume'), {recursive: true}); symlinkSync(resolve('node_modules'), join(dir, 'node_modules'));
      const facts = structuredClone(FACTS); change(facts); writeFileSync(join(dir, 'resume/kb/facts.json'), JSON.stringify(facts));
    }
    mkdirSync(join(dir, 'in')); writeFileSync(join(dir, 'in/jd.txt'), JD); writeFileSync(join(dir, 'in/mode.json'), '"truthful"');
    writeFileSync(join(dir, 'in/must.json'), JSON.stringify(must));
    await promisify(execFile)(process.execPath, [join(root, 'resume/generate.js'), join(dir, 'in/jd.txt'), join(dir, 'out'), '--no-polish'], {cwd: root, timeout: 240000}).catch(() => null);
    return JSON.parse(readFileSync(join(dir, 'out/checks.json'), 'utf8'));
  } finally { rmSync(dir, {recursive: true, force: true}); }
}
const fact = (facts: any, id: string) => facts.facts.find((f: any) => f.id === id);
const hits = (c: any, rule: string) => c.log.filter((a: any) => a.fails.includes(rule)).length;

test('every approved bullet names only terms its facts are tagged with (T-05)', () => {
  const bad = FACTS.facts.flatMap((f: any) => (f.bullets || []).flatMap((b: any) => {
    const ok = withImplied((b.tag || f.id).split(',').flatMap((id: string) => fact(FACTS, id)?.skills || []));
    const extra = [...skillsIn(plain(b.text || b))].filter(t => !ok.has(t));
    return extra.length ? [`${f.id} names ${extra.join(', ')}: ${plain(b.text || b)}`] : [];
  }));
  assert.deepEqual(bad, [], 'tag the fact (with the owner\'s OK), or fix a wrong match in skill_dict.js');
});

test('Claude and Gemini are not OpenAI; a web dashboard and the verb "tracing" claim nothing else', () => {
  const has = (text: string, term: string) => skillsIn(text).has(term);
  assert.ok(has('Build agents with Claude', 'claude') && !has('Build agents with Claude', 'openai'));
  assert.ok(has('Experience with Gemini', 'gemini') && !has('Experience with Gemini', 'openai'));
  assert.ok(has('Built on GPT-4o', 'openai'));
  assert.ok(!has('Streamed levels to a FastAPI dashboard', 'data visualization') && has('Streamed levels to a FastAPI dashboard', 'dashboards'));
  assert.ok(has('Build dashboards for stakeholders', 'data visualization'), 'a posting asking for dashboards still asks for it');
  assert.ok(!has('tracing each number to a fact', 'llm observability') && has('LLM tracing with Langfuse', 'llm observability'));
  // The approved Copperfern bullet writes it with a hyphen, so two data engineer drafts failed K-01.
  assert.ok(has('modeling star-schema delivery tables in SQL', 'data modeling') && has('star schema design', 'data modeling'));
  // The owner's tags: work done with Claude says Claude, and only work done with OpenAI says OpenAI.
  for (const id of ['ledgerlift.route-finder', 'shelfwise.quotes', 'chefnotes.review'])
    assert.ok(fact(FACTS, id).skills.includes('claude') && !fact(FACTS, id).skills.includes('openai'), id);
  assert.ok(fact(FACTS, 'tablecall.agent').skills.includes('openai'));
});

test('a speech-model posting drafts cleanly: the first entry keeps the top terms', async () => {
  const c = await draft();
  assert.equal(c.ok, true, c.fails.join(' | '));
  assert.equal(c.lead, 'projects');
  assert.equal(hits(c, 'T-05'), 0, JSON.stringify(c.log));
  assert.ok(hits(c, 'K-01') <= 1, `the writer finds a lead with the required terms: ${JSON.stringify(c.log)}`);
});

test('a bullet T-05 would reject is never planned with', async () => {
  const c = await draft(facts => { const f = fact(facts, 'tidewatch.services'); f.skills = f.skills.filter((s: string) => s !== 'dashboards'); });
  assert.equal(c.ok, true, c.fails.join(' | '));
  assert.equal(hits(c, 'T-05'), 0, JSON.stringify(c.log));
  assert.ok(!c.bullets.some((b: any) => b.id === 'tidewatch.services'));
});

// Keep a visible outcome cue so the bullet is still planned, but make it too short for P-05.
const reject = (facts: any) => { const f = fact(facts, 'tidewatch.services'), was = f.bullets[0];
  f.bullets = [was.replace(/on Kafka and .*$/, 'on Kafka with an LLM, so alerts still go out.')]; assert.notEqual(f.bullets[0], was); };

test('a swap in the first entry takes the bullet that keeps its top terms, not the best-scored one', async () => {
  const c = await draft(facts => {
    reject(facts);
    // Another bullet says "streaming", but two others score far higher for a ticked keyword that isn't a top term.
    const other = fact(facts, 'tidewatch.levels'); other.bullets = [other.bullets[0].replace('Streamed river levels', 'Sent streaming river levels')];
    for (const id of ['tidewatch.deploy', 'tidewatch.gauges', 'tidewatch.offsets']) fact(facts, id).skills.push('debugging');
  }, ['debugging']);
  assert.ok(hits(c, 'P-05') > 0, `the bullet was planned, then swapped out: ${JSON.stringify(c.log)}`);
  assert.equal(hits(c, 'K-01'), 0, JSON.stringify(c.log));
  assert.ok(c.bullets.some((b: any) => b.id === 'tidewatch.levels'));
});

test('when the other first entry fails K-01 too, the writer goes back to the better match', async () => {
  const c = await draft(facts => {
    reject(facts);
    const other = fact(facts, 'tidewatch.levels');
    other.bullets = [other.bullets[0].replace('Streamed river levels', 'Sent river levels')];
  });
  assert.ok(hits(c, 'K-01') >= 2, `both first entries were tried: ${JSON.stringify(c.log)}`);
  assert.equal(c.lead, 'projects');
  assert.equal(c.ok, true, c.fails.join(' | '));
});
