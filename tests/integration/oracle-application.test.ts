import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {extension} from '../../apps/server/src/extension.ts';
import {atsFormPage, claimKey, comparePosting, postingBucket, postingId, samePosting} from '../../apps/server/src/posting-match.ts';

const posting = 'https://fa-extu-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/4658';
const form = `${posting}/apply/section/1`;

test('Oracle numbered application steps keep the tenant, career site and posting distinct', () => {
  assert.equal(samePosting(posting, form), true);
  assert.equal(comparePosting(posting, form), 'same');
  assert.equal(samePosting(posting, `${posting}/apply/email`), true);
  assert.equal(comparePosting(posting, `${posting}/apply/email`), 'same');
  assert.equal(claimKey(posting), claimKey(`${posting}/apply/email`));
  assert.equal(comparePosting(form, `${posting}/apply/section/2`), 'same');
  assert.equal(claimKey(posting), claimKey(form));
  assert.equal(postingBucket(posting), postingBucket(form));
  assert.equal(postingId(form)?.id, '4658');
  for (const other of [form.replace('/4658/', '/4659/'), form.replace('/CX_1/', '/CX_2/'),
    form.replace('fa-extu-saasfaprod1.', 'another-tenant.'), `${form}?jobId=9999`, `${form}?jobId=4658&jobId=4658`]) {
    assert.equal(samePosting(posting, other), false, other);
    assert.equal(comparePosting(posting, other), 'different', other);
  }
  assert.equal(samePosting(posting, `${form}#job/9999`), false);
  assert.notEqual(comparePosting(posting, `${form}#job/9999`), 'same');
  for (const other of [form.replace('https://', 'http://'), form.replace('.com/', '.com:8443/'), form.replace('https://', 'https://user@')]) {
    assert.equal(samePosting(posting, other), false, other);
    assert.notEqual(comparePosting(posting, other), 'same', other);
  }
  assert.equal(atsFormPage(form), false, 'manual recognition does not enable automatic submission on Oracle');
});

test('the Oracle application matches its imported job even while its resume needs approval', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  extension(app, store, '.', async () => {throw new Error('No network in this fixture');});
  try {
    store.enqueue('import', 'manual', 'oracle', {company:'Akamai Career Site', title:'Software Engineer',
      location:'US', text:'Python and SQL.', url:posting});
    await new Worker(store).run(store.claim('test')!);
    const jobId = store.jobs()[0].id;
    const r = await app.inject(`/api/v1/extension/match?url=${encodeURIComponent(form)}`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().match?.id, jobId);
    assert.equal(r.json().match?.artifactSha, null, 'matching never invents a resume approval');
    assert.equal(r.json().match?.proof, 'match');
    assert.deepEqual(r.json().ready, []);
    const auto = await app.inject(`/api/v1/extension/match?auto=1&jobId=${jobId}&url=${encodeURIComponent(form)}`);
    assert.notEqual(auto.json().match?.proof, 'id', 'an automatic run still needs its own proof');
  } finally {await app.close(); db.close();}
});
