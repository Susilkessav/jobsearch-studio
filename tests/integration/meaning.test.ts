// Step C: each required line gets the bullet closest in meaning, from a local embedding model, banded close, some or
// far. A fake embedder stands in for Ollama: word counts over a small vocabulary, so the closest bullet is known.
import test from 'node:test';
import assert from 'node:assert/strict';
import {MEANING, meaning} from '../../apps/server/src/requirements.ts';

const VOCAB = ['pipeline', 'reliable', 'failure', 'rerun', 'dashboard', 'report', 'forklift', 'lift', 'warehouse', 'cloud'];
const calls: string[][] = [];
const fake = async (texts: string[]) => { calls.push(texts); return texts.map(t => [...VOCAB.map(w => (t.toLowerCase().match(new RegExp(w, 'g')) || []).length), 0.4]); };

test('the closest bullet by meaning, its band, and vectors embedded once', async () => {
  const bullets = ['Cut failure rate 40% on reliable pipeline reruns by fixing partial writes', 'Kept dashboard reports fresh each morning'];
  const lines = ['Build reliable data pipelines and debug failure', 'Ability to lift 50 pounds; forklift certification'];
  const r = await meaning(lines, bullets, fake);
  assert.equal(r[0].bullet, bullets[0], 'the pipeline line finds the failure-rerun bullet');
  assert.equal(r[0].band, 'close');
  assert.ok(r[0].score >= MEANING.close);
  assert.equal(r[1].band, 'far', 'an unrelated line finds nothing close');
  assert.match(r[0].key, /^[0-9a-f]{16}$/);
  assert.ok(calls[0].every(t => /^search_(query|document): /.test(t)), "nomic-embed-text's query and document prefixes");
  const before = calls.length;
  await meaning(lines, bullets, fake);
  assert.equal(calls.length, before, 'reopening the same job embeds nothing again');
});
