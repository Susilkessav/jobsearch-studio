// postingBucket: Auto-apply's "already applied?" compares only addresses in the same bucket. It must never hide
// a match: whenever samePosting says yes, both addresses share a bucket.
import test from 'node:test';
import assert from 'node:assert/strict';
import {postingBucket, samePosting} from '../../apps/server/src/posting-match.ts';

test('postingBucket: every pair samePosting matches shares a bucket', () => {
  const urls = [
    'https://careers.formlabs.com/job/8402093/apply/?gh_jid=8402093', 'https://job-boards.greenhouse.io/embed/job_app?for=formlabs&validityToken=x&token=8402093',
    'https://job-boards.greenhouse.io/formlabs/jobs/8402093', 'https://job-boards.greenhouse.io/embed/job_app?for=formlabs&token=8402094',
    'https://job-boards.greenhouse.io/acme/jobs/1', 'https://job-boards.greenhouse.io/other/jobs/1',
    'https://jobs.ashbyhq.com/reducto/66e1299c-aaa9-4bee-b326-26afbd8b86ea', 'https://jobs.ashbyhq.com/reducto/66e1299c-aaa9-4bee-b326-26afbd8b86ea/application',
    'https://jobs.ashbyhq.com/reducto/aac35219-c38c-4490-8050-cee52e7dcf6b',
    'https://jobs.lever.co/hive/048a7a1a-b9c2-4d81-8b09-bb3a799588a6', 'https://jobs.lever.co/hive/048a7a1a-b9c2-4d81-8b09-bb3a799588a6/apply',
    'https://jobs.lever.co/hive/3a98cf1f-5f78-43a7-b160-da01d1127b0d',
    'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/Boston-MA/Data-Engineer_R123', 'https://acme.wd1.myworkdayjobs.com/Careers/job/Boston-MA/Data-Engineer_R123/apply',
    'https://example.com/careers/jobs/42', 'https://example.com/careers/jobs/42/apply', 'https://example.com/careers/jobs',
  ];
  let same = 0;
  for (const a of urls) for (const b of urls) if (samePosting(a, b)) { same++; assert.equal(postingBucket(a), postingBucket(b), `${a} ~ ${b}`); }
  assert.ok(same > urls.length, 'the list has matching pairs, not only each address with itself');
});
