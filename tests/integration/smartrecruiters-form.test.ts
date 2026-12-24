// SmartRecruiters' one-click form (jobs.smartrecruiters.com/oneclick-ui/company/<co>/publication/<uuid>) names its
// posting by a uuid, not the posting id in the job's link. Fill refused it as "not this job" (SBT Global
// times) and an import of the form made a second job. The form is now read as its posting, from the public API.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {extension} from '../../apps/server/src/extension.ts';
import {classify, formPosting} from '../../apps/server/src/importers.ts';

const POSTING = 'https://jobs.smartrecruiters.com/SBTGlobalInc/3743990016892096-junior-full-stack-developer';
const FORM = 'https://jobs.smartrecruiters.com/oneclick-ui/company/SBTGlobalInc/publication/4ed905c2-8609-42f6-a38d-85693e13a0f1?dcr_ci=SBTGlobalInc';
const OTHER = 'https://jobs.smartrecruiters.com/oneclick-ui/company/SBTGlobalInc/publication/11111111-2222-3333-4444-555555555555';
const api = (asked: string[]) => async (url: string) => {
  asked.push(url);
  const body = url.endsWith('/4ed905c2-8609-42f6-a38d-85693e13a0f1') || url.endsWith('/3743990016892096')
    ? {id: '3743990016892096', uuid: '4ed905c2-8609-42f6-a38d-85693e13a0f1', name: 'Junior Full Stack Developer', company: {name: 'SBT Global, Inc.'},
      location: {city: 'Plano', region: 'TX', country: 'us'}, postingUrl: POSTING,
      jobAd: {sections: {jobDescription: {title: 'About the role', text: '<p>Build web apps in TypeScript and Python.</p>'}}}}
    : {id: '9', postingUrl: 'https://jobs.smartrecruiters.com/SBTGlobalInc/9-another-role'};
  return {body: JSON.stringify(body), url};
};

test('a SmartRecruiters one-click form is its posting', async () => {
  assert.deepEqual(classify(FORM), {kind: 'smartrecruiters', company: 'SBTGlobalInc', id: '4ed905c2-8609-42f6-a38d-85693e13a0f1'});
  const asked: string[] = [];
  assert.equal(await formPosting(FORM, api(asked)), POSTING);
  assert.equal(await formPosting(FORM, api(asked)), POSTING, 'kept: asked once');
  assert.equal(asked.length, 1);
  assert.equal(await formPosting('https://jobs.ashbyhq.com/x/1/application', api(asked)), 'https://jobs.ashbyhq.com/x/1/application', 'other sites as they are');

  const db = database(':memory:'), store = new Store(db);
  const app = Fastify();
  try {
    store.enqueue('import', 'manual', 'sbt', {url: POSTING});
    await new Worker(store, (async (u: string) => ({...(await api([])(u)), status: 200})) as any).run(store.claim('t')!);
    const job = store.jobs()[0];
    assert.ok(job, 'the posting imported');
    extension(app, store, '.', api([]));
    const match = async (u: string) => (await app.inject({url: `/api/v1/extension/match?url=${encodeURIComponent(u)}&jobId=${job.id}`})).json().match;
    assert.equal((await match(FORM))?.id, job.id, 'the form is verified as this job');
    assert.notEqual((await match(OTHER))?.id, job.id, "another posting's form is not");
  } finally { await app.close(); db.close(); }
});
