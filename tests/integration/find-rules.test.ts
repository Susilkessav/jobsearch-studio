// Find, don't scroll: the rules behind the long lists. Every typed word must match; a LinkedIn headline is
// cut to the role; Pipeline groups by this week, last week, then month; saved answers group by topic, and questions
// answered the same way share one row, with anything unconfirmed or in conflict first.
import test from 'node:test';
import assert from 'node:assert/strict';
import {groupAnswers, matches, profileGroup, shortRole, topicOf, weekGroup} from '../../apps/web/src/find-rules.ts';

test('Find matches every word, in any order', () => {
  assert.equal(matches('Twilio · Senior Talent Advisor', 'talent twilio'), true);
  assert.equal(matches('Twilio · Senior Talent Advisor', 'talent stripe'), false);
  assert.equal(matches('anything', '  '), true);
});

test('A headline is cut to the role', () => {
  assert.equal(shortRole('Senior Talent Advisor @Twilio | Ex-Uber & Deloitte | BMSCE’21'), 'Senior Talent Advisor');
  assert.equal(shortRole('Java Developer | Spring Boot Microservices | REST APIs'), 'Java Developer');
  assert.equal(shortRole('Recruiter at Imagen Technologies'), 'Recruiter');
  assert.equal(shortRole(null), '');
  assert.ok(shortRole('x'.repeat(80)).length <= 47);
});

test('Pipeline groups by week, then month', () => {
  const now = new Date(2026, 10, 22, 12).getTime(); // Sunday; the week began Monday
  assert.equal(weekGroup(new Date(2026, 10, 16, 9).getTime(), now), 'This week');
  assert.equal(weekGroup(new Date(2026, 10, 15, 9).getTime(), now), 'Last week');
  assert.equal(weekGroup(new Date(2026, 10, 9, 9).getTime(), now), 'Last week');
  assert.equal(weekGroup(new Date(2026, 10, 8, 9).getTime(), now), 'November 2026');
  assert.equal(weekGroup(new Date(2026, 9, 30).getTime(), now), 'October 2026');
});

test('Saved answers by topic; the same answer to differently worded questions is one row', () => {
  const a = (q: string, ans: string, confirmed = 1, conflict: string | null = null) => ({question_text: q, answer_text: ans, confirmed, conflict});
  const groups = groupAnswers([
    a('Will you now or in the future need visa sponsorship?', 'Yes'),
    a('Will you require immigration sponsorship at any point?', 'yes '),
    a('Would you require sponsorship for work authorization?', 'Yes – I will need sponsorship'),
    a('Are you legally authorized to work in the US?', 'Yes'),
    a('What is/was your GPA?', '3.4', 1, 'Your profile says "3.1".'),
    a('Discipline', 'Computer Science', 0),
    a('Favourite colour', 'Green')]);
  assert.deepEqual(groups.map(g => [g.topic, g.count, g.rows.map(r => r.length)]), [
    ['Check these', 2, [1, 1]],
    ['Sponsorship & visa', 3, [2, 1]],
    ['Work authorization', 1, [1]],
    ['Other', 1, [1]]]);
  assert.equal(topicOf('EEO: gender'), 'Demographics (EEO)');
  assert.equal(topicOf('Expected salary'), 'Salary');
  assert.deepEqual(['name.preferred', 'location.street', 'experience.yearsProfessional', 'education.latest.gpa', 'preferences.howHeard', 'eeo.race'].map(profileGroup),
    ['Name & contact', 'Name & contact', 'Work', 'Education', 'Preferences', 'Demographics (EEO)']);
});
