// Two links are the same posting, different ones, or unknown (UNIVERSAL-APPLYING.md 1.1). "Different" always
// refuses, so it must be sure; "same" lets an automatic run fill, so it needs the posting's id with its board, tenant or
// site. The answer never depends on which link comes first, and the same posting always has the same claim key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {claimKey, comparePosting, postingId, samePosting} from '../../apps/server/src/posting-match.ts';
import {formPosting, postingKey, workdayIdentity} from '../../apps/server/src/importers.ts';

const A = 'fdc2d301-8f93-408f-93c2-3a599943558a', B = '00000000-8f93-408f-93c2-3a599943558a';
const check = (expected: string, a: string, b: string, why = '') => {
  assert.equal(comparePosting(a, b), expected, `${why}: ${a} and ${b}`);
  assert.equal(comparePosting(b, a), expected, `the other way round: ${b} and ${a}`);
  if (expected === 'same') assert.equal(claimKey(a), claimKey(b), `one claim key: ${a}`);
};

test('Greenhouse: the id and the board; a bare gh_jid only on its own site', () => {
  const gh = 'https://job-boards.greenhouse.io/acme/jobs/123';
  check('same', gh, 'https://boards.greenhouse.io/embed/job_app?for=acme&token=123');
  check('same', gh, `${gh}/confirmation?utm_source=x`);
  check('different', gh, 'https://job-boards.greenhouse.io/acme/jobs/124');
  check('different', gh, 'https://job-boards.greenhouse.io/other/jobs/123', 'the same id on another board');
  check('different', gh, 'https://job-boards.greenhouse.io/other', "another employer's board, no posting named");
  check('unknown', gh, 'https://careers.acme.com/job?gh_jid=123', 'the page names no board');
  check('unknown', gh, 'https://evil.example/job?gh_jid=123');
  check('different', gh, 'https://careers.acme.com/job?gh_jid=124');
  check('same', 'https://careers.acme.com/job/123?gh_jid=123', 'https://careers.acme.com/job/123/apply/?gh_jid=123');
  check('unknown', 'https://careers.acme.com/job?gh_jid=123', 'https://jobs.other.com/job?gh_jid=123');
  check('different', gh, `${gh}?gh_jid=999`, 'an address naming two postings proves neither');
  check('different', gh, `https://jobs.ashbyhq.com/acme/${A}`, 'a posting on another application system');
  check('unknown', gh, gh.replace('https:', 'http:'), 'never the same over plain http');
  assert.deepEqual(postingId(gh), {system: 'greenhouse', owner: 'acme', id: '123'});
  assert.deepEqual(postingId('https://careers.acme.com/job?gh_jid=123'), {system: 'greenhouse', owner: null, id: '123'});
});

test('Ashby, Lever and SmartRecruiters', async () => {
  const ashby = `https://jobs.ashbyhq.com/Acme%20Inc/${A}`;
  check('same', ashby, `https://jobs.ashbyhq.com/acme%20inc/${A.toUpperCase()}/application?embed=js`);
  check('different', ashby, `https://jobs.ashbyhq.com/Acme%20Inc/${B}`);
  check('different', ashby, `https://jobs.ashbyhq.com/other/${A}`, 'another organisation');
  check('unknown', ashby, `https://evil.example/?ashby_jid=${A}`, 'an id in another site’s address proves nothing');
  assert.equal(claimKey(`https://jobs.ashbyhq.com/acme/${A}/application`), `ashby:acme:${A}`);
  check('same', `https://jobs.lever.co/acme/${A}`, `https://jobs.lever.co/acme/${A}/apply?lever-source=x`);
  check('different', `https://jobs.lever.co/acme/${A}`, `https://jobs.lever.co/acme/${B}/apply`);
  check('different', `https://jobs.lever.co/acme/${A}`, `https://jobs.lever.co/beta/${A}`);
  const sr = 'https://jobs.smartrecruiters.com/AcmeInc/3743990016892096-junior-developer', form = `https://jobs.smartrecruiters.com/oneclick-ui/company/AcmeInc/publication/${A}`;
  check('same', sr, 'https://careers.smartrecruiters.com/acmeinc/3743990016892096');
  check('different', sr, 'https://jobs.smartrecruiters.com/Other/3743990016892096-junior-developer');
  check('different', sr, form.replace('AcmeInc', 'Other'), "another employer's form");
  check('unknown', sr, form, 'the form was not looked up yet');
  await formPosting(form, async url => ({url, body: JSON.stringify({postingUrl: sr})}));
  check('same', sr, `${form}?dcr_ci=AcmeInc`, 'the form is compared as its posting');
  check('different', sr.replace('2096', '2097'), form);
});

test('Workday: /details/ and /job/ links, two career sites, two places', () => {
  const at = (path: string, tenant = 'visa') => `https://${tenant}.wd5.myworkdayjobs.com/${path}`;
  const job = at('en-US/Visa/job/Austin-TX/Software-Engineer_REF090714W-1'), details = at('Visa/details/Software-Engineer_REF090714W-1?q=x');
  check('same', job, details); check('same', job, `${at('Visa/details/Software-Engineer_REF090714W-1')}/apply/applyManually`);
  assert.ok(samePosting(job, details) && samePosting(details, job), 'the older check reads it too');
  check('different', job, details.replace('090714', '090715'));
  check('different', job, details.replace('visa.', 'other.'), 'the same requisition at another employer');
  check('different', job, at('login', 'other'), "another tenant's sign-in page");
  check('unknown', job, at('en-US/Visa/userHome'), 'the same tenant, no posting named');
  check('same', job, at('en-US/Visa/job/Austin%2C-TX/Software-Engineer_REF090714W-1/apply'), 'the place written another way');
  check('different', job, at('Visa/job/Foster-City-CA/Software-Engineer_REF090714W-1'), 'one requisition posted in two places');
  check('unknown', job, at('Visa/job/Austin-TX-US/Software-Engineer_REF090714W-1'), 'part of the same place: not sure');
  check('same', at('SiteA/job/Austin/Engineer_2642995'), at('SiteB/job/Austin/Engineer_2642995-2'), 'one requisition on two career sites');
  check('different', at('SiteA/job/Austin/Engineer_2642995'), at('SiteB/job/Dallas/Engineer_2642995-2'));
  check('unknown', at('A/details/Engineer_2642995'), at('A/job/Dallas/Engineer_2642995-2'), 'another copy, and one link says no place');
  // A requisition number that only looks like a repeat: the last part is the number itself.
  check('different', at('A/job/Austin/Engineer_R-2024-15'), at('A/job/Austin/Engineer_R-2024-16'));
  check('different', at('A/job/Austin/Engineer_JR-12'), at('A/job/Austin/Engineer_JR-13'));
  check('unknown', at('A/job/Austin/Engineer_R12'), at('A/job/Austin/Engineer_R12-1'));
  const uw = (t: string, n = 138440) => `https://wd5.myworkdaysite.com/en-US/recruiting/${t}/Site/job/Seattle-WA/Engineer_REQ-0000${n}`;
  check('different', uw('uw'), uw('wsu')); check('different', uw('uw'), uw('uw', 138441));
  check('different', uw('uw'), 'https://wd5.myworkdaysite.com/recruiting/wsu/Site/login', "another tenant on the shared host");
  assert.deepEqual(postingId(job), {system: 'workday', owner: 'visa.wd5.myworkdayjobs.com', id: 'REF090714W'});
});

test('Reading /details/ links changes no key saved in the database', () => {
  const details = 'https://visa.wd5.myworkdayjobs.com/en-US/Visa/details/Software-Engineer_REF090714W-1';
  // postingKey is how the whole database is deduplicated, and the importer keys a document by workdayIdentity: a new
  // key for an old /details/ link would split or merge jobs that are already there.
  assert.equal(postingKey(details), `url:${details}`); assert.equal(workdayIdentity(details), null);
  assert.equal(workdayIdentity(details, true), 'visa.wd5.myworkdayjobs.com:REF090714W-1');
  assert.equal(postingKey(details.replace('/details/', '/job/Austin-TX/')), 'workday:visa.wd5.myworkdayjobs.com:REF090714W');
});

test('Any other site: the whole address, never part of it', () => {
  const kula = 'https://careers.kula.ai/aifund/65073-ai-engineer';
  check('same', kula, `${kula}/apply/?jr_id=6aed&utm_source=x`);
  check('different', kula, 'https://careers.kula.ai/aifund/65074-ai-engineer');
  check('unknown', kula, 'https://careers.kula.ai/aifund/65073-machine-learning-engineer', 'the same number, other words');
  check('different', 'https://www.amazon.jobs/en/jobs/2900001/ml-engineer', 'https://www.amazon.jobs/en/jobs/2900002/ml-engineer/apply');
  check('different', 'https://careers.acme.com/jobs/engineer-lce', 'https://careers.acme.com/jobs/senior-engineer-oms', 'two postings side by side');
  check('different', 'https://acme.com/apply?jobId=1', 'https://acme.com/apply?jobId=2');
  check('unknown', 'https://careers.acme.com/jobs/engineer-lce', 'https://careers.acme.com/jobs/login', 'its sign-in page');
  check('unknown', 'https://careers.acme.com/jobs/engineer-lce', 'https://careers-acme.icims.com/jobs/1234567/engineer-lce/job', 'another site: the numbers are not comparable');
  check('unknown', 'https://acme.com/apply/1/step/1', 'https://acme.com/apply/1/step/2', 'steps of one form');
  // An address that names no one posting is never the same posting, not even as itself.
  for (const u of ['https://acme.com/', 'https://acme.com/careers', 'https://acme.com/en/us/careers/search-results?keywords=x', 'https://accounts.acme.com/o/authorize?client=1',
    'https://online.adp.com/signin/v1/?APPID=WFNPortal', 'https://www.amazon.jobs/en/account/signin']) check('unknown', u, u);
  // "code", "s" and "t" are dropped as tracking when deduplicating, but on some sites they are the job.
  check('unknown', 'https://acme.com/jobs/view?code=A1', 'https://acme.com/jobs/view?code=B2');
  check('unknown', 'https://acme.com/hire/#/job/1', 'https://acme.com/hire/#/job/2', 'pages told apart only after the #');
  assert.equal(claimKey('https://careers.acme.com/jobs/data-engineer/?utm_source=x'), 'url:https://careers.acme.com/jobs/data-engineer');
  check('unknown', 'not a link', kula); assert.equal(claimKey('not a link'), null); assert.equal(postingId(kula), null);
});
