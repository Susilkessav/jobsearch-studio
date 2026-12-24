import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {reviewDraft, skillsIn, suggest, type Resolved} from '../../apps/server/src/answers.ts';

const company = 'Bretton AI';
const jd = 'Bretton AI builds infrastructure for regulated bank deployments and model training and evaluation.';
const description = 'I’m drawn to Bretton AI’s work building infrastructure for both regulated bank deployments and model training and evaluation.';

test('company descriptions use posting skills without claiming candidate experience', () => {
  const ownWork = 'At Copperfern, I gated schema changes with GitHub Actions checks and automated rollback across 15 production pipelines.';
  const ctx = {company, known: new Set(['15']), backed: new Set([...(skillsIn(ownWork) as Set<string>), 'security']), jdSkills: skillsIn(jd) as Set<string>};
  const draft = `${description} ${ownWork} I’d like to bring that focus on safe delivery to infrastructure that must meet bank security and change-control requirements.`;
  assert.deepEqual(reviewDraft(draft, ctx).facts, [], 'the actual rejected Bretton draft');
  for (const text of [
    'Bretton AI builds regulated bank infrastructure.',
    'Your work on compliance interests me.',
    'Your compliance platform serves banks.',
    'Bretton AI handles compliance for banks.',
    'I’m excited about Bretton AI’s regulated bank deployments.',
    'What excites me is Bretton AI’s regulated bank infrastructure.',
    'I admire your compliance platform.',
    'The company’s regulated bank deployments interest me.',
    'Bretton AI builds regulated bank infrastructure, and I build Python pipelines.',
  ]) {
    const result = reviewDraft(text, {...ctx, backed: new Set(['python'])});
    assert.deepEqual(result.facts, [], text);
  }
  for (const text of [
    'I have compliance experience.',
    'My work includes regulated bank deployments.',
    'Built compliance tooling.',
    `${description} I have compliance experience.`,
    'Bretton AI builds regulated bank infrastructure, and I have compliance experience.',
    'Bretton AI builds regulated bank infrastructure; I have compliance experience.',
    'Bretton AI’s work fits my compliance background.',
    'I built Bretton AI’s regulated bank infrastructure.',
    'I’m drawn to Bretton AI’s work because of my compliance experience.',
    'Your work uses Kubernetes.',
    'Another Company builds regulated bank infrastructure.',
  ]) assert.match(reviewDraft(text, ctx).facts.join('; '), /skills your facts show no exposure/, text);
  assert.deepEqual(reviewDraft('I have compliance experience.', {...ctx, backed: new Set(['compliance'])}).facts, []);
  assert.match(reviewDraft(description, {...ctx, jdSkills: new Set<string>()}).facts.join(), /compliance/,
    'a company description must still be supported by the posting');
  assert.match(reviewDraft('Compliance tooling.', {...ctx, company: '   '}).facts.join(), /compliance/);
});

test('a Bretton interest answer survives drafting and still waits for owner review', async () => {
  const question = {id: 'why', label: 'What excites you about working at Bretton AI?', type: 'textarea'};
  const srv = createServer((req, res) => {
    req.resume();
    req.on('end', () => res.end(JSON.stringify({message: {content: JSON.stringify({answers: [
      {id: question.id, answer: description, evidence: 'infrastructure for regulated bank deployments and model training and evaluation'},
    ]})}})));
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const row: Resolved = {...question, slot: null, value: null, source: null, status: 'ask', sensitive: false, eeo: false};
  try {
    const rows = await suggest([row], [question], {company, title: 'Software Engineer, Infrastructure', description: jd},
      `http://127.0.0.1:${(srv.address() as {port: number}).port}`);
    assert.deepEqual([rows[0].value, rows[0].source, rows[0].status], [description, 'model', 'confirm']);
    assert.doesNotMatch(rows[0].note || '', /discarded/);
  } finally { await new Promise<void>((resolve, reject) => srv.close(e => e ? reject(e) : resolve())); }
});
