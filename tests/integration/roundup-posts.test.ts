// Roundup posts (the owner's example): "here are the hottest startups hiring this week" lists many companies,
// each "Company (YC S26) (Led by …) - Hiring for Engineering, Growth". The model read such a post as one company, so all
// were lost. Now: split by rule; companies hiring for your kind of team are looked up (website, then the board its own
// site uses), followed (only fitting roles kept) and kept as startup leads; Growth or GTM alone isn't looked up.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {followRoundups, roundupOf, sortPosts} from '../../apps/server/src/posts.ts';
import {refreshYc, resetYc} from '../../apps/server/src/careers.ts';

const PASTED = `Happy Wednesday, here are the hottest startups hiring this week:

🌱 Pre-seed / Seed
[Cova (YC S26)](https://www.linkedin.com/company/cova-home-care/) (Led by [Jordan Ibe](https://www.linkedin.com/in/c-jordan-ibe/), [Ansh Tandon](https://www.linkedin.com/in/anshtandon/)) - Hiring for Engineering, Growth
[Nessie Labs](https://www.linkedin.com/company/nessie-labs/) (YC F25) (Led by [Tiger Wang](https://www.linkedin.com/in/tigerjwang/)) - Hiring for Engineering, GTM
[Petual](https://www.linkedin.com/company/petual/) (Led by [Snir Kodesh](https://www.linkedin.com/in/snirkodesh/)) - Hiring for Security, Community, Talent, Marketing, GTM
[Bedrock Energy](https://www.linkedin.com/company/bedrockenergy/) (Led by [Joselyn Lai](https://www.linkedin.com/in/joselynlai/)) - Hiring for Operations, GTM
[Knit Health](https://www.linkedin.com/company/knit-health-technologies/) (Led by [Jonathan Kolstad](https://www.linkedin.com/in/jonathan-kolstad-229124/)) - Hiring for Data, Marketing, Operations

Follow me for more startup job opportunities updated weekly!`;
// As LinkedIn's text gives it: names, no links.
const PLAIN = PASTED.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

test('a roundup post is split into its companies, and their boards followed', async () => {
  for (const text of [PASTED, PLAIN]) {
    const r = roundupOf(text);
    assert.deepEqual(r.map(x => x.company), ['Cova', 'Nessie Labs', 'Petual', 'Bedrock Energy', 'Knit Health']);
    assert.deepEqual(r[0], {company: 'Cova', teams: ['Engineering', 'Growth'], yc: 'S26'});
    assert.deepEqual(r[4].teams, ['Data', 'Marketing', 'Operations']);
  }
  assert.deepEqual(roundupOf('We are hiring a data engineer - hiring for our platform team'), [], 'one line is not a roundup');

  const dir = mkdtempSync(join(tmpdir(), 'roundup-')), db = database(':memory:'), store = new Store(db), now = Date.now();
  const pages: Record<string, unknown> = {
    'https://yc-oss.github.io/api/companies/all.json': [{name: 'Cova', website: 'https://cova.example'}, {name: 'Nessie', website: 'https://nessie.example'}],
    'https://cova.example/careers': '<a href="https://jobs.ashbyhq.com/cova">Open roles</a>',
  };
  const get = async (url: string) => { const v = pages[url.replace(/\/$/, '')]; if (v === undefined) throw new Error('404'); return {body: typeof v === 'string' ? v : JSON.stringify(v), url}; };
  try {
    resetYc(); await refreshYc(get, now, dir);
    db.prepare("INSERT INTO hiring_posts (id,site,post_id,url,author,text,links_json,captured_at,seen_at,status,details_json) VALUES ('p1','linkedin','u1','https://www.linkedin.com/feed/update/u1','Someone',?,'[]',?,?,'new','{}')").run(PLAIN, now, now);
    // Sorting needs no model for a roundup.
    await sortPosts(store, async () => { throw new Error('no model for a roundup'); }, now, get);
    const d = JSON.parse((db.prepare("SELECT status, details_json d FROM hiring_posts WHERE id='p1'").get() as any).d);
    assert.equal(d.roundup.length, 5);
    await followRoundups(store, get, now);
    const after = JSON.parse((db.prepare("SELECT details_json d FROM hiring_posts WHERE id='p1'").get() as any).d).roundup;
    const result = Object.fromEntries(after.map((e: any) => [e.company, e.result || null]));
    assert.deepEqual(result, {Cova: 'followed: ashby board cova', 'Nessie Labs': 'no job board found on nessie.example', Petual: null, 'Bedrock Energy': null, 'Knit Health': 'no website found'},
      'Petual (Security, GTM…) and Bedrock (Operations, GTM) are not your kind of team');
    assert.ok(db.prepare("SELECT 1 FROM sources WHERE source_key='ashby:cova'").get(), 'Cova\'s board is followed');
    assert.deepEqual((db.prepare('SELECT company FROM targets ORDER BY company').all() as any[]).map(r => r.company), ['Cova', 'Knit Health', 'Nessie Labs'], 'startup leads');
  } finally { resetYc(); db.close(); }
});
