// Optional email finder: off without a key; only "valid" counts as confirmed; shared mailboxes and ATS domains refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {finderRoutes} from '../../apps/server/src/finder.ts';

test('Find email: key required, the domain asked when unknown, accept-all stays unverified, provenance in notes', async () => {
  const db = database(':memory:'), store = new Store(db); let key: string | null = null, verify = 'accept_all', finder: any = {email: 'jane.doe@acme.com', score: 91};
  const asked: string[] = [];
  const app = Fastify(); finderRoutes(app, store, {key: () => key, get: async url => { asked.push(url); return url.includes('email-finder') ? {data: finder} : {data: {status: verify}}; }});
  db.prepare("INSERT INTO contacts (id,company_key,name,relationship,source,created_at) VALUES ('c1','acme','Jane Doe','public','user',1)").run();
  const find = (domain?: string) => app.inject({method: 'POST', url: '/api/v1/contacts/c1/find-email', payload: domain ? {domain} : {}});
  const c = () => db.prepare("SELECT email, email_status, notes FROM contacts WHERE id='c1'").get() as any;
  try {
    assert.equal((await find()).statusCode, 409, 'no key: off');
    key = 'k';
    assert.equal((await find()).statusCode, 422, 'no known domain: it asks');
    assert.equal((await find('job-boards.greenhouse.io')).statusCode, 422, 'never a job board domain');
    let r = (await find('acme.com')).json();
    assert.deepEqual([r.found, r.email, r.status], [true, 'jane.doe@acme.com', 'unverified']);
    assert.match(c().notes, /Hunter .* verification accept_all \(the domain accepts any address/);
    assert.ok(asked[0].includes('first_name=Jane') && asked[0].includes('last_name=Doe') && asked[0].includes('domain=acme.com'));
    // A lookup is saved; this one asks Hunter again, as it would once the saved one is old.
    db.prepare("UPDATE contacts SET email=NULL, notes=NULL WHERE id='c1'").run(); db.prepare('DELETE FROM hunter_lookups').run(); verify = 'valid';
    r = (await find('acme.com')).json(); assert.equal(c().email_status, 'confirmed');
    // With a LinkedIn link, Hunter searches by that profile.
    db.prepare("UPDATE contacts SET email=NULL, profile_url='https://www.linkedin.com/in/jane-doe-42/' WHERE id='c1'").run(); asked.length = 0;
    await find('acme.com'); assert.ok(asked[0].includes('linkedin_handle=jane-doe-42') && !asked[0].includes('first_name'), asked[0]);
    db.prepare("UPDATE contacts SET email=NULL WHERE id='c1'").run(); db.prepare('DELETE FROM hunter_lookups').run(); finder = {email: 'careers@acme.com'};
    r = (await find('acme.com')).json(); assert.equal(r.found, false); assert.equal(c().email, null, 'a shared mailbox is not saved');
  } finally { await app.close(); db.close(); }
});
