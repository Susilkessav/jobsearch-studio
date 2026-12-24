// Your Deck Apply approves by rule (owner's decision D1): the job is drafted Truthful, and a draft whose every
// bullet is in your approved wording and passes every check is linked as the approved resume, with lane C and
// Auto-apply off too (approving sends nothing). A bullet in any other wording waits for you.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {laneTick} from '../../apps/server/src/lanes.ts';
import {enroll} from '../../apps/server/src/auto.ts';
import {ROOT, resumeMode, kbJson} from '../../apps/server/src/studio.ts';

test('a Deck pick is drafted Truthful and approved by rule', async () => {
  const db = database(':memory:'), store = new Store(db), dir = `data/test-deck-approve-${process.pid}`;
  // Stand-ins for the resume and letter routes: they record which job the rule linked.
  const app = Fastify(); const linked: string[] = [];
  app.post('/api/v1/jobs/:id/resume/check', async () => ({token: 'checked'}));
  app.post('/api/v1/jobs/:id/resume/link', async req => { linked.push((req.params as any).id); return {ok: true}; });
  app.post('/api/v1/jobs/:id/cover/bank', async () => ({ok: false}));
  const add = async (company: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'Boston, MA', text: 'Python and SQL.'});
    await new Worker(store).run(store.claim('t')!); const id = store.jobs().find(j => j.company === company)!.id;
    store.event(id, 'resume_mode', {mode: 'truthful', by: 'your Apply'}); store.event(id, 'deck_pick', {}); enroll(store, id, 'APPLY'); return id; };
  try {
    const clean = await add('Clean'), reworded = await add('Reworded'), combined = await add('Combined');
    const unknown = await add('Unknown'), untagged = await add('Untagged');
    const fact = (kbJson('facts.json').facts as any[]).find(f => f.bullets?.some((b: any) => b.tag?.includes(',')));
    const bullet = fact.bullets.find((b: any) => b.tag?.includes(','));
    assert.equal(resumeMode(store, clean), 'truthful');
    mkdirSync(join(ROOT, dir, 'a'), {recursive: true}); mkdirSync(join(ROOT, dir, 'b'), {recursive: true});
    writeFileSync(join(ROOT, dir, 'a', 'main.tex'), `\\item ${bullet.text} % f:${bullet.tag}\n`);
    writeFileSync(join(ROOT, dir, 'b', 'main.tex'), `\\item Reworded the documented work. % f:${bullet.tag}\n`);
    for (const name of ['a', 'b']) writeFileSync(join(ROOT, dir, name, 'main.pdf'), '%PDF fixture');
    store.event(clean, 'resume_drafted', {dir: `${dir}/a`, mode: 'truthful', ok: true, fails: []});
    store.event(reworded, 'resume_drafted', {dir: `${dir}/b`, mode: 'truthful', ok: true, fails: []});
    store.event(combined, 'resume_drafted', {dir: `${dir}/a`, mode: 'truthful', ok: true, fails: []});
    for (const [id, name, text] of [[unknown, 'unknown', '\\item A new line. % f:unknown.fact\n'], [untagged, 'untagged', '\\item A new line.\n']]) {
      mkdirSync(join(ROOT, dir, name), {recursive: true}); writeFileSync(join(ROOT, dir, name, 'main.tex'), text);
      writeFileSync(join(ROOT, dir, name, 'main.pdf'), '%PDF fixture');
      store.event(id, 'resume_drafted', {dir: `${dir}/${name}`, mode: 'truthful', ok: true, fails: []});
    }
    // Lane C and Auto-apply are off (the defaults here): Deck picks are still approved by rule.
    const r = await laneTick(app, store);
    assert.deepEqual(r, {picked: 0, approved: 2});
    assert.deepEqual(linked.sort(), [clean, combined].sort());
    const held = db.prepare("SELECT json_extract(details_json,'$.why') w FROM job_events WHERE job_id=? AND kind='deck_held'").get(reworded) as {w: string};
    assert.match(held.w, /not in your approved wording/);
    assert.ok(db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='deck_approved'").get(clean));
    for (const id of [unknown, untagged]) assert.ok(db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='deck_held'").get(id));
  } finally { rmSync(join(ROOT, dir), {recursive: true, force: true}); await app.close(); db.close(); }
});
