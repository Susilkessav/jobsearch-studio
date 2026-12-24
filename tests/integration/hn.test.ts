// HN "Who is hiring": fitting US comments become startup leads with the comment as the signal, boards linked in the
// comment (or found on the company's site) are followed; senior-only, non-US and no-sponsorship comments are skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {HN_SEARCH, hnItem, importHn} from '../../apps/server/src/hn.ts';

const thread = {id: 1, children: [
  {id: 11, parent_id: 1, created_at_i: 1762000000, text: 'Acme Robotics | Software Engineer | Boston, MA | Onsite<p>Apply: <a href="https:&#x2F;&#x2F;job-boards.greenhouse.io&#x2F;acmerobotics&#x2F;jobs&#x2F;1">link</a>'},
  {id: 12, parent_id: 1, created_at_i: 1762000000, text: 'Beta Data | Data Engineer | REMOTE (US)<p>See <a href="https:&#x2F;&#x2F;beta.example&#x2F;">beta.example</a>'},
  {id: 13, parent_id: 1, created_at_i: 1762000000, text: 'Gamma | Senior Staff Engineer | San Francisco, CA'},
  {id: 14, parent_id: 1, created_at_i: 1762000000, text: 'Delta | Backend Engineer | Berlin, Germany'},
  {id: 15, parent_id: 1, created_at_i: 1762000000, text: 'Epsilon | Software Engineer | New York, NY<p>US citizens only.'},
  {id: 16, parent_id: 11, created_at_i: 1762000000, text: 'A reply: Zeta | Software Engineer | Austin, TX'},
]};
const pages: Record<string, string> = {
  [HN_SEARCH]: JSON.stringify({hits: [{objectID: '2', title: 'Ask HN: Who wants to be hired? (November 2026)'}, {objectID: '1', title: 'Ask HN: Who is hiring? (November 2026)'}]}),
  [hnItem('1')]: JSON.stringify(thread),
  'https://beta.example/': '<a href="https://jobs.ashbyhq.com/betadata">Careers</a>',
};

test('HN Who is hiring adds fitting leads and follows their boards', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const fetcher = async (u: string) => { if (!(u in pages)) throw new Error('404'); return {body: pages[u], url: u}; };
    const r = await importHn(store, fetcher);
    assert.deepEqual([r.leads, r.added, r.followed], [2, 2, 2]);
    const targets = db.prepare('SELECT company, signal_kind, signal_url FROM targets ORDER BY company').all() as any[];
    assert.deepEqual(targets.map(t => [t.company, t.signal_kind, t.signal_url]), [
      ['Acme Robotics', 'hiring', 'https://news.ycombinator.com/item?id=11'], ['Beta Data', 'hiring', 'https://news.ycombinator.com/item?id=12']]);
    assert.deepEqual((db.prepare("SELECT source_key FROM sources WHERE connector<>'manual' ORDER BY source_key").all() as any[]).map(s => s.source_key), ['ashby:betadata', 'greenhouse:acmerobotics']);
    assert.equal((db.prepare("SELECT signal_text FROM targets WHERE company='Beta Data'").get() as any).signal_text, 'Beta Data | Data Engineer | REMOTE (US)\nSee beta.example', 'the whole comment, not only its first line');
    // A lead saved with only the first line (before that) gets the full text; one you edited is left alone.
    db.prepare("UPDATE targets SET signal_text='Beta Data | Data Engineer | REMOTE (US)' WHERE company='Beta Data'").run();
    db.prepare("UPDATE targets SET signal_text='My own note on Acme' WHERE company='Acme Robotics'").run();
    const again = await importHn(store, fetcher);
    assert.deepEqual([again.added, again.followed], [0, 0], 'a second run adds nothing twice');
    assert.deepEqual((db.prepare('SELECT signal_text t FROM targets ORDER BY company').all() as any[]).map(x => x.t), ['My own note on Acme', 'Beta Data | Data Engineer | REMOTE (US)\nSee beta.example']);
  } finally { db.close(); }
});
