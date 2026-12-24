// Recorded employer pages, the golden answers read from real forms and private planning notes are not in the public
// copy: they hold other people's pages and the owner's answers. A test that needs one says so and is skipped, so a
// failure always means something is wrong. With the files in place the tests run as before.
import {existsSync} from 'node:fs';

export const recorded = (...files: string[]) => {
  const missing = files.filter(f => !existsSync(f));
  return {skip: missing.length ? `not in the public copy: ${missing.join(', ')}` : false};
};
