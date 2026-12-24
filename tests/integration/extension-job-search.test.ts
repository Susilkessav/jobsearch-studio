// The side panel's job picker searches every job of yours: a job you'd just imported wasn't there, since the
// picker listed only jobs with an approved resume. Words search like the top bar, a pasted link finds its posting, a
// skipped job isn't offered, and each says whether it has an approved resume (Fill needs one).
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {extension} from '../../apps/server/src/extension.ts';
import {approveFixtureResume} from './approved-artifact.ts';

test('the job picker finds any of your jobs, by words or by its link', async () => {
  const store = new Store(database(':memory:')), app = Fastify();
  extension(app, store, '.', async url => ({url, body: ''}));
  const add = async (title: string, company: string, url: string) => {
    store.enqueue('import', 'manual', url, {title, company, location: 'Boston, MA, US', text: `${title}\nPython and SQL.\n0-2 years.`, url});
    await new Worker(store).run(store.claim('t')!);
    return store.jobs().find(j => j.url === url)!.id;
  };
  const fresh = await add('Data Engineer I', 'Zephyr Labs', 'https://job-boards.greenhouse.io/zephyr/jobs/77');
  const ready = await add('ML Engineer I', 'Quill AI', 'https://jobs.ashbyhq.com/quill/5c1f2b9e-0d7e-4a8a-9b0e-1f2a3b4c5d6e');
  const gone = await add('Data Engineer I', 'Zephyr Robotics', 'https://jobs.lever.co/zephyrrobotics/1');
  approveFixtureResume(store, ready);
  const j = store.job(gone)!; store.userState(gone, 'dismissed', j.userRevision);
  const find = async (q: string) => (await app.inject(`/api/v1/extension/jobs?q=${encodeURIComponent(q)}`)).json().jobs;
  try {
    const zephyr = await find('zephyr');
    assert.deepEqual(zephyr.map((x: any) => x.jobId), [fresh], 'the job just imported, and not the one you skipped');
    assert.match(zephyr[0].status, /No resume yet$/);
    assert.deepEqual((await find('https://job-boards.greenhouse.io/zephyr/jobs/77?gh_src=li')).map((x: any) => x.jobId), [fresh], 'by its link');
    assert.match((await find('quill'))[0].status, /Approved resume$/);
  } finally { await app.close(); }
});
