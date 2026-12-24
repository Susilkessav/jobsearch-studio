// Studio as a macOS login service (a LaunchAgent for your account only): it starts when you log in and comes back
// within seconds if it crashes, so it no longer depends on a terminal staying open. Output goes to data/studio.log.
// It doesn't watch the code: after a server change run `npm run service restart`.
//
//   npm run service install     write ~/Library/LaunchAgents/com.jobsearch-studio-app.plist and start it
//   npm run service restart     restart it (after code changes), once no application is running (--now: don't wait)
//   npm run service status      running or not, and the dashboard's answer
//   npm run service uninstall   stop it and remove the file (Studio runs only from npm run up again)
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';

export const LABEL = 'com.jobsearch-studio-app';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// launchd starts programs with almost no PATH: Homebrew's tectonic and poppler (and Ollama) live in /opt/homebrew/bin.
// A copy made by install.sh has its own tools beside it, and those come first.
// KeepAlive only on a failed exit, so a clean exit is never restarted every few seconds. When Studio is already
// running (from npm run up), ops/up.ts under this service waits and takes over once that copy stops.
export function plist(root: string) {
  const node = join(root, 'node_modules', 'node', 'bin', 'node'), log = join(root, 'data', 'studio.log');
  const tools = join(dirname(root), 'tools'), own = existsSync(join(tools, 'versions'));
  const env = {PATH: `${own ? `${join(tools, 'env', 'bin')}:` : ''}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    ...(own && {TECTONIC_CACHE_DIR: join(tools, 'tex'), PLAYWRIGHT_BROWSERS_PATH: join(tools, 'browsers')})};
  const args = [node, '--import', 'tsx', join(root, 'ops', 'up.ts')].map(a => `    <string>${esc(a)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>WorkingDirectory</key><string>${esc(root)}</string>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${esc(v)}</string>`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict>
</plist>
`;
}

// two restarts cut off two applications, and one came a minute after Studio pressed Submit on a third. Anything
// that stops Studio now holds new runs (auto.ts, /auto/next) and waits for what is running, a Submit still being
// confirmed included. The hold is short and renewed while waiting, so a stopped command can't leave it on, and the last
// one covers the restart itself. A run's claim ends after 25 minutes and a confirmation's wait after 2, so 30 is enough.
// False: something is still running, so nothing may be stopped. It opens the database as it is: no migrations.
const HOLD = 15000, WAIT_MAX = 30 * 60000;
export async function waitForRuns(db: Database.Database, opts: {now?: () => number; sleep?: (ms: number) => Promise<void>; say?: (m: string) => void} = {}) {
  const now = opts.now || Date.now, sleep = opts.sleep || (ms => new Promise(r => setTimeout(r, ms))), start = now();
  const hold = db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('auto_hold_until', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json");
  const busy = db.prepare("SELECT job_id FROM auto_apply WHERE state='running' AND lease_until>? UNION SELECT job_id FROM auto_dispatches WHERE state='pending'");
  for (let said = 0; ;) {
    hold.run(JSON.stringify(now() + HOLD));
    await sleep(2000); // a run being handed out as the hold is set shows up before the check
    const n = busy.all(now()).length;
    if (!n) return true;
    if (now() - start >= WAIT_MAX) return false;
    if (n !== said) { said = n; (opts.say || console.log)(`Waiting for ${n} running application${n === 1 ? '' : 's'} to finish (no new ones start). Ctrl-C stops waiting.`); }
  }
}

async function main() {
  const root = resolve('.'), file = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`), domain = `gui/${process.getuid!()}`;
  const ctl = (...a: string[]) => { try { return execFileSync('launchctl', a, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}); } catch (e: any) { return String(e.stderr || e.message); } };
  const health = async () => { try { return (await fetch('http://127.0.0.1:4328/health', {signal: AbortSignal.timeout(2000)})).ok; } catch { return false; } };
  const cmd = process.argv[2], data = join(root, 'data', 'discovery.sqlite');
  const stops = cmd === 'restart' || cmd === 'uninstall' || (cmd === 'install' && existsSync(file));
  const running = () => /state = running/.test(ctl('print', `${domain}/${LABEL}`));
  // bootout returns while the old copy is still closing its database: starting another, or copying the data, waits for it.
  const stop = async () => {
    ctl('bootout', `${domain}/${LABEL}`);
    for (let i = 0; i < 120 && /state = /.test(ctl('print', `${domain}/${LABEL}`)); i++) await new Promise(r => setTimeout(r, 500));
  };
  if (stops && !process.argv.includes('--now') && existsSync(data) && running()) {
    const db = new Database(data, {fileMustExist: true, timeout: 10000});
    try {
      if (!await waitForRuns(db)) { console.error('An application is still running after 30 minutes, so nothing was stopped. Try again later.'); process.exitCode = 1; return; }
    } finally { db.close(); }
  }
  if (cmd === 'install') {
    mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), {recursive: true}); mkdirSync(join(root, 'data'), {recursive: true});
    if (existsSync(file)) await stop();
    writeFileSync(file, plist(root));
    const failed = ctl('bootstrap', domain, file).trim(); if (failed) process.exitCode = 1;
    console.log(failed || `Installed ${file}`);
  } else if (cmd === 'restart') console.log(ctl('kickstart', '-k', `${domain}/${LABEL}`).trim() || 'Restarted.');
  else if (cmd === 'uninstall') { await stop(); rmSync(file, {force: true}); console.log('Removed. Studio now runs only from npm run up.'); }
  else if (cmd === 'status') {
    const state = /state = ([^\n]+)/.exec(ctl('print', `${domain}/${LABEL}`))?.[1] || 'not installed';
    console.log(`Service: ${state} · dashboard ${await health() ? 'answering on http://127.0.0.1:4328' : 'not answering'} · log: data/studio.log`);
  } else { console.error('Usage: npm run service install | restart | status | uninstall'); process.exit(2); }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) void main();
