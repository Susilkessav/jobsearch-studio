// Your one answer for office days and relocation reaches every yes/no wording (owner's decisions and;
// built from 144 real questions that still asked). Never where you live, what you'd need, or a place abroad.
import '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {outcomes} from '../../ops/golden.ts';

const YN = ['Yes', 'No'], out = (label: string, options: string[] = YN, location = 'San Francisco, CA') => {
  const [status, , , , , value] = outcomes([{label, type: options.length ? 'select' : 'text', ...(options.length ? {options} : {}), company: 'Acme', location}])[0].split(' | '); return status === 'fill' ? value : status; };

test('office days and relocation: any yes/no wording is your one answer', () => {
  for (const q of ['Are you located in or willing to relocate to the SF Bay Area?', 'If you are not currently based near Seattle, are you willing to relocate?',
    'Are you ready to relocate to SF if you are not already here?', 'Are you willing to work from the office(s) listed on the job description?',
    'We work in the office Monday to Thursday. Does this schedule work for you?', 'This role is onsite 5 days a week. Is that okay with you?']) assert.equal(out(q), 'Yes', q);
});
test('anything else about it still asks', () => {
  for (const q of ['This role is 100% onsite in Reno, NV. Are you located in the Reno, NV area?', 'Need relocation?', 'Will you need relocation assistance to work at this role\'s location?',
    'Are you not willing to relocate?', 'Are you unable to work in the office 3 days a week?', 'Answer No if you are willing to relocate. Are you willing to relocate?',
    'This is an onsite position. Do you have reliable transportation to our office?', 'Our process includes an in-person interview. Are you able to attend?',
    'Are you willing to relocate and able to travel 50% of the time?', 'Are you willing to relocate and authorized to work without sponsorship?',
    'Are you willing to relocate to Bengaluru?', 'Are you open to relocating to Canada?', 'Are you open to relocating at your own expense?', 'Relocation assistance is not provided. Are you willing to relocate?', 'Are you excited to work in person?', 'Which office are you willing to relocate to?'])
    assert.equal(out(q), 'ask', q);
  assert.equal(out('This role is in the office 5 days a week. Is that okay with you?', YN, 'Toronto, Canada'), 'ask', 'a job abroad');
});
test('a Yes that would say where you live is never picked', () => {
  assert.equal(out('Are you based in NYC or open to relocation?', ['Yes', 'No, and not open to relocation', 'No, but open to relocation']), 'ask');
  assert.equal(out('Are you currently based in the Bay Area, or ready to relocate?', ["Yes - I'm in the Bay Area", 'No - I am not and will not']), 'ask');
  assert.equal(out('Are you open to relocation?', ["Yes, I'm open to relocation", "No, I'm not open to relocation at this time"]), "Yes, I'm open to relocation");
});
test('legal name, however it is asked, and never someone else\'s', () => {
  for (const q of ['Legal First & Last Name', 'First and Last Legal Name', 'Please list legal first and last name', 'What is your full legal name, as presented on your ID?']) assert.equal(out(q, []), 'Alex Sample', q);
  assert.equal(out('What is your highest level of education?', ['High school', "Bachelor's Degree", "Master's Degree"]), "Master's Degree");
  assert.equal(out("What is your manager's full legal name?", []), 'ask');
});
