// npm test: one full test run at a time on this Mac, and the whole output kept. Two sessions running the
// suite at once (eight files each) made browser tests time out with nothing wrong in the code; the second run now
// waits. The full output goes to data/test-last.log, so a failure can be read after the fact.
// `npm test -- tests/integration/<name>.test.ts` runs only that file, on the same sample facts.
import {spawn} from 'node:child_process';
import {createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

// One lock for the Mac, not per folder: two copies' tests at once would slow each other into timeouts.
const lock = join(tmpdir(), 'studio-test.lock'), log = join('data', 'test-last.log');
mkdirSync('data', {recursive: true});
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
for (let said = false; ;) {
  try { writeFileSync(lock, String(process.pid), {flag: 'wx'}); break; } catch {
    const pid = Number(readFileSync(lock, 'utf8')) || 0;
    if (!alive(pid)) { rmSync(lock, {force: true}); continue; } // left by a run that was stopped
    if (!said) { console.log(`Another test run (process ${pid}) is in progress: waiting for it to finish.`); said = true; }
    await new Promise(r => setTimeout(r, 5000));
  }
}
const release = () => rmSync(lock, {force: true});
process.on('SIGINT', () => { release(); process.exit(130); }); process.on('SIGTERM', () => { release(); process.exit(143); });
const out = createWriteStream(log), only = process.argv.slice(2);
// The tests read the made-up person in tests/fixtures/kb, never your own facts in data/kb.
// The sample person's links don't exist, so résumé drafts skip the dead-link check; test_lint.js still tests that rule.
// STUDIO_FULL: also the parts the early version leaves out (apps/server/src/beta.ts); beta.test.ts tests that they are.
const env = {...process.env, NO_NET: '1', STUDIO_FULL: '1', STUDIO_KB: resolve('tests/fixtures/kb')};
const run = (cmd, env = process.env) => new Promise(done => { const c = spawn(cmd, {shell: true, env, stdio: ['ignore', 'pipe', 'pipe']});
  c.stdout.on('data', d => { process.stdout.write(d); out.write(d); }); c.stderr.on('data', d => { process.stderr.write(d); out.write(d); }); c.on('close', done); });
const code = await run(`node_modules/node/bin/node --import tsx --test --test-concurrency=6 ${only.join(' ') || 'tests/integration/*.test.ts'}`, env)
  || !only.length && await run('node resume/checks/test_lint.js > /dev/null') || 0;
out.end(); release();
if (code) console.log(`\nTests failed: the whole output is in ${log}.`);
process.exit(code);
