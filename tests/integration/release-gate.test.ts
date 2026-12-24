// Reliability plan step 3: a new extension version proves itself on each site before it submits there. Its first
// run on a site another version ran on fills without submitting; once it filled cleanly it may submit; a version that
// fills a site worse than the one before it there doesn't submit, and Today says which site and why.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {autoRoutes, managedExtensionVersion as NEW, releaseNotice, versionGate} from '../../apps/server/src/auto.ts';

test('release gate: a new version fills first, then submits; a worse one is held and named on Today', async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now(), app = Fastify();
  autoRoutes(app, store, () => now, () => 'key');
  let n = 0;
  const run = (code: string, version: string, reason: string | null = null) => {
    const id = `j${++n}`; db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES (?,'opening',1,1)").run(id);
    db.prepare("INSERT INTO auto_runs (id,job_id,posting_key,browser,ext_version,started_at,ended_at,code,reason,submit) VALUES (?,?,?,?,?,?,?,?,?,'no')")
      .run(`r${n}`, id, `greenhouse:acme:${n}`, 'chrome', version, now - 3600e3 + n, now - 3600e3 + n + 1, code, reason ?? code);
  };
  try {
    assert.equal(versionGate(store, 'Greenhouse', NEW, now), null, "a site's first version has nothing to prove against");
    for (let i = 0; i < 4; i++) run('confirmed', '0.0.1');
    assert.match(versionGate(store, 'Greenhouse', NEW, now)!, /hasn't filled a Greenhouse form cleanly yet/, 'new version: Trial first');
    assert.equal(versionGate(store, 'Lever', NEW, now), null, 'per site');
    run('form_not_found', NEW);
    assert.match(versionGate(store, 'Greenhouse', NEW, now)!, /cleanly yet/, 'a broken first fill proves nothing');
    run('question_open', NEW);
    assert.equal(versionGate(store, 'Greenhouse', NEW, now), null, 'one clean fill: it may submit');
    assert.equal(releaseNotice(store, now), null);
    run('question_open', NEW, '2 field(s) failed to fill');
    assert.match(versionGate(store, 'Greenhouse', NEW, now)!, new RegExp(`fills Greenhouse worse than 0\\.0\\.1 \\(1 of 3 clean, against 4 of 4\\)`));
    assert.match(releaseNotice(store, now)!, /Greenhouse worse than 0\.0\.1/, 'Today names the site and why');
  } finally { await app.close(); db.close(); }
});
