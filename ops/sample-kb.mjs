// The made-up person (Jane Doe) in tests/fixtures/kb. npm run sample copies them to data/kb, your own folder, so you can
// look around before writing your own facts. Only into an empty place: it never writes over anything of yours.
import {cpSync, existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

export const SAMPLE = 'tests/fixtures/kb';
export function installSample(to = 'data/kb', from = SAMPLE) {
  const has = d => existsSync(d) ? readdirSync(d) : [], entries = has(join(to, 'entries'));
  // Studio starts with an empty folder of its own (where.js startEmpty): no job or project in it means nothing of yours.
  if (entries.some(f => f !== '_shared.json') || !entries.length && has(to).length) return false;
  cpSync(from, to, {recursive: true});
  return true;
}
