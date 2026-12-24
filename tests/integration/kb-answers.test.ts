// Answers from your KB, from the benchmark's open questions: you're open to relocating anywhere in the US
// (ranked office lists: "open to any office" first, else the listed US offices in order, never one abroad); a
// graduate with only internships and co-ops; a skill your facts don't show is No (your choice) but a skill they show
// never is, and "a fast-paced startup environment" isn't a skill; models read your work history too.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {kbForModels, resolve} from '../../apps/server/src/answers.ts';

test('KB answers: office preferences, career stage, No for skills your facts lack', () => {
  const db = database(':memory:'), store = new Store(db);
  const one = (label: string, options?: string[], type = options ? 'select' : 'text') => resolve(store, [{id: 'q', label, type, options, required: true} as any])[0];
  const offices = ['San Francisco, CA, United States', 'London, United Kingdom', 'New York, NY, United States', 'I am open to working in any office'];
  try {
    assert.deepEqual(['What is your first location preference?', 'Second location preference', 'Third location preference'].map(l => one(l, offices).value),
      ['I am open to working in any office', 'San Francisco, CA, United States', 'New York, NY, United States'], 'never London');
    assert.deepEqual(['What is your first location preference?', 'Second location preference'].map(l => one(l, offices.slice(0, 3)).value),
      ['San Francisco, CA, United States', 'New York, NY, United States'], 'no "any office" option: the US offices in order');
    assert.equal(one('Location Preference').value, 'Anywhere in the US (open to relocating)');
    // The report's reproduction: "UK" and "ON" are not US states; a list with no US office asks you.
    assert.deepEqual(['What is your first location preference?', 'Second location preference'].map(l => one(l, ['London, UK', 'Boston, MA', 'Toronto, ON']).value), ['Boston, MA', null]);
    assert.equal(one('What is your first location preference?', ['London, UK', 'Toronto, ON', 'Bangalore, India']).value, null);
    assert.equal(one('Current Professional Experience', ['1-3', 'Graduate (no full time experience)', '3-5']).value, 'Graduate (no full time experience)');
    const yn = ['Yes', 'No'];
    assert.deepEqual([one('Do you have experience with Material UI?', yn).value, one('Do you have experience with Material UI?', yn).status], ['No', 'fill']);
    assert.equal(one('Do you have experience with Scala?', yn).value, 'No', 'a skill you have not used');
    assert.equal(one('Do you have SQL database experience?', yn).value, 'Yes', 'your facts show SQL: never No');
    assert.notEqual(one('Do you have experience working in a fast-paced startup environment?', yn).value, 'No', 'not a skill');
    assert.match(kbForModels(), /Data Platform Intern at Copperfern/, 'models see your work history');
  } finally { db.close(); }
});
