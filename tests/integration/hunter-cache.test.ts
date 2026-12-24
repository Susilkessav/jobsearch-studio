// Saved Hunter lookups (owner: "save it so we can save repeated lookups"): the same person at the same domain is
// answered from the saved result, no credit spent: found ones for 6 months, nothing-found ones for 2; and a saved
// answer doesn't count against the month's automatic lookups.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {findEmail} from '../../apps/server/src/finder.ts';

const DAY = 86_400_000;

test('Hunter lookups are saved and reused', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  try {
    const add = (id: string, name: string, url: string | null = null) => db.prepare("INSERT INTO contacts (id,name,role,profile_url,relationship,source,created_at,company_key) VALUES (?,?,'CTO',?,'public','user',1,'acme')").run(id, name, url);
    add('a', 'Mia Chen'); add('a2', 'Mia Chen'); add('b', 'Lee Park'); add('c', 'Kim Zhou', 'https://www.linkedin.com/in/kimz');
    const calls: string[] = [];
    const get = async (url: string) => { calls.push(url);
      if (url.includes('email-finder')) return {data: url.includes('Mia') || url.includes('kimz') ? {email: url.includes('kimz') ? 'kim@acme.example' : 'mia@acme.example', score: 95} : null};
      return {data: {status: 'valid'}}; };
    const look = (id: string, at = now) => findEmail(store, id, {get, key: () => 'k', domain: 'acme.example', now: at});

    const first = await look('a'); assert.equal(first.found, true); assert.equal(first.cached, false); assert.equal(calls.length, 2, 'finder + verifier');
    const dup: any = await look('a2'); assert.deepEqual([dup.found, dup.cached, dup.email], [true, true, 'mia@acme.example']); assert.equal(calls.length, 2, 'the same person saved twice: no call');
    assert.equal((db.prepare("SELECT email FROM contacts WHERE id='a2'").get() as any).email, 'mia@acme.example');
    await look('c'); assert.equal(calls.length, 4); await look('c'); assert.equal(calls.length, 4, 'by LinkedIn handle too');

    const none = await look('b'); assert.equal(none.found, false); assert.equal(calls.length, 5, 'nothing found: one call, no verifier');
    const again = await look('b', now + 30 * DAY); assert.equal(again.cached, true); assert.match(again.note!, /no credit used/); assert.equal(calls.length, 5);
    await look('b', now + 61 * DAY); assert.equal(calls.length, 6, 'after 2 months, asked again');
    await look('a2', now + 170 * DAY); assert.equal(calls.length, 6, 'found: kept for 6 months');
  } finally { db.close(); }
});
