// Senior titles stay out of Jobs and the deck ("Sr", "Engineer III", "AI Engineer 5", architects and
// experts were shown). A II/2 level is borderline unless the posting states its years.
import test from 'node:test';
import assert from 'node:assert/strict';
import {classify} from '../../apps/server/src/classify.ts';

const seniority = (title: string, description = 'Build things.') => classify({title, description, location: 'Austin, TX'} as any).seniority;

test('Seniority: titles with a level or a senior word', () => {
  for (const t of ['Sr. Backend Java Developer', 'Sr Software Engineer', 'Data Engineer III', 'AI Engineer 3 (AI Foundations)',
    'Machine Learning Engineer 5 - Ads Signals & Targeting', 'MTS III, Software', 'Machine Learning Engineer, Radar Perception II/III', 'Software Engineer, Backend, Level 4', 'Java Software Architect', 'Développeur Expert - Java Fullstack', 'Head of Data'])
    assert.equal(seniority(t), 'out_of_scope', t);
  assert.equal(seniority('Software Engr II'), 'borderline');
  assert.equal(seniority('Software Development Engineer II, AWS'), 'borderline');
  assert.equal(seniority('Flight Software Engineer II', '0-2 years of experience required.'), 'entry_level', 'stated years win over a II');
  assert.equal(seniority('Junior C++ Software Engineer - 2 Days ONSITE'), 'entry_level', 'a number that is not a level');
  assert.equal(seniority('Data Engineer I'), 'entry_level');
  assert.equal(seniority('Software Engineer'), 'unknown');
});
