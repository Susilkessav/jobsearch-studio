// npm run pages: what every dashboard page looks like and offers, on the made-up Studio (ops/made-up.ts).
//
//   npm run pages                save a picture of every page, light and dark, in data/pictures/<commit>/, to compare a
//                                screen before and after a change, and list the controls gained and lost
//   npm run pages -- --accept    also take today's controls as the right ones (tests/golden/controls.json)
//
// Both are done twice: with every part on, as the other tests run, and as people get it, with the parts beta.ts leaves
// out switched off (tests/golden/controls-beta.json, pictures in <commit>/as-people-get-it/).
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {beta} from '../apps/server/src/beta.ts';
import {commitOf, uncommitted} from '../apps/server/src/live-code.ts';
import {controls, goTo, JOB_SECTIONS, openMadeUp, PAGES, type MadeUp} from './made-up.ts';

const file = () => beta() ? 'tests/golden/controls-beta.json' : 'tests/golden/controls.json';
// Pages people don't have: nothing may lead to one (beta.test.ts), so what an old address shows isn't kept.
export const LEFT_OUT = /^(startups|posts|outreach)(\/|$)/;
type Controls = Record<string, string[]>;
export const readControls = (): Controls => existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : {};
// What was on a page and isn't now. New controls are fine: they only show in `npm run pages`.
export const lost = (was: Controls, now: Controls) => Object.keys(was).flatMap(p => was[p].filter(c => !now[p]?.includes(c)).map(c => `#${p}: ${c}`));

// Every page's controls, four pages at a time; `see` gets each one once it is ready.
export async function allControls(studio: MadeUp, see?: (page: import('playwright').Page, name: string) => Promise<void>) {
  const {base, jobs} = studio, out: Controls = {}, frame = new Set<string>();
  const todo: [string, string, string, string][] = PAGES.filter(([address]) => !beta() || !LEFT_OUT.test(address)).map(([address, shows]) => [address, address, shows, '#workspace-content']);
  // The same job page at each stage it can be in, and each of its sections; then the resume studio.
  for (const kind of ['decide', 'resume', 'ready', 'needs', 'submitted', 'interviewing'] as const) todo.push([`application/<${kind}>`, `application/${jobs[kind][0]}`, '', '.job-pane']);
  for (const s of JOB_SECTIONS) todo.push([`application/<ready>/${s}`, `application/${jobs.ready[0]}/${s}`, '', '.job-pane']);
  todo.push(['review/<ready>', `review/${jobs.ready[0]}`, '', '.folio']);
  await Promise.all(Array.from({length: 4}, async () => {
    const page = await studio.page();
    for (let next = todo.shift(); next; next = todo.shift()) {
      const [name, address, shows, scope] = next;
      try { await goTo(page, base, address); await page.locator(scope).first().waitFor(); }
      catch (e) { throw new Error(`#${name} didn't open: ${studio.errors.at(-1) || (e as Error).message.split('\n')[0]}`); }
      const title = await page.locator('.page-title').innerText();
      if (!title.replace(/\s+/g, ' ').includes(shows)) throw new Error(`#${name} opened "${title}", not ${shows}`);
      await see?.(page, name);
      if (scope === '#workspace-content') for (const c of await controls(page, '#studio-nav')) frame.add(c);
      out[name] = await controls(page, scope);
      // A slow Mac once gave an empty job page, and --accept took it as right.
      if (!out[name].length) throw new Error(`#${name} showed no controls: run it again`);
    }
    await page.close();
  }));
  out.sidebar = [...frame].sort();
  return Object.fromEntries(Object.keys(out).sort().map(k => [k, out[k]]));
}

async function look() {
  const dirty = uncommitted('.', ['apps', 'packages', 'db']).length > 0, dir = join('data/pictures', `${commitOf() || 'no-git'}${dirty ? '-edited' : ''}`, beta() ? 'as-people-get-it' : '');
  mkdirSync(dir, {recursive: true});
  const studio = await openMadeUp();
  try {
    const now = await allControls(studio, async (page, name) => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
        await page.screenshot({animations: 'disabled', path: join(dir, `${name.replace(/[^\w-]+/g, '_')}-${theme}.png`)});
      }
    });
    const was = readControls(), gone = lost(was, now), added = lost(now, was);
    console.log(`${Object.keys(now).length} pages, pictures in ${dir}/\n${added.length} controls added, ${gone.length} gone${gone.length ? `:\n${gone.join('\n')}` : ''}`);
    if (studio.errors.length) { console.log(`Pages that threw:\n${studio.errors.join('\n')}`); process.exitCode = 1; }
    if (process.argv.includes('--accept')) writeFileSync(file(), `{\n${Object.keys(now).map(k => `${JSON.stringify(k)}: ${JSON.stringify(now[k])}`).join(',\n')}\n}\n`);
    else if (gone.length) process.exitCode = 1;
  } finally { await studio.close(); }
}
async function main() {
  process.env.STUDIO_KB ||= 'tests/fixtures/kb'; // the made-up person, never your own files
  process.env.STUDIO_FULL = '1'; await look();
  delete process.env.STUDIO_FULL; await look();
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main().catch(e => { console.error((e as Error).message); process.exit(1); });
