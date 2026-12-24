// A phone box takes a phone number: "Yes - I consent to receiving text messages", saved for a consent box
// labelled "Phone Number", went into every phone box (Optimizely on SmartRecruiters) because an answer saved for the
// exact wording skipped the check answers by meaning get. Now neither way lets a non-number into a phone field.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {resolve} from '../../apps/server/src/answers.ts';

test('a saved consent sentence never fills a phone number; a saved number still does', () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const save = (key: string, text: string, answer: string) => db.prepare("INSERT INTO profile_answers (id, question_key, question_text, answer_text, source, confirmed, updated_at) VALUES (?,?,?,?,'user',1,?)").run(key, key, text, answer, Date.now());
    save('phone number', 'Phone Number', 'Yes - I consent to receiving text messages');
    const [row] = resolve(store, [{id: 'p', label: 'Phone number', type: 'text', required: true}]);
    assert.doesNotMatch(String(row.value), /consent/i, 'the sentence is not used');
    assert.ok((String(row.value).match(/\d/g) || []).length >= 10, `a phone number is: ${row.value}`);
    db.prepare("UPDATE profile_answers SET answer_text='+1 555 010 2000' WHERE question_key='phone number'").run();
    assert.equal(resolve(store, [{id: 'p', label: 'Phone number', type: 'text', required: true}])[0].value, '+1 555 010 2000', 'a saved number is still used');
  } finally { db.close(); }
});
