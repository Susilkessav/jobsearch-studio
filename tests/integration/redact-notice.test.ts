// Snowflake's age notice: "you may redact … dates of school attendance or graduation" with one option,
// "I Acknowledge". It was read as a graduation-date question, so your choice matched no option and was never saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {pickOption, slotOf} from '../../apps/server/src/answers.ts';

const notice = 'In any materials you submit, you may redact or remove age-identifying information such as age, date of birth, or dates of school attendance or graduation. You will not be penalized for redacting or removing this information.';

test('a notice that you may redact graduation dates is not a graduation-date question; your option saves', () => {
  assert.equal(slotOf(notice, 'question_1')?.slot ?? null, null);
  assert.equal(pickOption('I Acknowledge', ['I Acknowledge'], slotOf(notice)?.slot), 'I Acknowledge');
  // Real graduation questions keep their meaning.
  for (const q of ['Expected graduation date', 'When did you graduate?', 'Degree completion date']) assert.equal(slotOf(q)?.slot, 'grad_date', q);
});
