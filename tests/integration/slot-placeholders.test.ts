// One saved answer per slot serves every wording, the latest winning. "Other", saved for "Where are you currently
// located?" from that form's list, then filled one employer's Location box. A placeholder choice stays with its own
// question; it never becomes the answer to every other wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {resolve, norm} from '../../apps/server/src/answers.ts';

test('a placeholder choice is not the shared answer for its slot', () => {
  const db = database(':memory:'), store = new Store(db);
  const save = (label: string, answer: string, at: number) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,?)").run(label, norm(label), label, answer, at);
  const one = (label: string, options?: string[]) => resolve(store, [{id: 'q', label, type: options ? 'select' : 'text', required: true, ...(options ? {options} : {})}], {company: 'Reducto'})[0];
  try {
    save('Location', 'Boston, Massachusetts, United States', 1);
    save('Where are you currently located?', 'Other', 2);
    assert.equal(one('Location').value, 'Boston, Massachusetts, United States', 'the later "Other" does not replace your place');
    assert.equal(one('Where are you currently located?', ['San Francisco', 'New York', 'Other']).value, 'Other', 'its own question keeps it');
    save('Current city', 'Yes', 3);
    assert.equal(one('Location').value, 'Boston, Massachusetts, United States', 'nor does a bare Yes');
  } finally { db.close(); }
});
