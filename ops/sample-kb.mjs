// The made-up person (Jane Doe) the tests read, in tests/fixtures/kb. npm test puts it in resume/kb for the run and
// takes it out again, so Studio never drafts or fills a form as someone who doesn't exist. Your own facts are never
// touched: with any of them in place nothing is copied, and only a file still identical to the sample is removed.
import {cpSync, existsSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync} from 'node:fs';
import {join} from 'node:path';

export const SAMPLE = 'tests/fixtures/kb';
const paths = dir => readdirSync(dir, {recursive: true}).map(String);

export function removeSample(to = 'resume/kb', from = SAMPLE) {
  const all = paths(from), isDir = p => statSync(join(from, p)).isDirectory();
  for (const p of all.filter(p => !isDir(p))) {
    const at = join(to, p);
    if (existsSync(at) && readFileSync(at).equals(readFileSync(join(from, p)))) rmSync(at);
  }
  for (const p of all.filter(isDir)) if (existsSync(join(to, p)) && !readdirSync(join(to, p)).length) rmdirSync(join(to, p));
}

// True when the sample is in place; false when you have facts of your own.
export function installSample(to = 'resume/kb', from = SAMPLE) {
  removeSample(to, from); // left by a run that was killed
  const top = readdirSync(from);
  if (top.some(p => existsSync(join(to, p)))) return false;
  for (const p of top) cpSync(join(from, p), join(to, p), {recursive: true});
  return true;
}
