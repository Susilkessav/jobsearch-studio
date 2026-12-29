// The whole dashboard at once (docs/DASHBOARD-CLEANUP.md phase 1): a real server with a made-up Studio the size
// of a real one (ops/made-up.ts). Most dashboard tests feed one screen invented answers, so two screens could disagree
// and both pass: all 1,124 tests passed while People asked for 188 follow-ups Studio had closed.
//   1. Today, Pipeline, People and the counts agree, job by job.
//   2. Every page and old address opens, with the same controls as in tests/golden/controls.json.
//   3. Every part and action listed in docs/FEATURE-MAP.md is still there and reachable.
// A control moved or removed on purpose: `npm run pages -- --accept`, and say in the commit which and why.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {openMadeUp, type MadeUp} from '../../ops/made-up.ts';
import {allControls, lost, readControls} from '../../ops/pages.ts';

// Two screens that disagree and can't be fixed yet. Empty since phase 2: keep it so.
const KNOWN: string[] = [];

async function disagreements({app, db, jobs}: MadeUp) {
  const get = async (u: string) => (await app.inject(`/api/v1${u}`)).json(), found = new Set<string>();
  const today = await get('/today'), rows = (await get('/applications')).applications as {id: string; tab: string}[], counts = await get('/counts');
  const tab = new Map(rows.map(r => [r.id, r.tab])), gone = new Set(jobs.readyGone);
  const why: Record<string, string> = {twin: 'role already sent', yourself: 'you apply yourself'};
  for (const [list, wants] of [['auto', 'needs'], ['toReview', 'resume'], ['readyToSubmit', 'ready'], ['yourself', 'yourself']] as const) {
    const here = new Set<string>(today[list].map((r: {job_id: string}) => r.job_id));
    for (const id of here) if (tab.get(id) !== wants) found.add(`Today ${list}: ${why[tab.get(id)!] || `in Pipeline under ${tab.get(id) || 'nothing'}`}`);
    for (const [id, t] of tab) if (t === wants && !here.has(id)) found.add(`Pipeline ${wants}: missing from Today`);
  }
  for (const id of gone) if (tab.get(id) !== 'closed') found.add(`Posting taken down, but Pipeline has it under ${tab.get(id)}`);
  // Follow-ups: People, Today and the count are the same open reminders.
  const due = new Set((db.prepare("SELECT contact_id c FROM followups WHERE state='pending' AND kind='message'").all() as {c: string}[]).map(r => r.c));
  const asked = new Set<string>((await get('/people')).people.filter((p: {next: string}) => /^No reply in/.test(p.next)).map((p: {id: string}) => p.id));
  if ([...asked].some(c => !due.has(c))) found.add('People asks to follow up where the reminder is closed');
  if ([...due].some(c => !asked.has(c))) found.add('People misses an open reminder');
  if (today.followups.length !== due.size || counts.followupsDue !== due.size) found.add('Follow-ups: Today or its count differs from the open reminders');
  // Counts are the lengths of the lists they open.
  for (const t of new Set([...tab.values()])) if (counts.stages[t] !== [...tab.values()].filter(x => x === t).length) found.add(`Count of ${t} isn't its list`); // one posting per role here, so grouping changes nothing
  const list = await get('/jobs?view=relevant&section=to_apply&limit=1');
  if (list.total !== undefined && list.total !== counts.toDecide) found.add(`To decide: ${counts.toDecide} counted, ${list.total} listed`);
  return [...found].sort();
}

test('Every screen agrees, job by job, and every page keeps its controls', {timeout: 240000}, async t => {
  const studio = await openMadeUp();
  try {
    await t.test('no new disagreement between Today, Pipeline, People and the counts', async () => {
      const now = await disagreements(studio);
      assert.deepEqual(now.filter(x => !KNOWN.includes(x)), [], 'new: two screens disagree');
      assert.deepEqual(KNOWN.filter(x => !now.includes(x)), [], 'fixed: delete it from KNOWN');
    });
    await t.test('the numbers on Today are the ones on the pages they open', async () => {
      const page = await studio.page(), stages = (await studio.app.inject('/api/v1/counts')).json().stages;
      await page.goto(`${studio.base}/#today`);
      for (const [label, key] of [['Needs you', 'needs'], ['Ready to fill', 'ready'], ['Submitted', 'submitted']]) {
        const tile = page.getByRole('navigation', {name: 'Where things stand'}).getByRole('link', {name: label});
        await page.waitForFunction(() => !/…/.test(document.querySelector('.counts-row')?.textContent || '…'));
        assert.equal(await tile.locator('b').innerText(), String(stages[key]), label);
        await tile.click(); await page.locator('.stages [aria-current=page]').filter({hasText: `${label} ${stages[key]}`}).waitFor();
        await page.goBack(); await page.locator('.counts-row').waitFor();
      }
      await page.close();
    });
    await t.test('every address opens, with no control lost', async () => {
      const now = await allControls(studio);
      assert.deepEqual(studio.errors, [], 'a page threw');
      assert.deepEqual(lost(readControls(), now), [], 'gone from the page. On purpose? npm run pages -- --accept');
    });
  } finally { await studio.close(); }
});

const web = () => readdirSync('apps/web/src').filter(f => /\.tsx?$/.test(f)).map(f => ({f, s: readFileSync(`apps/web/src/${f}`, 'utf8')}));
test('Everything docs/FEATURE-MAP.md lists is still there and reachable', () => {
  const map = readFileSync('docs/FEATURE-MAP.md', 'utf8'), files = web(), all = files.map(x => x.s).join('\n');
  const parts = new Set([...all.matchAll(/(?:^|\n)\s*(?:export )?(?:async )?function ([A-Z]\w+)\s*\(/g)].map(m => m[1])); parts.delete('App');
  assert.deepEqual([...parts].filter(p => !map.includes(`\`${p}\``)), [], 'new part: add it to the map, with its one place');
  assert.deepEqual([...parts].filter(p => !new RegExp(`<${p}[\\s/>]|\\b${p}\\b(?!\\s*\\()[^\\n]*(?:lazy|default|import)|default: ?\\w+\\.${p}\\b`).test(all)), [], 'no screen shows it any more');
  const table = map.slice(map.indexOf('## Checklist: every action'), map.indexOf('## Addresses, shortcuts'));
  const listed = [...table.matchAll(/`(POST|PUT|PATCH|DELETE) (\/[^`]+)`/g)].map(m => [m[1], m[2]]);
  assert.ok(listed.length >= 129, 'the checklist is whole');
  const server = readdirSync('apps/server/src').map(f => readFileSync(`apps/server/src/${f}`, 'utf8')).join('\n');
  // The path as the dashboard writes it: a ":part" is a ${…} or a plain word there.
  const called = (path: string) => new RegExp(path.split('/').slice(1).map(x => '\\/' + (x.startsWith(':') ? '(?:\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}|[\\w-]+)' : x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('') + '(?=[\'"`?$\\s])').test(all);
  assert.deepEqual(listed.filter(([, p]) => !called(p)).map(x => x.join(' ')), [], 'no button reaches it any more');
  assert.deepEqual(listed.filter(([, p]) => !server.includes(`/api/v1${p}'`)).map(x => x.join(' ')), [], 'the server no longer has it');
});

// Phase 5: what nothing uses is removed, and stays removed.
test('No style and no address is left with nothing using it', () => {
  const all = web().map(x => x.s).join('\n');
  const css = readFileSync('apps/web/src/style.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)/g, '');
  const names = new Set([...css.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map(m => m[1]));
  // A name built as it runs (`message-${state}`) counts when the dashboard writes its first part.
  const built = [...all.matchAll(/([a-zA-Z][\w-]*-)\$\{/g)].map(m => m[1]);
  assert.deepEqual([...names].filter(n => !new RegExp(`(?<![\\w-])${n}(?![\\w-])`).test(all) && !built.some(b => n.startsWith(b))), [], 'no screen uses these styles');
  const callers = all + readdirSync('extension').filter(f => /\.js$/.test(f)).map(f => readFileSync(`extension/${f}`, 'utf8')).join('\n');
  const routes = readdirSync('apps/server/src').flatMap(f => [...readFileSync(`apps/server/src/${f}`, 'utf8').matchAll(/app\.(get|post|put|patch|delete)\(\s*'\/api\/v1(\/[^']+)'/g)].map(m => [m[1].toUpperCase(), m[2]]));
  assert.ok(routes.length > 250, 'the addresses were read');
  // Called another way: the resume writer's own model address (studio.ts), and form recipes' only switch.
  const other = /^\/model-proxy\/|^\/recipes\/enabled$/;
  // One ${…} may stand for any one part of the path: the side panel writes `/extension/account/${step}`.
  const hole = '\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}';
  const used = (path: string) => new RegExp(path.split('/').slice(1).map((x, i) => '\\/' + (x.startsWith(':') ? `(?:${hole}|[\\w-]+)` : i ? `(?:${hole}|${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})` : x)).join('') + '(?=[\'"`?$\\s])').test(callers);
  assert.deepEqual(routes.filter(([, p]) => !other.test(p) && !used(p)).map(x => x.join(' ')), [], 'nothing calls these addresses');
});
