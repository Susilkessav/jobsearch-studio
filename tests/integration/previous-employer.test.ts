// "Have you worked at Snowflake in the past…?", "Are you a previous employee of…?" and "Where have you most recently
// worked?" stopped Fill until you answered (Snowflake, Crest). Your work history answers them: No for a
// company you never worked at, your last employer for where; a company you did work at is still asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {resolve} from '../../apps/server/src/answers.ts';

test('worked here before, and where you last worked, from your work history', () => {
  const db = database(':memory:'), store = new Store(db);
  const one = (label: string, company: string, options?: string[]) => resolve(store, [{id: 'q', label, type: options ? 'select' : 'text', required: true, ...(options ? {options} : {})}], {company})[0];
  try {
    assert.equal(one('Have you worked at Snowflake in the past in a Full-time, Part-time, contractor or Intern capacity?', 'Snowflake', ['Yes', 'No']).value, 'No');
    assert.equal(one('Are you a previous employee of any of the Crest family of companies?', 'Crest Operations', ['Yes', 'No']).value, 'No');
    assert.equal(one('Have you worked for NetBrain previously?', 'NetBrain', ['Yes', 'No']).value, 'No');
    assert.equal(one('Where have you most recently worked?', 'Snowflake').value, 'Copperfern');
    assert.equal(one('Have you previously worked at Copperfern?', 'Copperfern', ['Yes', 'No']).status, 'ask', 'where you did work: you answer');
  } finally { db.close(); }
});
