// One SmartRecruiters posting is one job: a followed board's copy and the same link imported (from a list or a
// hiring post) were two jobs, since the link had no posting id (SBT Global, NielsenIQ, one employer: 7 pairs). Now the
// link is keyed like the board's postings (smartrecruiters:<board>:posting), so it lands on the same job. The 7 pairs
// already apart were merged by the startup pass (tried on a copy of the data).
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {atsIdentity} from '../../apps/server/src/fetch.ts';

test('a SmartRecruiters posting imported twice is one job', async () => {
  assert.deepEqual(atsIdentity('https://jobs.smartrecruiters.com/SBTGlobalInc/3743990016892096-junior-full-stack-developer'),
    {board: 'sbtglobalinc', id: '3743990016892096', ats: 'smartrecruiters'});
  assert.equal(atsIdentity('https://jobs.smartrecruiters.com/SBTGlobalInc'), null, 'the board page is not a posting');
  const db = database(':memory:'), store = new Store(db);
  const url = 'https://jobs.smartrecruiters.com/SBTGlobalInc/3743990016892096-junior-full-stack-developer';
  try {
    for (const from of ['a list', 'a hiring post']) {
      store.enqueue('import', 'manual', from, {title: 'Junior Full Stack Developer', company: 'SBT Global, Inc.', location: 'Plano, TX, US', text: `React and Python. (${from})`, url});
      await new Worker(store).run(store.claim('t')!);
    }
    assert.equal(store.jobs().length, 1, 'one job');
    assert.ok(db.prepare("SELECT 1 FROM job_identifiers WHERE namespace='smartrecruiters:sbtglobalinc:posting' AND value='3743990016892096'").get(), 'keyed as the board keys it');
  } finally { db.close(); }
});
