// Ashby forms read ahead (the saved one employer page's own form data, no network): the answer sheet has Ashby's questions
// with their required flags, Needs you lists them for a queued application, and an answer saved for the job comes back
// to Fill on the page by the field's id.
import test from 'node:test';
import assert from 'node:assert/strict';
import {recorded} from './recorded.ts';
import {existsSync, readFileSync} from 'node:fs';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {buildSheet, needs, saveAnswers} from '../../apps/server/src/forms.ts';
import {enroll} from '../../apps/server/src/auto.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

const HAR = 'tests/fixtures/ashby-reducto.har', har = existsSync(HAR) && JSON.parse(readFileSync(HAR, 'utf8'));
const posting = har && JSON.parse(har.log.entries.find((e: any) => /op=ApiJobPosting/.test(e.request.url)).response.content.text);

test('Ashby: questions read ahead, listed in Needs you, and a saved answer fills the page by id', recorded(HAR), async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'ashby', {url: 'https://jobs.ashbyhq.com/reducto/66e1299c-aaa9-4bee-b326-26afbd8b86ea/application', title: 'Software Engineer', company: 'Reducto', location: 'San Francisco', text: 'Python.'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const asked: any[] = [], post = async (url: string, body: any) => { asked.push({url, body}); return posting; };
  const app = await createApp(store);
  try {
    const sheet = (await buildSheet(store, jobId, {post}))!;
    assert.deepEqual([sheet.source, sheet.board, asked[0].body.variables], ['ashby', 'reducto', {organizationHostedJobsPageName: 'reducto', jobPostingId: '66e1299c-aaa9-4bee-b326-26afbd8b86ea'}]);
    const row = (label: string) => sheet.rows.find(r => r.label.startsWith(label))!;
    assert.deepEqual([row('Email').status, row('Email').required, row('Resume').type], ['fill', true, 'file']);
    assert.equal(row('Will you now or in the future require Reducto').sensitive, true, 'sponsorship is still sensitive');
    assert.deepEqual([row('Have you worked at a startup?').options, row('Have you worked at a startup?').status], [['Yes', 'No'], 'ask']);

    enroll(store, jobId, 'APPLY');
    const q = (await needs(store)).questions.find(x => x.label === 'Have you worked at a startup?')!;
    assert.deepEqual([q.jobs.length, q.jobs[0].fieldId], [1, row('Have you worked at a startup?').id], 'Needs you has it before any Fill');

    // Answered for this job; then Fill on the Ashby page (which reads the page itself) gets it back by the field's id.
    saveAnswers(store, jobId, [{id: q.jobs[0].fieldId!, label: q.label, value: 'Yes'}]);
    const fields = [{id: q.jobs[0].fieldId, label: 'Have you worked at a startup?', type: 'select', required: true, options: ['Yes', 'No']}];
    const r = await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()}, payload: {jobId, fields}});
    assert.deepEqual((({status, value, source}) => ({status, value, source}))(r.json().fields[0]), {status: 'fill', value: 'Yes', source: 'answer'});
  } finally { await app.close(); db.close(); }
});
