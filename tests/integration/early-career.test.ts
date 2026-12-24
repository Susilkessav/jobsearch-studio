import assert from 'node:assert/strict';
import test from 'node:test';
import {earlyCareer} from '../../apps/server/src/classify.ts';
import {enroll, autoTick} from '../../apps/server/src/auto.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store, relevantJob} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

test('early-career eligibility uses candidate minimums and degree paths', () => {
  for (const [title, text, status, years] of [
    ['Software Engineer Intern', 'No experience needed.', 'out', null],
    ['Data Engineer Ⅳ', '', 'out', null],
    ['Data Engineer', 'This is a paid internship.', 'out', null],
    ['Data Engineer', '2 years of professional experience.', 'stretch', 2],
    ['Data Engineer', '2 years of professional experience. Co-op experience considered.', 'target', 2],
    ['Staff AI Engineer', '', 'out', null],
    ['Graduate Data Engineer', 'Must graduate in 2027.', 'out', null],
    ['Graduate Data Engineer', 'Must graduate by May 2027.', 'target', null],
    ['Graduate Data Engineer', 'Graduating between January 2026 and June 2027.', 'out', null],
    ['Graduate Data Engineer', 'Graduating between May 2025 and June 2026.', 'target', null],
    ['Engineer II', '', 'stretch', null],
    ['Data Engineer', 'Requirements:\n4+ years in technical roles.', 'out', 4],
    ['Data Engineer', "4+ years' experience with data engineering.", 'out', 4],
    ['Data Engineer', '2 years of full-time experience excluding internships.', 'out', 2],
    ['Data Engineer', 'Minimum Qualifications:\n3+ years of experience.', 'stretch', 3],
    ['Data Engineer', '2–4 years of experience. Internships may count.', 'target', 2],
    ['Data Engineer', 'Required Qualifications:\n1 year of experience.\nPreferred Qualifications:\n5 years of experience.', 'target', 1],
    ['Data Engineer', "Bachelor’s + 4 years of experience or Master’s + 1 year of experience.", 'target', 1],
    ['Data Engineer', 'With over 25 years of experience delivering projects, we help businesses.', 'target', null],
  ] as const) {
    const decision = earlyCareer(title, text);
    assert.equal(decision.status, status, title + ': ' + text);
    assert.equal(decision.requiredYears, years, text);
  }
});

test('auto enrollment and old queue entries obey the current early-career filter', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  try {
    for (const [title, text, visible] of [
      ['Software Engineer Intern', 'Build Python APIs.', false],
      ['Data Engineer', 'Minimum: 3+ years of data engineering experience.', true],
      ['AI Engineer', "4+ years' experience building models.", false],
    ] as const) {
      store.enqueue('import', 'manual', title, {title, company: 'Example', location: 'Boston, MA', text});
      await new Worker(store, undefined, {autoTriage: false}).run(store.claim('fixture')!);
      const job = store.jobs().find(j => j.title === title)!;
      assert.ok(job);
      assert.equal(relevantJob(job), visible);
      enroll(store, job.id, 'APPLY', now);
      assert.equal(store.db.prepare('SELECT job_id FROM auto_apply WHERE job_id=?').get(job.id), undefined);
      store.db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','waiting_resume',?,?)")
        .run(job.id, now, now);
      autoTick(store, now);
      assert.match(String((db.prepare('SELECT reason FROM auto_apply WHERE job_id=?').get(job.id) as {reason: string}).reason),
        /early-career scope|Stretch/);
    }
  } finally { db.close(); }
});

// audit: "For over 50 years, organizations have trusted SAP … customer experience." put 3 SAP jobs out of scope.
// A sentence about the company's own years or customers isn't a requirement; one that addresses the candidate still is.
test('the company describing its own years or customers is not an experience requirement', () => {
  for (const about of ['For over 50 years, organizations have trusted SAP to bring out their best, from supply chain to customer experience.',
    'Over 20 years of experience serving customers worldwide.', 'Since 1998 we have built 25 years of experience in payments.',
    'For more than 30 years, our clients have relied on our experience.'])
    assert.equal(earlyCareer('Machine Learning Engineer', about).status, 'target', about);
  for (const [need, status] of [['3+ years of experience in machine learning.', 'stretch'], ['You have 5+ years of experience serving enterprise customers.', 'out'],
    ['Over 5 years of experience required.', 'out']] as const)
    assert.equal(earlyCareer('Machine Learning Engineer', need).status, status, need);
});
