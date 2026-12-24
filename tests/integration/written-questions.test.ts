// Which questions are written: "Please indicate which you have experience with" (one employer) asks for words and gets
// a ✦ Studio draft from your facts; a question with options, or a plain yes/no, is still not drafted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isWritten, OPINION} from '../../apps/server/src/answers.ts';

test('a "please indicate which" question is written; picks and yes/no questions are not', () => {
  const finni = 'Do you have hands-on experience with our primary stack technologies (React, React Native, TypeScript, Firebase)? Please indicate which you have experience with.';
  assert.equal(isWritten(finni, 'text'), true);
  assert.equal(isWritten('Please list the programming languages you use most.', 'text'), true);
  assert.equal(isWritten('Which of these tools have you used in production?', 'text'), true);
  assert.equal(isWritten('Which of these tools have you used in production?', 'select', ['Airflow', 'dbt']), false, 'with options it is a pick');
  assert.equal(isWritten('Do you have experience with a backend framework, particularly Node.js?', 'text'), false, 'a yes/no stays a short answer');
  assert.equal(isWritten('Why do you want to work here?', 'text'), true, 'unchanged');
});

test('employer motivation can be drafted while personal interests stay with the owner', () => {
  const bolna = 'Why Bolna? What excites you about building voice AI with us? (Max 150 words)';
  assert.ok(isWritten(bolna, 'textarea'));
  assert.ok(!OPINION.test(bolna));
  assert.ok(!OPINION.test('What excites you the most about working for AssemblyAI?'));
  assert.ok(OPINION.test('What excites you?'));
  assert.ok(OPINION.test('What excites you about your hobbies?'));
});
