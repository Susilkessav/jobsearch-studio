// Today as one list: each application once, most urgent first, with one status, one next step and the step
// of the job page it opens; a job listed for something else still says how many questions it has open.
import test from 'node:test';
import assert from 'node:assert/strict';
import {todayRows} from '../../apps/web/src/next-step.ts';

const r = (id: string, extra = {}) => ({job_id: id, company: 'Co ' + id, title: 'Role ' + id, ...extra});
// The server's next step for a row (application-state.ts).
const next = (say: string, section: string, tab = '') => ({next: {say, section}, tab});
const PACKET = next('Review the form', 'packet'), RESUME = next('Review and approve the resume', 'resume', 'resume');
const j = (id: string) => ({jobId: id, company: 'Co ' + id, title: 'Role ' + id});

test('Today merges every kind of work into one row per application', () => {
  const rows = todayRows({
    auto: [r('confirm', {state: 'confirmation_pending', ...next('Check it went out', 'tracking')}), r('stopped', {state: 'left_for_you', ...PACKET}), r('outreach', {state: 'waiting_outreach', ...next('Reach out first', 'people')}), r('asked', {state: 'left_for_you', ...next('2 questions need you. Open Questions', 'answers')}), r('odd', {state: 'scheduled', ...PACKET})],
    readyToSubmit: [r('ready', PACKET)], yourself: [r('linkedin', PACKET)],
    toReview: [r('ready', RESUME), r('resumeB', RESUME), r('resumeA', RESUME)],
    unfinished: [r('started', PACKET)],
    needsResume: [r('new', next('Prepare the resume.', 'resume', 'preparing'))],
    plan: {apply: [{jobId: 'resumeA'}, {jobId: 'resumeB'}]},
  }, {questions: [{jobs: [j('asked'), j('resumeB')]}, {jobs: [j('asked'), j('onlyQuestions')]}]}, {jobs: [{...j('writing'), status: 'working'}, {...j('resumeA'), status: 'working'}]});

  assert.deepEqual(rows.map(x => [x.jobId, x.status, x.section, x.hide]), [
    ['confirm', 'Needs you', 'tracking', null],
    ['asked', 'Needs you', 'answers', 'auto'],
    ['ready', 'Ready', 'packet', 'readyToSubmit'],
    ['stopped', 'Needs you', 'packet', 'auto'],
    ['linkedin', 'Needs you', 'packet', 'yourself'],
    ['resumeA', 'Needs you', 'resume', 'toReview'],
    ['resumeB', 'Needs you', 'resume', 'toReview'],
    ['started', 'Needs you', 'packet', 'unfinished'],
    ['onlyQuestions', 'Needs you', 'answers', null],
    ['outreach', 'Needs you', 'people', 'auto'],
    ['writing', 'Preparing', 'resume', null],
    ['new', 'To start', 'resume', 'needsResume'],
  ], 'each job once (ready is not repeated under resumes), most urgent first, plan order within a kind');
  const step = (id: string) => rows.find(x => x.jobId === id)!.step;
  assert.equal(step('asked'), '2 questions need you. Open Questions · 2 questions open');
  assert.equal(step('resumeB'), 'Review and approve the resume · 1 question open');
  assert.equal(step('onlyQuestions'), 'Answer 1 question');
  // Grouped by what you do: each row under one heading.
  const group = Object.fromEntries(rows.map(x => [x.jobId, x.group]));
  assert.deepEqual(group, {confirm: 'Check it went out', asked: 'Answer questions', ready: 'Submit or look it over', stopped: 'Finish on the employer page',
    resumeA: 'Approve a resume', resumeB: 'Approve a resume', started: 'Finish on the employer page', linkedin: 'Finish on the employer page', onlyQuestions: 'Answer questions',
    outreach: 'Reach out or follow up', writing: 'Studio is working', new: 'To start'});
  assert.deepEqual(todayRows({}), []);
  // Snoozed: the weekly review and the open questions don't bring it back; a new need of its own does.
  const review = {unapplied: [{jobId: 'z', company: 'Z', title: 'Z', days: 9}]}, asks = {questions: [{jobs: [{jobId: 'z', company: 'Z', title: 'Z'}]}]};
  assert.equal(todayRows({}, asks, null, review).length, 1);
  assert.equal(todayRows({snoozed: ['z']}, asks, null, review).length, 0);
  assert.equal(todayRows({snoozed: ['z'], toReview: [r('z')]}, asks, null, review).length, 1);
  assert.equal(todayRows({readyToSubmit: [r('bare')]})[0].step, 'Open the application', 'a row with no step is still shown, never dropped');
});

// Today is only today (phase 4): Insights' to-dos are rows here. A resume approved a week ago and not used
// ranks after Ready; a submission with no answer in 14+ days is a row only when no follow-up for it is already listed
// (that follow-up says how long instead), and never repeats a job listed for something else.
test('Today lists stale applications and unused approved resumes', () => {
  const rows = todayRows({
    readyToSubmit: [r('ready', PACKET)], toReview: [r('resume', RESUME)], followups: [{job_id: 'quietWithFollowup'}],
  }, null, null, {
    unapplied: [{...j('approved'), days: 13}, {...j('ready'), days: 9}],
    stalled: [{...j('quiet'), days: 16}, {...j('quietWithFollowup'), days: 15}]});
  assert.deepEqual(rows.map(x => [x.jobId, x.status, x.section]), [
    ['ready', 'Ready', 'packet'], ['approved', 'Needs you', 'packet'], ['resume', 'Needs you', 'resume'], ['quiet', 'Needs you', 'tracking']]);
  assert.equal(rows[1].step, 'Resume approved 13 days ago: apply this week or skip the job');
  assert.equal(rows[3].step, 'No answer in 16 days: follow up once with someone there, or let it go');
});
