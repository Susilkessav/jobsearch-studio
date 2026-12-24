// A job board is its own domain. "talent.", "dice." or "monster." in front of an employer's domain is that employer's
// careers site: Lowe's real posting (talent.lowes.com) was treated as a job board's ad, so it could never be applied to.
import test from 'node:test';
import assert from 'node:assert/strict';
import {AGGREGATOR} from '../../apps/server/src/apify.ts';

test('job boards are matched by their own domain, never by a word in an employer\'s', () => {
  for (const h of ['talent.com', 'www.talent.com', 'us.talent.com', 'www.linkedin.com', 'uk.indeed.com', 'indeed.co.uk', 'www.indeed.com.mx',
    'jobfound.org', 'jobspresso.co', 'jobs.digitalhire.com', 'hiringcafe.com', 'bebee.com', 'www.monster.com', 'www.adzuna.com.au'])
    assert.ok(AGGREGATOR.test(h), `${h} is a job board`);
  // Boards from Studio's own records, by whole address: a name they share with an employer stays the employer's.
  for (const h of ['o11y.jobs', 'talents.vaia.com', 'www.theladders.com', 'us.trabajo.org', 'simplify.jobs', 'foxrole.skyn8t.com']) assert.ok(AGGREGATOR.test(h), `${h} is a job board`);
  for (const h of ['vaia.com', 'simplify.com', 'skyn8t.com', 'nottheladders.com', 'app.joinhandshake.com', 'workatastartup.com']) assert.ok(!AGGREGATOR.test(h), `${h} is not`);
  for (const h of ['talent.lowes.com', 'talent.example.co.uk', 'dice.example.com', 'careers.monster.example.com', 'salary.example.org',
    'careers.lowes.com', 'mytalent.com', 'job-boards.greenhouse.io'])
    assert.ok(!AGGREGATOR.test(h), `${h} is an employer's own site`);
});
