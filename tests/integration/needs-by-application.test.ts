// Needs you is grouped by application: every application shows each question it still asks, a question
// several applications ask is under each of them, and the application with the fewest open questions comes first.
import test from 'node:test';
import assert from 'node:assert/strict';
import {answersToSave, needsByApplication} from '../../apps/web/src/next-step.ts';

const job = (jobId: string, company = 'Tenex') => ({jobId, company, title: jobId});

test('Needs you groups open questions by application, closest to ready first', () => {
  const groups = needsByApplication([
    {key: 'title', jobs: [job('ai'), job('swe')]},
    {key: 'linux', jobs: [job('ai')]},
    {key: 'pay', jobs: [job('swe'), job('ai'), job('sde', 'Zscaler')]},
  ]);
  assert.deepEqual(groups.map(g => [g.job.jobId, g.questions.map(q => q.key)]), [
    ['sde', ['pay']],
    ['swe', ['title', 'pay']],
    ['ai', ['title', 'linux', 'pay']],
  ]);
  assert.deepEqual(needsByApplication([]), []);
});

test('One Save per job saves every filled box: typed beats the suggestion, blanks and employer-page notes stay open', () => {
  const qs = [
    {key: 'prior', value: 'No'},                       // suggestion left as is
    {key: 'pay', value: '90000'},                       // suggestion edited below
    {key: 'project', value: null},                      // typed only
    {key: 'why', value: ''},                            // blank: stays open
    {key: 'portal', value: 'x', page: true},            // answered on the employer page
    {key: 'cleared', value: 'Yes'},                     // cleared by you: stays open
  ];
  const out = answersToSave(qs, {pay: ' 120000 ', project: 'I built it.', cleared: '  '});
  assert.deepEqual(out.map(a => [a.q.key, a.value]), [['prior', 'No'], ['pay', '120000'], ['project', 'I built it.']]);
});
