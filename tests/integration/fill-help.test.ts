// Phase 27, form help: the last Fill's open fields grouped by what you do about each, from the side panel's own notes
// (these are notes real Fills wrote–16).
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {fillHelp} from '../../apps/server/src/fill-help.ts';

test('Form help: why each field was left open, and what to do', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'f', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python.'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  assert.equal(fillHelp(store, jobId), null, 'no Fill yet');
  store.event(jobId, 'autofill', {url: 'https://acme.wd1.myworkdayjobs.com/x', summary: {requiredOpen: 5}, open: [
    'Country: Answer it under Needs you above.', 'Degree: No answer yet',
    'What are your salary expectations for this role?: Your KB says "90000". OK it under Needs you above, then press Fill these.',
    'Resume: The page has not confirmed the upload: check the resume field, attach by hand if needed',
    'Field of Study: "Data Analytics and Policy" is not in the site\'s list (it offers: Accounting)',
    'I agree to the privacy notice: Checkboxes and radio buttons are left to you',
    'How Did You Hear About Us?: Page now shows "" (expected "LinkedIn")']});
  const g = Object.fromEntries(fillHelp(store, jobId)!.groups.map(x => [x.reason.split(':')[0].split(' (')[0], x.fields]));
  assert.deepEqual(g['Answer it below'], ['Country']);
  // Shown on the job page above its answers: none sends you to Today or Settings to finish this job.
  assert.ok(fillHelp(store, jobId)!.groups.every(x => !/Needs you|Today|Settings/.test(x.reason)));
  assert.deepEqual(g['Yours to OK'], ['What are your salary expectations for this role?']);
  assert.deepEqual(g['Check the upload on the page'], ['Resume'], 'an upload, not a sensitive OK');
  assert.deepEqual(g["The site's list doesn't have your answer"], ['Field of Study']);
  assert.deepEqual(g['A tick only you give, on the page'], ['I agree to the privacy notice']);
  assert.deepEqual(g['The page changed what was typed'], ['How Did You Hear About Us?']);
  assert.deepEqual(g['Studio has no answer'], ['Degree']);
  db.close();
});
