// Which version of the code is running, from git. With no git (a downloaded copy) the answers are "none".
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';

const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['--no-optional-locks', '-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000}).trim();
export function uncommitted(root: string, paths: string[]): string[] {
  if (!existsSync(join(root, '.git'))) return [];
  try { return git(root, 'status', '--porcelain', '--untracked-files=all', '--', ...paths).split('\n').filter(Boolean).map(l => l.trim().replace(/^\S+\s+/, '')); }
  catch { return []; }
}
export const commitOf = (root = resolve('.')) => { try { return git(root, 'rev-parse', '--short', 'HEAD'); } catch { return null; } };
