// Sponsorship history per employer from the Labor Department's LCA disclosure .xlsx: read by streaming the zip (shared
// strings and inline strings), counted per employer and fiscal year, names starting with the company grouped, titles
// like the job's counted with their median yearly wage, and shown for a job.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {addPoints, fiscal, importLca, sponsorFor, sponsorPoints, yearly} from '../../apps/server/src/sponsors.ts';

const HEAD = ['CASE_STATUS', 'DECISION_DATE', 'VISA_CLASS', 'JOB_TITLE', 'EMPLOYER_NAME', 'WORKSITE_STATE', 'WAGE_RATE_OF_PAY_FROM', 'WAGE_UNIT_OF_PAY', 'EXTRA_COLUMN'];
// The real file stores dates as Excel day numbers: 46204 is 2026-07-01 (FY2026), 45962 is 2025-11-01.
const ROWS = [
  ['Certified', '46204', 'H-1B', 'Data Engineer', 'ZOOX INC.', 'CA', '150000', 'Year', 'x'],
  ['Certified', '2026-02-10', 'H-1B', 'Senior Data Engineer', 'Zoox, Inc', 'CA', '75.00', 'Hour', 'x'],
  ['Denied', '2026-03-01', 'H-1B', 'Software Engineer', 'ZOOX INC.', 'WA', '140000', 'Year', 'x'],
  ['Certified', '2025-05-01', 'H-1B', 'Data Engineer', 'ZOOX INC.', 'CA', '130000', 'Year', 'x'], // FY2025
  ['Certified - Withdrawn', '2026-04-01', 'H-1B', 'Data Engineer', 'Zooxtra LLC', 'TX', '90000', 'Year', 'x'], // a different company
];

function xlsx(dir: string, rows = ROWS, name = 'lca.xlsx') {
  const strings: string[] = [], idx = (s: string) => { let i = strings.indexOf(s); if (i < 0) { strings.push(s); i = strings.length - 1; } return i; };
  const col = (i: number) => String.fromCharCode(65 + i);
  // Shared strings for most cells; the employer of row 3 as an inline string (both occur in real files).
  const row = (cells: string[], r: number) => `<row r="${r}">${cells.map((v, i) => r === 4 && i === 4 ? `<c r="${col(i)}${r}" t="inlineStr"><is><t>${v}</t></is></c>` : `<c r="${col(i)}${r}" t="s"><v>${idx(v)}</v></c>`).join('')}</row>`;
  const sheet = `<?xml version="1.0"?><worksheet><sheetData>${[HEAD, ...rows].map((c, i) => row(c, i + 1)).join('')}</sheetData></worksheet>`;
  const x = join(dir, name + '.d');
  mkdirSync(join(x, 'xl', 'worksheets'), {recursive: true});
  writeFileSync(join(x, 'xl', 'worksheets', 'sheet1.xml'), sheet);
  writeFileSync(join(x, 'xl', 'sharedStrings.xml'), `<?xml version="1.0"?><sst>${strings.map(s => `<si><t>${s.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`);
  execFileSync('zip', ['-qr', join(dir, name), 'xl'], {cwd: x});
  return join(dir, name);
}

test('LCA file: filings per employer and year, similar titles with wages, shown on the job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lca-')), db = database(':memory:'), store = new Store(db);
  try {
    assert.equal(yearly('75.00', 'Hour'), 156000); assert.equal(yearly('$5,000', 'Month'), 60000); assert.equal(yearly('', 'Year'), null);
    const r = await importLca(store, xlsx(dir));
    assert.deepEqual([r.rows, r.years], [5, {2026: 4, 2025: 1}]);
    const z = sponsorFor(store, 'Zoox', 'Data Engineer')!;
    assert.ok(z.found);
    assert.deepEqual([z.fiscalYear, z.filings, z.certified], [2026, 3, 2], 'denied counts as filed, not certified; Zooxtra is another company');
    assert.equal(z.similar!.filings, 2, 'Data Engineer and Senior Data Engineer, not Software Engineer');
    assert.deepEqual(z.similar!.titles.map(t => [t.title, t.medianWage]), [['Data Engineer', 150000], ['Senior Data Engineer', 156000]]);
    assert.deepEqual(z.earlier, {2025: 1});
    assert.equal(sponsorFor(store, 'Acme Robotics', 'Data Engineer')!.found, false);
    assert.equal(fiscal('46204'), 2026); assert.equal(fiscal('45962'), 2026, 'November starts the next fiscal year'); assert.equal(fiscal('garbage'), null);

    // Another quarter's file adds to the year; loading the same file again replaces its rows instead of doubling them.
    const q3 = xlsx(dir, [['Certified', '46150', 'H-1B', 'Data Engineer', 'ZOOX INC.', 'CA', '160000', 'Year', 'x']], 'q3.xlsx');
    await importLca(store, q3); await importLca(store, q3);
    const z2 = sponsorFor(store, 'Zoox', 'Data Engineer')!;
    assert.ok(z2.found); assert.equal(z2.filings, 4, 'three from the first file, one from the other quarter');
    assert.equal(z2.similar!.titles.find(t => t.title === 'Data Engineer')!.filings, 2);
    assert.deepEqual(z2.names, ['ZOOX INC.'], 'one name per company, not one per quarter (Zoox, Inc is the same company)');

    store.enqueue('import', 'manual', 'z', {url: 'https://zoox.example/jobs/1', title: 'Data Engineer', company: 'Zoox', location: 'Foster City, CA', text: 'Python and SQL. '.repeat(20)});
    await new Worker(store).run(store.claim('t')!);
    const app = await createApp(store);
    try {
      const d = (await app.inject({url: `/api/v1/jobs/${store.jobs()[0].id}/sponsorship`, headers: {host: '127.0.0.1:4328'}})).json();
      assert.deepEqual([d.loaded.fiscalYear, d.loaded.quarters, d.sponsor.filings], [2026, ['lca.xlsx', 'q3.xlsx'], 4]);
      // Triage's priority (your profile says you'll need sponsorship): +10 for filings for titles like this one, +5 for
      // filings for other titles, nothing taken away for none; jd_fit's bands kept, a blocked job (0) stays 0.
      assert.equal(d.points, 10);
      assert.equal(sponsorPoints(store, 'Zoox', 'Product Manager')!.points, 5);
      assert.equal(sponsorPoints(store, 'Acme Robotics', 'Data Engineer'), null);
      await importLca(store, xlsx(dir, [['Certified', '46150', 'H-1B', 'Data Engineer', 'Engine Room Consulting Services, Inc.', 'NY', '120000', 'Year', 'x']], 'q4.xlsx'));
      assert.equal(sponsorFor(store, 'Engine', 'Data Engineer')!.found, true, 'the Fit step shows names that start with it');
      assert.equal(sponsorPoints(store, 'Engine', 'Data Engineer'), null, 'but only the employer\'s own name counts toward priority');
      assert.deepEqual([addPoints('MEDIUM (62/100)', 10), addPoints('LOW (40/100)', 5), addPoints('HIGH (95/100)', 10), addPoints('LOW (0/100)', 10)],
        ['HIGH (72/100)', 'MEDIUM (45/100)', 'HIGH (100/100)', 'LOW (0/100)']);
    } finally { await app.close(); }
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});
