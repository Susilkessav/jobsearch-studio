// LinkedIn details Studio writes or keeps: people searches use the filter names LinkedIn's own form writes
// (titleFreeText, schoolFreetext); a greeting uses a clean first name; a follower count is not kept as a headline.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {outreach, firstName, realHeadline} from '../../apps/server/src/outreach.ts';

test('firstName: titles, credentials, brackets and all-capital names', () => {
  assert.deepEqual(['Dr. Masumi Bhatt,PharmD,MSHI', 'Yancy Adham, MBA', 'NIKHILESH NARKHEDE', 'rakesh molakala', 'Amy Martinez (She/Her)', 'Bat-Erdene Jugder, MD., PhD', "D'Angelo Smith", 'McKenzie Lee', ''].map(firstName),
    ['Masumi', 'Yancy', 'Nikhilesh', 'Rakesh', 'Amy', 'Bat-Erdene', "D'Angelo", 'McKenzie', '']);
});

test('realHeadline: a follower or connection count is not a headline', () => {
  assert.deepEqual(['· 2,790 followers', '500+ connections', '• 3rd', 'Data Scientist at AbbVie', ''].map(realHeadline), ['', '', '', 'Data Scientist at AbbVie', '']);
});

test('people search links filter by title and school the way LinkedIn reads them', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); outreach(app, store, {ask: async () => null});
  try {
    const links = (await app.inject({url: '/api/v1/people/links?company=Autodesk'})).json().links as {group: string; url: string}[];
    const params = (g: RegExp) => links.filter(l => g.test(l.group)).map(l => new URL(l.url).searchParams);
    assert.ok(params(/by title/).every(p => p.get('company') === 'Autodesk' && p.get('titleFreeText') && !p.has('title')));
    assert.ok(params(/your school/).every(p => p.get('schoolFreetext') && !p.has('school')));
  } finally { await app.close(); db.close(); }
});
