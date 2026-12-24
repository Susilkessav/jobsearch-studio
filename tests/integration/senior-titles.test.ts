// Senior titles: "Mgr", "SVP/EVP/AVP", "Chief" and "Lead" glued to a code are past entry level, and a job
// classified before a word was added is still left out of the Inbox (relevantJob reads the same rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import {seniorTitle} from '../../apps/server/src/classify.ts';
import {relevantJob} from '../../apps/server/src/store.ts';

test('senior titles', () => {
  for (const t of ['Mgr, Software Development', 'SVP, Enterprise Business Intelligence', 'Software Engineering Lead_AFT', 'Lead Data Engineer', 'Chief of Staff', 'AVP, Data Engineering'])
    assert.equal(seniorTitle(t), true, t);
  for (const t of ['Machine Learning Engineer', 'Leading-edge Software Engineer', 'Software Engineer, Leadgen', 'Data Engineer I'])
    assert.equal(seniorTitle(t), false, t);
  const job = (title: string) => ({title, location: 'Austin, TX', description: '', family: 'backend', seniority: 'unknown', geography: 'us_compatible', sponsorship: 'unknown', availability: 'open', userState: 'unread'}) as any;
  assert.equal(relevantJob(job('Mgr, Software Development')), false, 'stored as unknown before the rule knew "Mgr"');
  assert.equal(relevantJob(job('Software Engineer')), true);
});
