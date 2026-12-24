// Email receipts: the classifier, the employer match and the three-way verdict. Every case copies the shape of a real
// email from the inbox survey (sender + subject), with made-up companies where it matters; the traps are the ones the
// survey found (one employer's earlier application, two one employer jobs, short names, look-alike subjects).
import test from 'node:test';
import assert from 'node:assert/strict';
import {kindOf, names, decide, companyKey, tenantOfMail, tenantOfUrl, type Attempt, type MailFacts} from '../../apps/server/src/receipts.ts';

const T0 = Date.parse('2026-11-07T14:25:00Z');
// The reader fetches the body of any email about an open application; by default these bodies repeat the subject.
const mail = (from: string, subject: string, at = T0 + 60 * 60000, excerpt: string | undefined = subject): MailFacts => ({id: Math.random().toString(36), from, subject, date: at, excerpt});
const attempt = (company: string, title = 'Software Engineer I', url: string | null = null, startedAt = T0, jobId = companyKey(company) + ':' + title): Attempt => ({jobId, company, title, url, startedAt});

test('kind: confirmations in each ATS\'s real wording', () => {
  for (const s of ['Thank You For Applying!', 'Thank you for your application', 'Application Received', 'Thank you for applying to Keyfactor, Inc.', 'Nordstrom: Application Confirmation',
    "We've received your application to Nooks! | Software Engineer", 'Mechanize application confirmation', 'Thanks for applying to Coinflow!', 'We received your application- Natural Habitat Adventures',
    'Thank you for applying at AMD, Inc.', 'Your application for Software Engineer 1, Full-Stack has been received by COOK', "Cedars-Sinai Careers: We’ve received your application for Clinical Research Data Specialist",
    'Thanks for applying at Moody\'s!', 'Application to Optexity - 9/1/2026 - Founding Forward Deployed Engineer (USA)', 'Thank you for Applying! What\'s Next?',
    'You have successfully applied to NIKE!', 'Thank you for your resume submission with Voya', 'Job Application Submission Confirmation!', 'Success! Your Job Application for Associate Engineer Has Been Submitted',
    'Medical Mutual Application Acknowledgement', 'Your Centene application is under review', 'Thank you - we\'ve received your job application', 'We Received Your Application for Software Test Engineer – 31165820',
    'We are reviewing your application for Engineer, Software Engineer', 'Wesco Careers - Thank You for Your recent Job Application', 'Mibura Inc. has received your application', 'We\u00a0Received\u00a0Your Application for Software Test Engineer'])
    assert.equal(kindOf({subject: s}), 'confirmation', s);
});

test('kind: look-alikes are never confirmations', () => {
  const cases: [string, string][] = [
    ['Security code for your application to The New York Times', 'code'], ['Verify your candidate account', 'code'], ["Moody's Careers Candidate Account Created", 'code'],
    ['One-Time Password for Candidate Account Verification', 'code'],
    ['Your job application is incomplete!', 'not_finished'], ["You've started your job application!", 'not_finished'],
    ['Complete Your AI Engineer I Application at Federal Express Corporation', 'not_finished'], ['Reminder: Complete Your AI Engineer I Application at Federal Express Corporation', 'not_finished'],
    ['EEO survey for Founding Applied AI Engineer, at JeffreyM Consulting', 'other'],
    ['An Update on Your Application to Zebra Technologies', 'update'], ['Information about your application to Appian', 'update'], ['Important information about your application to Digital Hands', 'update'],
    ['No interview for  Documentum Developer, Jr', 'rejection'], ['Application Status from First Citizens Bank', 'update'], ['Regarding your application with ZEFR!', 'update'],
    ['Weekly newsletter: 10 jobs for you', 'other'], ['Thank you for submitting your response', 'other'], ['Jane, thank you for submitting your video interview', 'other'],
    ['Reminder: Tell us about your Application experience!', 'other'], ['Sign-in link for your application at Maverick Power', 'code'], ['Welcome to Serrala - Your candidate profile has been created!', 'code'],
    ['Complete the application for QA Analyst I', 'not_finished'], ['Amazon application: Status update', 'update'], ['Update on your Duolingo Application', 'update'], ['Abbott Application Feedback', 'update'],
  ];
  for (const [s, want] of cases) assert.equal(kindOf({subject: s}), want, s);
});

test('kind: "thank you for your interest" needs the body; a rejection inside it is an update', () => {
  assert.equal(kindOf({subject: 'Thank You for Your Interest in The Home Depot', excerpt: 'We have received your application and will review it.'}), 'confirmation');
  assert.equal(kindOf({subject: 'Thank You for Your Interest in The Home Depot', excerpt: 'Unfortunately, we have decided to move forward with other candidates.'}), 'rejection');
});

test('generic subjects are read by the body', () => {
  assert.equal(kindOf({subject: 'Your recent job application for Software Engineer - 1417', excerpt: 'Thank you for applying. We have received your application.'}), 'confirmation');
});

test('employer: whole names, legal suffixes, ATS tenants; short names never match inside other words', () => {
  assert.equal(companyKey('Keyfactor, Inc.'), 'keyfactor');
  assert.equal(names(mail('no-reply@us.greenhouse-mail.io', 'Thank you for applying to Keyfactor, Inc.'), attempt('Keyfactor')), true);
  assert.equal(names(mail('noreply@candidates.workablemail.com', 'Thanks for applying to Amazon'), attempt('AI Fund')), false, '"AI Fund" is not in "Amazon"');
  assert.equal(names(mail('no-reply@ashbyhq.com', 'Meow Application Update'), attempt('Meow')), true);
  assert.equal(names(mail('no-reply@ashbyhq.com', 'Your homeowner application'), attempt('Meow')), false);
  // Workday: the subject is generic; the sender's tenant is the posting's tenant.
  assert.equal(tenantOfMail('Abbott <abbott@myworkday.com>'), 'abbott');
  assert.equal(tenantOfUrl('https://abbott.wd5.myworkdayjobs.com/en-US/abbottcareers/job/X_R1'), 'abbott');
  assert.equal(names(mail('abbott@myworkday.com', 'Thank You For Applying!'), attempt('Abbott Laboratories', 'Engineer', 'https://abbott.wd5.myworkdayjobs.com/x/job/X_R1')), true);
  assert.equal(names(mail('ally@myworkday.com', 'Thank You For Applying!'), attempt('Abbott Laboratories', 'Engineer', 'https://abbott.wd5.myworkdayjobs.com/x/job/X_R1')), false, 'another Workday tenant');
  assert.equal(tenantOfMail('amd+autoreply@talent.icims.com'), 'amd');
  assert.equal(names(mail('amd+autoreply@talent.icims.com', 'Thank you for applying!'), attempt('AMD')), true, 'iCIMS tenant = the company name');
  assert.equal(tenantOfMail('no-reply@myworkday.com'), null, 'a generic sender is no tenant');
  // A Workday site (UW): the tenant is in the path, with or without a language part.
  const uw = 'https://wd5.myworkdaysite.com/en-US/recruiting/uw/UWHires/job/Seattle%2C-WA/AI-Research-Engineer_REQ-0000138440/apply';
  assert.equal(tenantOfUrl(uw), 'uw');
  assert.equal(tenantOfUrl('https://wd5.myworkdaysite.com/recruiting/uw/UWHires/job/Seattle-WA/X_REQ-1'), 'uw');
  assert.equal(names(mail('My Workday UW <uw@otp.workday.com>', 'Thank you for applying'), attempt('University of Washington', 'AI Research Engineer', uw)), true);
  assert.equal(names(mail('wsu@otp.workday.com', 'Thank you for applying'), attempt('University of Washington', 'AI Research Engineer', uw)), false, 'another tenant');
});

test('verdict: completed only for one open attempt, after its Fill', () => {
  const v = decide(mail('no-reply@us.greenhouse-mail.io', 'Thank you for applying to Ludo Robotics'), [attempt('Ludo Robotics', 'ML/AI Engineer'), attempt('Smartsheet')]);
  assert.deepEqual([v.verdict, (v as any).jobId], ['completed', 'ludo robotics:ML/AI Engineer']);
});

test('verdict traps from your inbox', () => {
  // one employer thanked you for an earlier application; the tool's Fill was.
  const nov2 = decide(mail('no-reply@us.greenhouse-mail.io', 'Thank you for applying to Smartsheet', Date.parse('2026-11-02T21:42:00Z')), [attempt('Smartsheet')]);
  assert.equal(nov2.verdict, 'unknown'); assert.match(nov2.reason, /before you pressed Fill/);
  // Two one employer jobs filled the same day; Greenhouse names only the company.
  const two = [attempt('Affirm', 'Software Engineer, Early Career (SF)'), attempt('Affirm', 'Software Engineer I, Fullstack (Search)')];
  const amb = decide(mail('no-reply@us.greenhouse-mail.io', 'Thank you for applying to Affirm'), two);
  assert.equal(amb.verdict, 'unknown'); assert.equal((amb as any).jobIds.length, 2);
  // ...unless the email names one of them.
  const named = decide(mail('no-reply@ashbyhq.com', 'Thank you for applying to Affirm | Software Engineer I, Fullstack (Search)'), two);
  assert.deepEqual([named.verdict, (named as any).jobId], ['completed', 'affirm:Software Engineer I, Fullstack (Search)']);
  // A security code for the same company is not a receipt.
  assert.equal(decide(mail('no-reply@us.greenhouse-mail.io', 'Security code for your application to Smartsheet'), [attempt('Smartsheet')]).verdict, 'ignored');
  // An incomplete-application email: not completed, so Today can remind you.
  const inc = decide(mail('fedex@paradox.ai', 'Complete Your AI Engineer I Application at Federal Express Corporation'), [attempt('Federal Express Corporation', 'AI Engineer I')]);
  assert.equal(inc.verdict, 'not_completed');
  // Applications this tool never saw are ignored, not asked about.
  assert.equal(decide(mail('nordstrom@myworkday.com', 'Nordstrom: Application Confirmation'), [attempt('Smartsheet')]).verdict, 'ignored');
  // A rejection titled like a thank-you: the body decides.
  assert.equal(decide(mail('no-reply@us.greenhouse-mail.io', 'Thank you for your application to Smartsheet', undefined, 'Thank you for applying. Unfortunately, we have decided to move forward with other candidates.'), [attempt('Smartsheet')]).verdict, 'status', 'a rejection is never a receipt: it is suggested for your Yes');
  // Without the email text nothing is recorded.
  assert.equal(decide(mail('no-reply@us.greenhouse-mail.io', 'Thank you for applying to Smartsheet', undefined, ''), [attempt('Smartsheet')]).verdict, 'unknown');
  // Clock skew: an email stamped a minute before the Fill still counts.
  assert.equal(decide(mail('no-reply@us.greenhouse-mail.io', 'Thank you for applying to Smartsheet', T0 - 60000), [attempt('Smartsheet')]).verdict, 'completed');
});
