// Universal filling, step 6: a question no rule recognises is placed by the model on a known field (never answered by
// it). Placed with 90% or more, the field's own rule answers from your KB and it waits for your OK; under 90%, or a
// field the rules can't answer, it stays yours. Each field's example question is one today's rules already place.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {CANON, placeQuestions, resolve, slotOf} from '../../apps/server/src/answers.ts';

test('every example question is placed on its own field by the rules', () => {
  for (const [slot, q] of Object.entries(CANON)) assert.equal(slotOf(q)?.slot, slot, q);
});

test('the model places unknown questions; sure placements are answered by the rules for your OK', async () => {
  const prompts: string[] = [];
  const model = createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
    prompts.push(JSON.parse(b).messages[0].content);
    res.end(JSON.stringify({message: {content: JSON.stringify({places: [
      {id: 'q1', field: 'location', confidence: 0.97}, {id: 'q2', field: 'city', confidence: 0.6},
      {id: 'q3', field: 'sponsorship', confidence: 0.95}, {id: 'q4', field: 'made_up', confidence: 0.99}]})}}));
  }); });
  await new Promise<void>(r => model.listen(0, '127.0.0.1', r));
  const db = database(':memory:'), store = new Store(db);
  try {
    const fields = [
      {id: 'q1', label: 'Which metro area do you live in now?', type: 'text', required: true},
      {id: 'q2', label: 'Where are you physically based today?', type: 'text', required: true},
      {id: 'q3', label: 'Employment eligibility: please describe any visa needs', type: 'text', required: true},
      {id: 'q4', label: 'Favourite colour', type: 'text', required: false},
      {id: 'q5', label: 'Why do you want to work here?', type: 'textarea', required: true},
    ];
    const rows = resolve(store, fields);
    assert.ok(rows.filter(r => ['q1', 'q2', 'q4'].includes(r.id)).every(r => r.status === 'ask'), 'no rule knows these wordings');
    await placeQuestions(store, rows, {}, `http://127.0.0.1:${(model.address() as AddressInfo).port}`, 'stand-in');
    const by = (id: string) => rows.find(r => r.id === id)!;
    assert.deepEqual([by('q1').status, by('q1').source], ['confirm', 'model'], 'offered for your OK, never filled');
    assert.match(by('q1').value!, /Columbus/, 'answered from your KB by the Current location rule');
    assert.match(by('q1').note!, /Read as "Current location"/);
    assert.equal(by('q2').status, 'ask', 'under 90%: yours');
    assert.equal(by('q4').status, 'ask', 'a field that does not exist: yours');
    assert.notEqual(by('q3').status, 'fill', 'a sensitive field is never filled from a placement');
    assert.ok(!/Doe|Columbus/.test(prompts[0]), 'the prompt holds the questions and field names, nothing of yours');
    assert.ok(!/Why do you want/.test(prompts[0]), 'written questions go to the drafting step, not here');
  } finally { model.close(); db.close(); }
});
