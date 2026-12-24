// SEC Form D (docs/STARTUPS.md phase 7): off until you give a contact address, which is the User-Agent sent to
// SEC; a day's index gives the Form D filings (amendments skipped); a young US technology company's raise of $500k or
// more becomes a startup lead with its executive officers named; funds, older companies, other industries and other
// countries are left out; an existing lead gains "raised"; a day is read once; a refusal pauses it for a day.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {formdRows, formdSetting, importFormd, indexUrl, readFormd, saveFormd} from '../../apps/server/src/formd.ts';
import {startups} from '../../apps/server/src/startups.ts';

const doc = (o: {name: string; state?: string; industry?: string; year?: number; within?: boolean; sold?: number; offered?: number; amend?: boolean; officers?: [string, string][]}) => `<?xml version="1.0"?>
<edgarSubmission><submissionType>D</submissionType><primaryIssuer><cik>0001</cik><entityName>${o.name}</entityName>
<issuerAddress><street1>1 Main St</street1><city>Austin</city><stateOrCountry>${o.state ?? 'TX'}</stateOrCountry></issuerAddress>
<entityType>Corporation</entityType><yearOfInc>${o.within ?? true ? '<withinFiveYears>true</withinFiveYears>' : '<overFiveYears>true</overFiveYears>'}<value>${o.year ?? 2024}</value></yearOfInc></primaryIssuer>
<relatedPersonsList>${(o.officers ?? [['Jane', 'Roe']]).map(([f, l]) => `<relatedPersonInfo><relatedPersonName><firstName>${f}</firstName><lastName>${l}</lastName></relatedPersonName><relatedPersonRelationshipList><relationship>Executive Officer</relationship><relationship>Director</relationship></relatedPersonRelationshipList></relatedPersonInfo>`).join('')}
<relatedPersonInfo><relatedPersonName><firstName>Vic</firstName><lastName>Investor</lastName></relatedPersonName><relatedPersonRelationshipList><relationship>Director</relationship></relatedPersonRelationshipList></relatedPersonInfo></relatedPersonsList>
<offeringData><industryGroup><industryGroupType>${o.industry ?? 'Other Technology'}</industryGroupType></industryGroup>
<typeOfFiling><newOrAmendment><isAmendment>${o.amend ? 'true' : 'false'}</isAmendment></newOrAmendment><dateOfFirstSale><value>2026-12-01</value></dateOfFirstSale></typeOfFiling>
<offeringSalesAmounts><totalOfferingAmount>${o.offered ?? o.sold ?? 4000000}</totalOfferingAmount><totalAmountSold>${o.sold ?? 4000000}</totalAmountSold></offeringSalesAmounts></offeringData></edgarSubmission>`;

const row = (form: string, name: string, cik: string, acc: string) => `${form.padEnd(17)}${name.padEnd(62)}${cik.padEnd(12)}20261208    edgar/data/${cik}/${acc}.txt`;
const INDEX = ['Description:           Daily Index of EDGAR Dissemination Feed by Form Type', '', 'Form Type   Company Name   CIK   Date Filed  File Name', '-'.repeat(120),
  row('10-K', 'Bigco Inc', '1000', '0001000-26-000001'), row('D', 'Acme Robotics, Inc.', '2001', '0002001-26-000001'), row('D/A', 'Acme Robotics, Inc.', '2001', '0002001-26-000002'),
  row('D', 'Growth Fund I LP', '2002', '0002002-26-000001'), row('D', 'Oldco LLC', '2003', '0002003-26-000001'), row('D', 'Maple AI Ltd', '2004', '0002004-26-000001'),
  row('D', 'Tiny Inc', '2005', '0002005-26-000001'), row('D', 'Pond AI, Inc.', '2006', '0002006-26-000001')].join('\n');

test('SEC Form D: young US tech raises become startup leads', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    assert.equal(indexUrl('20261208'), 'https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261208.idx');
    const rows = formdRows(INDEX);
    assert.deepEqual(rows.map(r => r.company), ['Acme Robotics, Inc.', 'Growth Fund I LP', 'Oldco LLC', 'Maple AI Ltd', 'Tiny Inc', 'Pond AI, Inc.'], 'Form D only: not 10-K, not D/A');
    assert.equal(rows[0].xml, 'https://www.sec.gov/Archives/edgar/data/2001/000200126000001/primary_doc.xml');
    const now = new Date(2026, 11, 9, 21).getTime();
    assert.deepEqual(readFormd(doc({name: 'X', amend: true}), now), {skip: 'an amendment'});
    assert.deepEqual(readFormd(doc({name: 'X', industry: 'Pooled Investment Fund'}), now), {skip: 'industry: Pooled Investment Fund'});

    const docs: Record<string, string> = {
      '2001': doc({name: 'Acme Robotics, Inc.', offered: 8000000, officers: [['Jane', 'Roe'], ['Raj', 'Patel']]}), '2002': doc({name: 'Growth Fund I LP', industry: 'Pooled Investment Fund'}),
      '2003': doc({name: 'Oldco LLC', within: false, year: 2001}), '2004': doc({name: 'Maple AI Ltd', state: 'A6'}), '2005': doc({name: 'Tiny Inc', sold: 100000}), '2006': doc({name: 'Pond AI, Inc.', sold: 2500000})};
    const asked: {url: string; ua: string}[] = [];
    const get = async (url: string, h: Record<string, string>) => { asked.push({url, ua: h['User-Agent']});
      // SEC's listing of the quarter: are there; a holiday (here) and weekends are not.
      if (url.endsWith('/QTR4/index.json')) return {body: JSON.stringify({directory: {item: ['form.20261208.idx', 'form.20261210.idx', 'form.20261211.idx', 'index.json'].map(name => ({name}))}})};
      if (url.endsWith('form.20261208.idx')) return {body: INDEX};
      if (url.endsWith('.idx')) throw new Error('Source returned HTTP 404.');
      const cik = /data\/(\d+)\//.exec(url)![1]; return {body: docs[cik]}; };

    assert.deepEqual(await importFormd(store, {get, now, gapMs: 0}), {off: true}, 'off without a contact address');
    assert.equal(asked.length, 0, 'nothing asked of SEC');
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at) VALUES ('pond','Pond AI','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=1','Pond AI | SF',5)`).run();
    saveFormd(store, {email: 'me@example.com'});
    const r = await importFormd(store, {get, now, gapMs: 0, days: 2});
    assert.deepEqual([r.filings, r.leads, r.added], [6, 2, 1], 'Acme and Pond; the fund, Oldco, Maple (abroad) and Tiny (under $500k) left out');
    assert.ok(asked.every(a => a.ua === 'JobSearchStudio personal job search me@example.com'), 'your contact address, to SEC only');
    const acme = db.prepare("SELECT * FROM targets WHERE company_key=?").get('acme robotics') as any ?? db.prepare("SELECT * FROM targets WHERE company LIKE 'Acme%'").get() as any;
    assert.equal(acme.company, 'Acme Robotics');
    const funding = JSON.parse(acme.details_json).raised;
    assert.deepEqual([funding.amount, funding.sold, funding.offered], [4000000, 4000000, 8000000]);
    assert.match(acme.signal_text, /^Acme Robotics reported amount sold: \$4,000,000 · amount offered: \$8,000,000 \(SEC Form D, filed 2026-12-08\)\. Other Technology\. Austin, TX\. Incorporated 2024\. Executive officers: Jane Roe, Raj Patel\.$/);
    assert.equal(acme.signal_url, 'https://www.sec.gov/Archives/edgar/data/2001/000200126000001/0002001-26-000001-index.htm');
    const pond = db.prepare("SELECT * FROM targets WHERE company_key='pond'").get() as any;
    assert.equal(pond.signal_url, 'https://news.ycombinator.com/item?id=1', 'an existing lead keeps its signal');
    assert.equal(JSON.parse(pond.details_json).raised.amount, 2500000);

    // In the Startups ranking: evidence, and +10 for a raise in the last 90 days.
    const s = (k: string) => startups(store, now).find(x => x.key === k)!;
    assert.equal(s(acme.company_key).reasons[0], 'startup: SEC Form D filing');
    assert.ok(s('pond').reasons.includes('raised $2.5M in the last 90 days'));

    asked.length = 0;
    await importFormd(store, {get, now: new Date(2026, 11, 14, 21).getTime(), gapMs: 0, days: 3});
    assert.deepEqual(asked.map(a => a.url).filter(u => u.endsWith('.idx')), [indexUrl('20261211')], 'weekend indexes are never requested');
    // A weekday with no index (a holiday): never requested (SEC answers 403 AccessDenied), and dropped once it's old.
    asked.length = 0;
    const holiday = await importFormd(store, {get, now: new Date(2026, 11, 13, 21).getTime(), gapMs: 0, days: 5});
    assert.ok(!asked.some(a => a.url.endsWith('form.20261209.idx')) && !holiday.error, 'the holiday is skipped, not a refusal');
    assert.ok(formdSetting(store).read!.includes('20261209'), 'and not looked for again');
    // One slow filing doesn't lose the day; the rest are read.
    const slow = async (url: string, h: Record<string, string>) => url.includes('/data/2001/') ? Promise.reject(new Error('The operation was aborted due to timeout')) : get(url, h);
    saveFormd(store, {email: 'me@example.com'});
    const r2 = await importFormd(store, {get: slow, now, gapMs: 0, days: 2});
    assert.equal(r2.error, undefined); assert.equal(formdSetting(store).last!.missed, 1); assert.equal(r2.filings, 6);

    // A day is read once; a refusal stops the run and pauses it for a day.
    asked.length = 0; await importFormd(store, {get, now: now + 3600000, gapMs: 0, days: 2});
    assert.ok(!asked.some(a => a.url.endsWith('form.20261208.idx')), 'Dec 8 is not read again');
    const refusing = async () => { throw new Error('Source returned HTTP 403.'); };
    const later = now + 2 * 86_400_000, refused = await importFormd(store, {get: refusing, now: later, gapMs: 0, days: 1});
    assert.match(refused.error!, /403/); assert.ok(formdSetting(store).pausedUntil! > later);
    assert.deepEqual(await importFormd(store, {get, now: later + 3600000, gapMs: 0}), {paused: true});
  } finally { db.close(); }
});

// a slow filing or a dropped index no longer loses the day. Filings read are remembered, a run that stops
// partway continues there, filings passed over are tried again, and a day counts as read once at most 1 in 20 is missed.
test('SEC Form D: a run that stops partway continues next time', async () => {
  const db = database(':memory:'), store = new Store(db), now = new Date(2026, 11, 9, 21).getTime();
  try {
    saveFormd(store, {email: 'me@example.com'});
    const rows = Array.from({length: 4}, (_, i) => row('D', `Co${i} Inc`, `30${i}`, `00030${i}-26-000001`)), index = ['Form Type', '-'.repeat(80), ...rows].join('\n');
    const asked: string[] = []; let slow = new Set(['300', '301']), indexDown = false;
    const get = async (url: string) => { asked.push(url);
      if (url.endsWith('/QTR4/index.json')) return {body: JSON.stringify({directory: {item: [{name: 'form.20261208.idx'}]}})};
      if (url.endsWith('form.20261208.idx')) { if (indexDown) throw new Error('The operation was aborted due to timeout'); return {body: index}; }
      const cik = /data\/(\d+)\//.exec(url)![1]; if (slow.has(cik)) throw new Error('The operation was aborted due to timeout');
      return {body: doc({name: `Co${cik} Inc`})}; };
    const first = await importFormd(store, {get, now, gapMs: 0, days: 2});
    assert.equal(first.error, undefined, 'slow filings are passed over, not an error');
    assert.ok(!formdSetting(store).read?.includes('20261208'), '2 of 4 missed: the day is not read yet');
    assert.deepEqual(formdSetting(store).progress!['20261208'].length, 2, 'the 2 read are remembered');
    // Next run: only the 2 missed filings are asked for; they answer now, and the day is read.
    asked.length = 0; slow = new Set();
    await importFormd(store, {get, now: now + 3600000, gapMs: 0, days: 2});
    assert.equal(asked.filter(u => u.endsWith('primary_doc.xml')).length, 2, 'only the missed ones');
    assert.ok(formdSetting(store).read!.includes('20261208')); assert.equal(formdSetting(store).progress!['20261208'], undefined);
    // A dropped connection on the index: kept as "continues next run", not a pause.
    saveFormd(store, {...formdSetting(store), read: []}); indexDown = true;
    const down = await importFormd(store, {get, now: now + 7200000, gapMs: 0, days: 2});
    assert.match(down.error!, /continues next run/); assert.equal(formdSetting(store).pausedUntil, undefined);
  } finally { db.close(); }
});
