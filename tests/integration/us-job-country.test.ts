// "That country" on a job only in the US is the US: 13 questions on a few employers and Clera forms waited
// although your standing sponsorship and authorization OKs covered them. A job with any place abroad, or "Remote" alone,
// still asks per job. The employer's possessive ("Tenex's Sponsorship") reads as the employer.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {approvalKey, resolve} from '../../apps/server/src/answers.ts';
import {usOnly} from '../../apps/server/src/wordings.ts';

const YN = ['Yes', 'No'];

test('usOnly: every place named is in the US', () => {
  for (const l of ['San Francisco (Remote)', 'Remote - USA', 'New York (Remote)', 'Austin, TX', 'Seattle; Boston']) assert.ok(usOnly(l), l);
  for (const l of ['', 'Remote', 'San Francisco; Toronto; New York', 'Remote - US or Canada', 'Bengaluru, India', 'London']) assert.ok(!usOnly(l), l);
});

test('a job-country question on a US-only job uses the standing OK; elsewhere it still asks', () => {
  useAuthorization('Yes', 'Yes');
  const db = database(':memory:'), store = new Store(db);
  try {
    const allow = (l: string, a: string) => db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(approvalKey(l), l, a);
    allow('Will you now or in the future require visa sponsorship to work in the United States?', 'Yes');
    allow('Are you legally authorized to work in the United States?', 'Yes');
    const one = (label: string, company: string, location: string) => { const r = resolve(store, [{id: 'q', label, type: 'select', required: true, options: YN}], {company, location})[0]; return [r.status, r.value]; };
    const need = 'Will you now, or in the future, require employment-based visa sponsorship to work in that location?';
    const right = 'Do you have the legal right to work from that location?', auth = 'Do you have work authorization to work in that country?';
    for (const l of [need, right, auth, 'Are you legally authorized to work in the country where this position is located?'])
      for (const loc of ['San Francisco (Remote)', 'Remote - USA']) assert.deepEqual(one(l, 'Clera', loc), ['fill', 'Yes'], `${l} @ ${loc}`);
    for (const loc of ['San Francisco; Toronto; New York', 'Remote', '', 'Toronto, ON']) assert.notEqual(one(need, 'Baseten', loc)[0], 'fill', `${need} @ ${loc}`);
    assert.deepEqual(one("Will you now or in the future require Tenex's Sponsorship to work within the United States?", 'Tenex', 'New York'), ['fill', 'Yes']);
    assert.notEqual(one("Will you now or in the future require Acme's Sponsorship to work within the United States?", 'Tenex', 'New York')[0], 'fill', 'another company\'s name');
    assert.notEqual(one('Are you authorized to work within Canada?', 'Tenex', 'New York')[0], 'fill', 'another country, "within"');
  } finally { db.close(); }
});
