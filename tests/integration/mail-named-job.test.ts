// An email that names the job's own title is about that job even when it came before your Fill (Symbotic:
// "not to move forward with your candidacy for the R8496 New Grad- Robotics Software Engineer" was asked as "an
// earlier application?" with no job). It is still a suggestion for your Yes, now kept with the job. A confirmation
// from before the Fill stays a question: it may be an earlier application, not this one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {decide, type Attempt, type MailFacts} from '../../apps/server/src/receipts.ts';

const FILL = Date.UTC(2026, 10, 24);
const symbotic: Attempt = {jobId: 'sym', company: 'Symbotic', title: 'New Grad- Robotics Software Engineer', url: 'https://symbotic.wd1.myworkdayjobs.com/x/job/X_R8496', startedAt: FILL};
const mail = (subject: string, excerpt: string): MailFacts => ({id: 'm1', from: 'symbotic@myworkday.com', subject, excerpt, date: FILL - 7 * 86400000});

test('a stage-change email naming the job is that job, even before the Fill', () => {
  const v: any = decide(mail('Symbotic Application', 'Subject: Jane - R8496 New Grad- Robotics Software Engineer (C463906)\nDear Jane, Thank you for your interest in joining Symbotic. After careful consideration, we have made the decision not to move forward with your candidacy for the R8496 New Grad- Robotics Software Engineer position.'), [symbotic]);
  assert.deepEqual([v.verdict, v.jobId, v.suggest], ['status', 'sym', 'rejection'], 'a rejection of this job, for your Yes');
  const n: any = decide(mail('Symbotic Application', 'Dear Jane, after careful consideration we have made the decision not to move forward with your candidacy.'), [symbotic]);
  assert.equal(n.verdict, 'unknown', 'not naming the job: still asked');
  const c: any = decide(mail('Thank you for applying', 'Thank you for applying to New Grad- Robotics Software Engineer at Symbotic. We have received your application.'), [symbotic]);
  assert.equal(c.verdict, 'unknown', 'a confirmation before the Fill: still asked');
});
