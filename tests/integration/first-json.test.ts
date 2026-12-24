// The local model's JSON, kept when it writes more after it (Personalise failed with "Unexpected
// non-whitespace character after JSON"): its first complete object, braces inside strings not counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {firstJson} from '../../apps/server/src/answers.ts';

test('firstJson keeps the first complete object', () => {
  assert.deepEqual(firstJson('{"a":1}'), {a: 1});
  assert.deepEqual(firstJson('{"text":"Hi {{FirstName}}, a \\"quoted\\" } brace"}\n{"text":"a second try"}'), {text: 'Hi {{FirstName}}, a "quoted" } brace'});
  assert.deepEqual(firstJson('Here it is: {"ok":true} Hope that helps!'), {ok: true});
  assert.throws(() => firstJson('no json here'));
  assert.throws(() => firstJson('{"unfinished": '));
});

// gpt-6-luna wrote its working notes first, with "Hi {{FirstName}}," in them, then the JSON: the first "{" was
// the placeholder's, so every LinkedIn template run failed with "Expected property name or '}' at position 1".
test('the first object is found after notes that hold placeholder braces', async () => {
  const {firstJson} = await import('../../apps/server/src/answers.ts');
  const reply = 'We need a proof point.\n\nSchool message:\nHi {{FirstName}}, fellow alum here.\n\n{"templates":[{"kind":"school","note":"Hi {{FirstName}}, hi"}]}';
  assert.deepEqual(firstJson(reply), {templates: [{kind: 'school', note: 'Hi {{FirstName}}, hi'}]});
  assert.throws(() => firstJson('only notes, Hi {{FirstName}}'));
});
