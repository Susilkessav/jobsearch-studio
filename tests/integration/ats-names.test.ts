// An Ashby org name with a space ("Bioscope AI", linked as Bioscope%20AI): the link is still an Ashby job, so its form
// is read ahead and its written questions are drafted, and the board can be followed. Its API URLs encode it again.
import test from 'node:test';
import assert from 'node:assert/strict';
import {atsIdentity} from '../../apps/server/src/fetch.ts';
import {boardOf} from '../../apps/server/src/boards.ts';

test('Ashby and Lever org names with spaces are recognised, decoded and lower-cased', () => {
  const url = 'https://jobs.ashbyhq.com/Bioscope%20AI/1fa362a0-209d-4770-bdb6-35721c75f513/application?utm_source=linkedin';
  assert.deepEqual(atsIdentity(url), {board: 'bioscope ai', id: '1fa362a0-209d-4770-bdb6-35721c75f513', ats: 'ashby'});
  assert.deepEqual(boardOf(url), {ats: 'ashby', board: 'bioscope ai'});
  assert.deepEqual(atsIdentity('https://jobs.lever.co/hive/048a7a1a-b9c2-4d81-8b09-bb3a799588a6/apply'), {board: 'hive', id: '048a7a1a-b9c2-4d81-8b09-bb3a799588a6', ats: 'lever'});
  assert.equal(atsIdentity('https://jobs.ashbyhq.com/a%2Fb/1fa362a0-209d-4770-bdb6-35721c75f513'), null, 'a slash inside a name is not a name');
  assert.equal(boardOf('https://job-boards.greenhouse.io/two%20words'), null, 'Greenhouse tokens never have spaces');
});
