// The Approve queue (docs/archive/STARTUP-FLOW.md phase 1): what needs you, in the order you'd do it: follow-ups due,
// then notes grouped by channel (LinkedIn, then email), then applications, then startups that still need a person;
// each note carries the draft to write when none is ready (a job's role for path A, a hiring inquiry for path B).
import test from 'node:test';
import assert from 'node:assert/strict';
import {queueItems} from '../../apps/web/src/approve-queue.tsx';

const step = (key: string, done = false) => ({key, done, required: key !== 'idea'});
const person = (id: string, o: object = {}) => ({id, name: id, role: null, email: false, profileUrl: null, written: false, draft: null, ...o});
const startup = (key: string, o: object) => ({key, company: key, stage: 'today', path: 'B', roles: [], people: [], steps: [step('reach'), step('idea')], reasons: [], ...o});

test('Approve queue: follow-ups, LinkedIn, email, apply, find', () => {
  const d = {
    followups: [startup('pond', {stage: 'waiting', person: {id: 'dylan'}, people: [person('dylan', {email: true, written: true})], nextDue: {label: 'First follow-up', at: 1}})],
    today: [
      startup('mail', {people: [person('mia', {email: true})]}),
      startup('li', {people: [person('kim', {profileUrl: 'https://www.linkedin.com/in/kim'})]}),
      startup('role', {path: 'A', roles: [{id: 'j1', title: 'Data Engineer', submitted: null}], steps: [step('apply'), step('reach'), step('idea')], people: [person('ann', {email: true})]}),
      startup('nobody', {}),
      startup('done', {stage: 'waiting', steps: [step('reach', true)]}),
    ]};
  const q = queueItems(d);
  assert.deepEqual(q.map(x => x.id), ['f:pond', 'r:li', 'r:mail', 'r:role', 'a:role', 'x:nobody'], 'follow-ups, LinkedIn, email, then apply, then find; a done startup is not in it');
  // A reply waiting on you comes first, once, even when the startup is also due a follow-up (phase 5).
  const replied = {...d, followups: [{...d.followups[0], awaiting: {contactId: 'dylan', name: 'dylan', channel: 'email', at: 1, body: 'Sure, happy to chat'}}],
    inMotion: [{...d.followups[0], awaiting: {contactId: 'dylan', name: 'dylan', channel: 'email', at: 1, body: 'Sure'}}]};
  assert.deepEqual(queueItems(replied).map(x => x.id).slice(0, 2), ['y:pond', 'r:li']);
  assert.deepEqual(q[0].ask, {intent: 'follow_up', channel: 'email'});
  assert.deepEqual(q[1].ask, {intent: 'hiring_inquiry', channel: 'linkedin'}, 'no role: a LinkedIn note Studio may draft');
  assert.deepEqual(q.find(x => x.id === 'r:role')!.ask, {intent: 'posted_role', channel: 'email', jobId: 'j1'}, 'a role: the note is about it');
  const roleLi = queueItems({followups: [], today: [startup('roleli', {path: 'A', roles: [{id: 'j2', title: 'SWE', submitted: 5}], steps: [step('apply', true), step('reach'), step('idea')], people: [person('raj', {profileUrl: 'https://www.linkedin.com/in/raj'})]})]});
  assert.equal(roleLi[0].ask, null, 'a LinkedIn note about a job is ✦ Studio draft\'s, on their profile');
});
