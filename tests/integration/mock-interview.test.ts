// The spoken mock interview's tips (backlog item 11): length, a number (pointing at your story's when missing), and
// filler words. Plain counts, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import {answerTips} from '../../apps/web/src/mock.ts';

const long = (n: number) => Array.from({length: n}, (_, i) => `word${i}`).join(' ');

test('practice answer tips: length, numbers and filler words', () => {
  const short = answerTips('I built pipelines.', 10, 'Scaled 15+ pipelines to 50M+ records');
  assert.equal(short[0].ok, false); assert.match(short[0].say, /Short: 3 words/);
  assert.match(short[1].say, /Your story has one: 15, 50/);
  const good = answerTips(`${long(90)} and failures fell 40% in two weeks`, 95);
  assert.deepEqual(good.map(t => t.ok), [true, true]); assert.match(good[1].say, /40%/);
  assert.equal(answerTips(long(400), 200)[0].ok, false, 'too long');
  const um = answerTips(`um so basically ${long(80)} you know uh it went 2x faster`, 60);
  assert.ok(um.some(t => /4 filler words/.test(t.say)));
});
