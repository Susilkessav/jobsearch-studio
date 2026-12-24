// What proves an automatic run's form (safety reviews): only the form's own document, for this posting, on a
// system Studio knows. An address that names a posting or employer twice proves nothing. Nothing is opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import {claimKey, comparePosting, postingId, postingPage, samePosting} from '../../apps/server/src/posting-match.ts';
import {proofFor} from '../../apps/server/src/target.ts';
import {autoFixture, gh} from './auto-fixture.ts';

const U = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
// No press, redirect or address leads to proof: not another job's page, the employer's own, or any system's page that
// isn't one posting's form for this very job.
test('nothing but this posting\'s own form page is proof, whatever the page and however Studio got there', async () => {
  const f = await autoFixture();
  try {
    const own = 'https://careers.acme.com/jobs/data-engineer', id = await f.add('Acme', own);
    const none = (url: string, formUrl = url, frameUrl?: string, jobId = id) => assert.equal(proofFor(f.store, {jobId, url, formUrl, frameUrl, fresh: true}), null, `${url} ${frameUrl || ''}`);
    const shapes: ((who: string) => string)[] = [w => `https://careers-${w}.icims.com/jobs/1234567/login`, w => `https://apply.workable.com/${w}/j/ABCDEF1234/apply/`, w => `https://${w}.recruitee.com/o/data-engineer`,
      w => `https://${w}.bamboohr.com/careers/42`, w => `https://ats.rippling.com/${w}/jobs/${U(1)}/apply`, w => `https://careers.kula.ai/${w}/65073-ai-engineer/apply`,
      w => `https://job-boards.greenhouse.io/embed/job_app?for=${w}&token=5`, w => `https://jobs.lever.co/${w}/${U(2)}/apply`, w => `https://jobs.ashbyhq.com/${w}/${U(3)}/application`,
      w => `https://jobs.smartrecruiters.com/${w}/744000012345-data`, w => `https://${w}.wd1.myworkdayjobs.com/X/job/Austin/DE_R-12345`, w => `https://career9.successfactors.com/career?company=${w}`,
      w => `https://recruiting2.ultipro.com/${w}/JobBoard/x`, w => `https://jobs.dayforcehcm.com/en-US/${w}/CANDIDATEPORTAL`];
    for (const at of shapes) for (const who of ['acme', 'globex', 'acmeco2']) { none(at(who)); none(own, at(who), at(who)); }
    for (const url of [own, `${own}/apply`, 'https://careers.acme.com/apply', 'https://careers.acme.com/apply?slug=backend', 'https://careers.acme.com/apply/form', 'https://careers.acme.com/platform-engineer',
      'https://apply.workable.com/j/ABCDEF1234', 'https://acme.taleo.net/careersection/2/jobapply.ftl?job=1', 'https://acme.breezy.hr/p/1', 'https://login.icims.com/acme', 'https://globex.com/apply/form']) none(url);
    // The job's own address, on an employer's site or a system whose form page Studio doesn't know, with an id in it.
    for (const url of ['https://careers.acme.com/jobs/12345', 'https://careers.acme.com/view?job_id=12345', 'https://apply.workable.com/acme/j/AAAAAA1111/apply/', 'https://careers-acme.icims.com/jobs/1234567/engineer',
      'https://acme.bamboohr.com/careers/42', `https://ats.rippling.com/acme/jobs/${U(1)}/apply`, 'https://hire.example-platform.com/acme/data-engineer-12345']) none(url, url, undefined, await f.add('Acme', url));
  } finally { await f.close(); }
});
test('each known system: its exact form page, freshly loaded, for this posting; anything missing or different is not proof', async () => {
  const f = await autoFixture();
  try {
    for (const [saved, formUrl] of [[gh('acme', 5), gh('acme', 5)], [gh('acme', 6), 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=6'], [`https://jobs.ashbyhq.com/acme/${U(1)}`, `https://jobs.ashbyhq.com/acme/${U(1)}/application`],
      [`https://jobs.lever.co/acme/${U(2)}`, `https://jobs.lever.co/acme/${U(2)}/apply`], ['https://acme.wd1.myworkdayjobs.com/X/job/Austin/DE_R-12345', 'https://acme.wd1.myworkdayjobs.com/X/job/Austin/DE_R-12345/apply/applyManually']]) {
      const jobId = await f.add('Acme', saved), ok = {jobId, url: formUrl, formUrl, fresh: true}, p = (x: object) => proofFor(f.store, {...ok, ...x} as any);
      assert.equal(p({}), 'id', formUrl); assert.equal(p({url: 'https://www.acme.com/careers', frameUrl: formUrl}), 'id', 'in a frame');
      for (const x of [{fresh: false}, {fresh: undefined}, {fresh: 'true'}, {formUrl: undefined}, {formUrl: 'https://careers.acme.com/'}, {frameUrl: 'https://careers.acme.com/'}, {formUrl: formUrl.replace('https', 'http'), url: formUrl.replace('https', 'http')},
        {url: gh('acme', 99), frameUrl: formUrl}, {url: formUrl.replace(/acme/, 'globex'), formUrl: formUrl.replace(/acme/, 'globex')}]) assert.equal(p(x), null, `${formUrl} ${JSON.stringify(x)}`);
    }
    assert.equal(proofFor(f.store, {jobId: f.store.jobs().find(j => /lever/.test(j.url!))!.id, url: `https://jobs.lever.co/acme/${U(2)}`, formUrl: `https://jobs.lever.co/acme/${U(2)}`, fresh: true}), null, "Lever's description isn't its form");
    const bare = await f.add('Acme', 'https://careers.acme.com/role?gh_jid=77'), frame = (n: number) => `https://job-boards.greenhouse.io/embed/job_app?for=acme&token=${n}`;
    const at = (url: string, n: number) => proofFor(f.store, {jobId: bare, url, formUrl: frame(n), frameUrl: frame(n), fresh: true});
    assert.deepEqual([at('https://careers.acme.com/role?gh_jid=77', 77), at('https://careers.acme.com/role?gh_jid=77', 78), at('https://evil.example/?gh_jid=77', 77), at('https://careers.acme.com/jobs', 77)], ['id', null, null, null]);
  } finally { await f.close(); }
});

test('a job id or employer given twice, or two ways, is a conflict everywhere', async () => {
  const G = 'https://job-boards.greenhouse.io', page = 'https://careers.acme.com/role?gh_jid=111', A = 'https://jobs.ashbyhq.com/acme/';
  for (const [own, bad] of [
    [page, `${page}&gh_jid=222`], [page, `${page}&gh_jid=111`], [page, `${page}&GH_JID=222`], [page, `${page}&gh%5Fjid=222`], [page, `${page}&gh%255Fjid=222`], [page, `${page}&gh_jid[]=222`],
    [gh('acme', 111), `${G}/embed/job_app?for=acme&token=111&token=222`], [gh('acme', 111), `${G}/embed/job_app?for=acme&for=evil&token=111`], [gh('acme', 111), `${G}/embed/job_app?for=acme&for=acme&token=111`],
    [gh('acme', 111), `${G}/acme/jobs/111?GH_JID=222`], [gh('acme', 111), `${G}/acme/jobs/111?token=222`], [gh('acme', 111), `${G}/acme/jobs/111?for=evil`],
    ['https://acme.com/c?ashby_jid=' + U(1), `https://acme.com/c?ashby_jid=${U(1)}&Ashby_Jid=${U(2)}`], [A + U(1), `${A}${U(1)}?ashby_jid=${U(2)}`],
    ['https://ats.rippling.com/acme/jobs/' + U(1), `https://ats.rippling.com/acme/jobs/${U(1)}/apply?jobBoardSlug=evil`], ['https://ats.rippling.com/acme/jobs/' + U(1), `https://ats.rippling.com/acme/jobs/${U(1)}/apply?jobId=${U(2)}`],
    ['https://acme.com/view?job_id=12345', 'https://acme.com/view?job_id=12345&JOB_ID=99999'], ['https://careers-acme.icims.com/jobs/12345/engineer', 'https://careers-acme.icims.com/jobs/12345/engineer?job=54321'],
  ]) assert.deepEqual([comparePosting(own, bad), postingPage(bad), postingId(bad), samePosting(own, bad)], ['different', false, null, false], bad);
  assert.equal(comparePosting(gh('acme', 111), `${G}/embed/job_app?for=acme&token=111`), 'same', 'the ordinary form still matches');
  // Through /ready.
  const f = await autoFixture();
  try {
    const id = await f.add('Acme', gh('acme', 111)); await f.act(id, 'schedule');
    const r = await f.ready(await f.next(), {url: `${G}/embed/job_app?for=acme&token=111&token=222`});
    assert.deepEqual([r.ok, r.dispatchId, r.code], [false, undefined, 'identity_conflict']);
  } finally { await f.close(); }
});

test('a claim key never holds what an address carries in its query', () => {
  const a = claimKey('https://careers.acme.com/apply/job-x?code=SECRET&state=1')!, b = claimKey('https://careers.acme.com/apply/job-x?code=OTHER&state=1');
  assert.ok(!/SECRET|state/.test(a), a); assert.notEqual(a, b); assert.equal(a, claimKey('https://careers.acme.com/apply/job-x?code=SECRET&state=1'));
  assert.ok(!/SECRET/.test(claimKey('https://careers.acme.com/#/apply/x?token=SECRET')!));
});
