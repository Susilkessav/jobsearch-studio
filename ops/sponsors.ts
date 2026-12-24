// Load the Labor Department's LCA disclosure file into Studio's sponsorship history (sponsors.ts).
// Download it yourself from https://www.dol.gov/agencies/eta/foreign-labor/performance (LCA Programs, the latest
// fiscal year's Q4 file; dol.gov refuses scripted downloads) into data/lca/, then:
//   npm run sponsors                       the newest .xlsx in data/lca/
//   npm run sponsors -- path/to/file.xlsx
import {readdirSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {importLca} from '../apps/server/src/sponsors.ts';

const arg = process.argv[2], dir = resolve('data/lca');
const newest = () => { try { return readdirSync(dir).filter(f => f.endsWith('.xlsx')).map(f => join(dir, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]; } catch { return undefined; } };
const file = arg ? resolve(arg) : newest();
if (!file) {
  console.log('No LCA file. Download the latest fiscal year Q4 file from https://www.dol.gov/agencies/eta/foreign-labor/performance (LCA Programs) into data/lca/, then run this again.');
  process.exit(1);
}
const db = database(resolve(process.env.DISCOVERY_DB || 'data/discovery.sqlite')), t = Date.now();
console.log(`Reading ${file}… (a full year takes a few minutes)`);
const r = await importLca(new Store(db), file);
console.log(`${r.rows.toLocaleString()} filings from ${r.employers.toLocaleString()} employer-years (${Object.entries(r.years).map(([y, n]) => `FY${y}: ${n}`).join(', ')}) in ${Math.round((Date.now() - t) / 1000)} s.`);
db.close();
