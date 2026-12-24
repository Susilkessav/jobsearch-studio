// YC's hiring startups (docs/STARTUPS.md phase 6): from yc-oss's hiring list, only active, hiring companies in
// the US or India with 500 people or fewer become leads; a lead that exists keeps its signal and gains YC's details; a
// company's site is looked at once for its job board, which is followed; the Startups ranking uses YC's team size and
// batch, and counts your skips of YC leads per industry.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {YC_HIRING, batchAt, importYc} from '../../apps/server/src/yc.ts';
import {startups} from '../../apps/server/src/startups.ts';

const co = (name: string, x: object = {}) => ({name, slug: name.toLowerCase(), website: `https://${name.toLowerCase()}.example`, all_locations: 'San Francisco, CA, USA',
  regions: ['United States of America', 'America / Canada'], one_liner: `${name} builds data tools`, long_description: 'We help teams ship.', team_size: 12, industry: 'B2B',
  batch: 'Fall 2026', status: 'Active', isHiring: true, nonprofit: false, url: `https://www.ycombinator.com/companies/${name.toLowerCase()}`, ...x});

test("YC's hiring list becomes startup leads; boards are found from their sites", async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    assert.equal(batchAt('Winter 2026'), new Date(2026, 0, 1).getTime()); assert.equal(batchAt('Fall 2025'), new Date(2025, 8, 1).getTime()); assert.equal(batchAt('X25'), null);
    const list = [co('Acme'), co('Bharat', {all_locations: 'Bengaluru, KA, India', regions: ['India'], industry: 'Fintech'}), co('Olde', {batch: 'Winter 2015'}),
      co('Londoner', {all_locations: 'London, England, United Kingdom', regions: ['United Kingdom', 'Europe', 'Remote']}),
      co('Charity', {nonprofit: true}), co('Huge', {team_size: 800}), co('Quiet', {isHiring: false}), co('Gone', {status: 'Inactive'}), co('Pond', {industry: 'Healthcare'}), co('Futura', {batch: 'Winter 2027', website: ''})];
    const now = new Date(2026, 11, 9, 9).getTime();
    // Pond is already a lead from HN: its signal stays.
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at) VALUES ('pond','Pond','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=1','Pond | SF | Onsite',5)`).run();
    const asked: string[] = [];
    const fetcher = async (url: string) => { asked.push(url);
      if (url === YC_HIRING) return {body: JSON.stringify(list), url};
      // Acme's site links to its Ashby board; the others have none.
      if (url === 'https://acme.example/') return {body: '<a href="https://jobs.ashbyhq.com/acme">Careers</a>', url};
      return {body: '<p>Hello</p>', url}; };
    const r = await importYc(store, fetcher, 30, now);
    assert.deepEqual([r.leads, r.added, r.followed], [5, 4, 1], 'Acme, Bharat, Olde, Pond and Futura; Pond already a lead; Acme\'s board followed');
    assert.equal((db.prepare("SELECT signal_at FROM targets WHERE company_key='futura'").get() as any).signal_at, now, 'a batch not started yet counts from today');
    const t = (k: string) => db.prepare('SELECT * FROM targets WHERE company_key=?').get(k) as any;
    assert.equal(t('acme').signal_url, 'https://www.ycombinator.com/companies/acme'); assert.match(t('acme').signal_text, /^Acme builds data tools\. We help teams ship\./);
    assert.equal(t('acme').signal_at, new Date(2026, 8, 1).getTime(), "the batch's date, so a new YC lead isn't counted as fresh news");
    assert.equal(t('pond').signal_url, 'https://news.ycombinator.com/item?id=1', 'an existing lead keeps its signal');
    assert.equal(JSON.parse(t('pond').details_json).industry, 'Healthcare', 'and gains YC\'s details');
    for (const k of ['londoner', 'charity', 'huge', 'quiet', 'gone']) assert.equal(t(k), undefined, `${k} is left out`);
    assert.ok(db.prepare("SELECT 1 FROM sources WHERE source_key='ashby:acme'").get(), "Acme's Ashby board is followed");
    assert.ok(asked.indexOf('https://acme.example/') < asked.indexOf('https://olde.example/'), 'newest batches looked at first');
    // The next day: no site is opened again.
    asked.length = 0; const again = await importYc(store, fetcher, 30, now + 86_400_000);
    assert.deepEqual([again.added, again.checked, asked], [0, 0, [YC_HIRING]]);
    assert.ok(JSON.parse(t('acme').details_json).boardCheckedAt, 'the details keep when the board was looked for');

    // The Startups ranking: YC's batch as evidence, its team size, and skips counted per YC industry.
    const s = (k: string) => startups(store, now + 86_400_000).find(x => x.key === k)!;
    assert.equal(s('acme').reasons[0], 'startup: YC Fall 2026'); assert.equal(s('acme').size, 12); assert.ok(s('acme').reasons.includes('about 12 people'));
    for (const n of [1, 2, 3]) db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json,skip_reason)
      VALUES (?,?,'skip','',1,1,'hiring',?,'x',1,?,'not_fit')`).run(`h${n}`, `H${n}`, `https://www.ycombinator.com/companies/h${n}`, JSON.stringify({source: 'yc', industry: 'Healthcare'}));
    assert.ok(!s('pond').reasons.some(x => /^you skipped/.test(x)), 'Pond is an HN lead: its skips count against HN');
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES ('medco','Medco','researching','',1,1,'hiring','https://www.ycombinator.com/companies/medco','x',1,?)`).run(JSON.stringify({source: 'yc', industry: 'Healthcare'}));
    assert.ok(s('medco').reasons.some(x => /^you skipped 3 from ycombinator\.com \(Healthcare\)/.test(x)), 'three healthcare skips lower another healthcare YC lead');
    assert.ok(!s('acme').reasons.some(x => /^you skipped/.test(x)), 'but not a B2B one');
  } finally { db.close(); }
});
