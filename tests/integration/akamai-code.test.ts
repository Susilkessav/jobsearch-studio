import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {aboutSite, accounts, codeFrom, sendersFor, type Mail} from '../../apps/server/src/accounts.ts';

const host = 'fa-extu-saasfaprod1.fa.ocs.oraclecloud.com';
const posting = `https://${host}/hcmUI/CandidateExperience/en/sites/CX_1/job/4658`;
// Synthetic code and identity only. Never read Gmail or save an actual passcode in fixtures.
const mail: Mail = {id:'fake-akamai-message', from:'Talent Acquisition – Akamai <hr-akamaijobs@akamai.com>',
  subject:'Action Needed Regarding Your Akamai Application', date:Date.UTC(2026, 11, 8, 12), html:'',
  text:'Hello Test Person, You must confirm your identity using the one-time passcode: 482913'};

test('Akamai employer mail is allowed only for its exact Oracle tenant and career site', () => {
  for (const page of [`${posting}/apply/email`, `${posting}/apply/section/1`]) {
    assert.ok(sendersFor(host, page).includes('akamai.com'));
    assert.equal(aboutSite(mail, [host], 'Akamai Career Site', page), 'yes');
    assert.deepEqual(codeFrom(mail, host, 6, {url:page, want:'code'}), {code:'482913'});
    assert.equal(codeFrom(mail, host, 8, {url:page, want:'code'}), null);
    for (const from of ['Talent Acquisition – Akamai <x@evil.example>', 'hr-akamaijobs@akamai.com.evil.example'])
      assert.equal(codeFrom({...mail, from}, host, 6, {url:page, want:'code'}), null);
  }
  for (const [h, page] of [[host, undefined], [host, posting.replace('https://', 'http://')], [host, posting.replace('/CX_1/', '/CX_2/')],
    ['another-tenant.fa.ocs.oraclecloud.com', posting.replace(host, 'another-tenant.fa.ocs.oraclecloud.com')],
    [host, posting.replace(host, 'another-tenant.fa.ocs.oraclecloud.com')]]) {
    assert.ok(!sendersFor(h!, page).includes('akamai.com'));
    assert.equal(codeFrom(mail, h!, 6, {url:page, want:'code'}), null);
    assert.equal(aboutSite(mail, [h!], 'Akamai Career Site', page), 'no', 'the company name cannot authorize a sender');
  }
});

test('the Gmail code search includes the employer sender, while stale and reset messages stay excluded', async () => {
  const db = database(':memory:'), app = Fastify();
  let domains: string[] = [], inbox = [mail];
  accounts(app, new Store(db), {keychain: (() => null) as any, now:() => mail.date,
    mail:async (_since, opts) => {domains=opts?.from || []; return domains.includes('akamai.com') ? inbox : [];}});
  const payload = {host, url:`${posting}/apply/email`, since:mail.date-60000, want:'code', length:6};
  const read = () => app.inject({method:'POST', url:'/api/v1/extension/account/code',
    headers:{origin:'chrome-extension://fixture'}, payload});
  try {
    const r = await read();
    assert.equal(r.statusCode, 200, r.body);
    assert.ok(domains.includes('akamai.com') && domains.includes('oracle.com'));
    assert.equal(r.json().code, '482913');
    // This route claims the message, never stores its code. The page alone marks it used after entry.
    assert.equal(db.prepare('SELECT count(*) FROM verification_uses').pluck().get(), 0);
    inbox = [{...mail, id:'stale', date:payload.since-1}, {...mail, id:'reset', subject:'Password reset code'}];
    assert.deepEqual((await read()).json(), {none:true});
  } finally {await app.close(); db.close();}
});
