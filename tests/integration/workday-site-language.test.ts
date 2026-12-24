// A Workday site on myworkdaysite.com (UW) puts a language part before /recruiting/ on some pages: the posting
// was …/recruiting/uw/UWHires/job/…, the apply page …/en-US/recruiting/uw/UWHires/job/…/apply/applyManually. The tenant
// read as "" on the second, so the page was never this job: Auto-apply found "no form or sign-in", the panel offered to
// import it again (a second job), and Fill refused to create the account. Both are now the same posting.
import test from 'node:test';
import assert from 'node:assert/strict';
import {samePosting} from '../../apps/server/src/posting-match.ts';
import {postingKey, workdayIdentity} from '../../apps/server/src/importers.ts';

const POSTING = 'https://wd5.myworkdaysite.com/recruiting/uw/UWHires/job/Seattle-WA/AI-Research-Engineer_REQ-0000138440';
const APPLY = 'https://wd5.myworkdaysite.com/en-US/recruiting/uw/UWHires/job/Seattle%2C-WA/AI-Research-Engineer_REQ-0000138440/apply/applyManually';
const LOGIN = 'https://wd5.myworkdaysite.com/en-US/recruiting/uw/UWHires/login?redirect=%2Fen-US%2Frecruiting%2Fuw%2FUWHires%2Fjob%2FSeattle%252C-WA%2FAI-Research-Engineer_REQ-0000138440%2Fapply%2FapplyManually';

test('a Workday site page with a language part is its posting', () => {
  assert.equal(workdayIdentity(APPLY), 'wd5.myworkdaysite.com/uw:REQ-0000138440');
  assert.ok(samePosting(POSTING, APPLY), 'the apply page');
  assert.ok(samePosting(POSTING, LOGIN), 'its sign-in page, by its redirect');
  assert.equal(postingKey(POSTING), postingKey(APPLY), 'one job: the copy imported from the apply page merges');
  assert.ok(!samePosting(POSTING, APPLY.replace('/uw/', '/wsu/')), 'another tenant is not');
  assert.ok(!samePosting(POSTING, APPLY.replace('0000138440', '0000138441')), 'another requisition is not');
});
