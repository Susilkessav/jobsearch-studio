// The made-up person (Jane Doe) in tests/fixtures/kb. npm run sample copies them to data/kb, your own folder, so you can
// look around before writing your own facts. Only into an empty place: it never writes over anything of yours.
import {cpSync, existsSync, readdirSync} from 'node:fs';

export const SAMPLE = 'tests/fixtures/kb';
export function installSample(to = 'data/kb', from = SAMPLE) {
  if (existsSync(to) && readdirSync(to).length) return false;
  cpSync(from, to, {recursive: true});
  return true;
}
