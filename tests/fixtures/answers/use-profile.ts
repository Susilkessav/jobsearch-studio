// Import this first in a test: answers then come from a made-up profile, optionally changed by the test.
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const base = resolve('tests/fixtures/answers/profile.json'), dir = mkdtempSync(join(tmpdir(), 'profile-'));
process.on('exit', () => rmSync(dir, {recursive: true, force: true}));
process.env.STUDIO_PROFILE = base;
let n = 0;
export const sample = () => JSON.parse(readFileSync(base, 'utf8'));
// A copy with another work authorization, used by every answer until the next call.
export function useAuthorization(authorizedNow: string, sponsorshipNowOrFuture: string) {
  const p = sample(); Object.assign(p.workAuthorization, {authorizedNow, sponsorshipNowOrFuture});
  const file = join(dir, `${++n}.json`); writeFileSync(file, JSON.stringify(p));
  process.env.STUDIO_PROFILE = file; return p;
}
