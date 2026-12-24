// npm run doctor: is everything Studio depends on working? Prints ✓ ok, ! worth a look, ✗ broken (exit code 1).
// It only reads: no secret is printed, nothing is changed, Gmail is asked for a fresh token only (read-only access).
import {beta} from '../apps/server/src/beta.ts';
import {spawnSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, statSync, statfsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import Database from 'better-sqlite3';
import {keychain, ATS_SERVICE, GMAIL_SERVICE} from '../apps/server/src/accounts.ts';

const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434', MODEL = process.env.RESUME_MODEL || 'qwen3:14b', PORT = Number(process.env.PORT || 4328);
const DB = process.env.DISCOVERY_DB || 'data/discovery.sqlite', DAY = 86400000;
let broken = 0;
const ok = (m: string) => console.log(`✓ ${m}`), warn = (m: string) => console.log(`! ${m}`), bad = (m: string) => { broken++; console.log(`✗ ${m}`); };
const get = async (url: string, init?: RequestInit) => { try { const r = await fetch(url, {...init, signal: AbortSignal.timeout(5000)}); return {status: r.status, body: await r.json().catch(() => null)}; } catch { return null; } };
const ago = (t: number) => { const d = Math.round((Date.now() - t) / DAY); return d < 1 ? 'today' : `${d} day${d === 1 ? '' : 's'} ago`; };

// Node and tools
const [maj] = process.versions.node.split('.').map(Number);
maj === 24 ? ok(`Node ${process.versions.node}`) : bad(`Node ${process.versions.node}: Studio needs Node 24 (use node_modules/node/bin/node or npm run …)`);
const missing = ['tectonic', 'pdfinfo', 'pdftotext'].filter(c => spawnSync('which', [c], {stdio: 'ignore'}).status !== 0);
missing.length ? bad(`Missing ${missing.join(', ')}: brew install tectonic poppler`) : ok('TeX tools (tectonic, poppler)');

// Services
const health = await get(`http://127.0.0.1:${PORT}/health`);
health?.status === 200 ? ok(`Dashboard running on http://127.0.0.1:${PORT}`) : warn(`Dashboard not running: npm run up (the extension needs it)`);
const tags = await get(`${OLLAMA}/api/tags`);
if (!tags) warn(`Ollama not reachable at ${OLLAMA}: drafts, briefs and outreach need it (brew services start ollama)`);
else (tags.body?.models || []).some((m: any) => m.name === MODEL || m.model === MODEL) ? ok(`Ollama with ${MODEL}`) : warn(`Ollama is up but ${MODEL} isn't pulled: ollama pull ${MODEL}`);

if (!beta()) { // logins, Gmail and Hunter: left out of the early version (beta.ts)
// Keychain and Gmail
keychain(ATS_SERVICE) ? ok('Shared job-site login in Keychain') : warn(`No job-site login in Keychain: security add-generic-password -U -s ${ATS_SERVICE} -a <email> -w`);
const gmail = keychain(GMAIL_SERVICE);
if (!gmail) warn('Gmail not connected: npm run gmail:connect (codes and email tracking need it)');
else {
  const {clientId, clientSecret, refreshToken} = JSON.parse(gmail.secret);
  const t = await get('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token'}).toString()});
  t?.status === 200 ? ok(`Gmail connected (${gmail.account}, read-only)`) : t ? bad(`Gmail token refused (${t.body?.error || t.status}): npm run gmail:connect`) : warn('Gmail: Google not reachable right now');
}

const send = keychain('jobsearch-studio-app.gmail-send');
if (send) { const {clientId, clientSecret, refreshToken} = JSON.parse(send.secret);
  const t = await get('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token'}).toString()});
  t?.status === 200 && /gmail\.send/.test(t.body?.scope || '') && !/gmail\.(readonly|modify|compose)|mail\.google\.com/.test(t.body?.scope || '') ? ok(`Gmail send-only permission (${send.account})`) : t ? bad(`Gmail send permission refused or wider than send-only (${t.body?.error || t.body?.scope}): npm run gmail:connect -- --send`) : warn('Gmail send: Google not reachable right now');
} else ok('Gmail sending not connected (optional: npm run gmail:connect -- --send)');

const hunter = keychain('jobsearch-studio-app.hunter');
if (hunter) { const h = await get(`https://api.hunter.io/v2/account?api_key=${encodeURIComponent(hunter.secret)}`);
  h?.status === 200 ? ok(`Hunter email finder (${h.body?.data?.plan_name || 'plan'}: ${h.body?.data?.requests?.searches?.used ?? '?'} of ${h.body?.data?.requests?.searches?.available ?? '?'} searches used)`) : h ? bad(`Hunter refuses the saved key (${h.body?.errors?.[0]?.details || h.status}): copy it from hunter.io → API and save it again`) : warn('Hunter not reachable right now');
} else ok('Hunter email finder not connected (optional)');
}

// Database
if (!existsSync(DB)) bad(`No database at ${DB}`);
else {
  const db = new Database(DB, {readonly: true});
  try {
    const integrity = (db.pragma('quick_check') as any[])[0].quick_check;
    integrity === 'ok' ? ok(`Database ${DB} (${(statSync(DB).size / 1e6).toFixed(1)} MB)`) : bad(`Database check: ${integrity}`);
    const applied = new Set((db.prepare('SELECT name FROM schema_migrations').all() as any[]).map(r => r.name));
    const pending = readdirSync('db/migrations').filter(n => n.endsWith('.sql') && !applied.has(n));
    pending.length ? warn(`${pending.length} migration(s) not applied yet (${pending.join(', ')}): restart the dashboard (back up first: npm run backup)`) : ok('Migrations up to date');
    const setting = (k: string) => { const r = db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(k) as any; return r ? JSON.parse(r.value_json) : null; };
    const mailError = setting('mail_error'), lastScan = Number(setting('mail_last_scan')) || 0;
    mailError ? bad(`Email tracking: ${mailError}`) : lastScan ? ok(`Email tracking checked ${ago(lastScan)} (${setting('mail_receipts_mode') || 'shadow'} mode)`) : warn('Email tracking has not run yet');
    ok(`Sending from Gmail: ${setting('send_mode') === 'on' ? `on, cap ${setting('send_cap') ?? 10} a day` : 'off'}`);
    const learn = Number(setting('learn_edits_until')) || 0;
    learn > Date.now() ? ok(`Learning from your edits until ${new Date(learn).toLocaleDateString()}`) : warn('Learning from your edits is off (Answers → Learn from my edits)');
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map(r => r.name));
    if (tables.has('auto_apply')) {
      const c = Object.fromEntries((db.prepare('SELECT state, count(*) n FROM auto_apply GROUP BY state').all() as any[]).map(r => [r.state, r.n]));
      ok(`Auto-apply: ${setting('auto_mode') || 'trial'} mode, cap ${setting('auto_cap') ?? 10}; ${Object.entries(c).map(([k, v]) => `${v} ${k.replaceAll('_', ' ')}`).join(', ') || 'queue empty'}`);
      const stuck = db.prepare("SELECT count(*) n FROM auto_apply WHERE state='running' AND lease_until<?").get(Date.now()) as any;
      if (stuck.n) warn(`${stuck.n} auto-apply run(s) stalled (Chrome closed?): they retry on the next tick`);
    }
    const failed = db.prepare("SELECT count(*) n FROM tasks WHERE state='failed'").get() as any;
    failed.n ? warn(`${failed.n} background task(s) failed: Background work in the dashboard shows why`) : ok('No failed background tasks');
    const exports = tables.has('receipt_exports') ? (db.prepare('SELECT count(*) n FROM receipt_exports WHERE pending=1').get() as any).n : 0;
    if (exports) warn(`${exports} receipt file(s) waiting to be written (retried every tick)`);
  } finally { db.close(); }
}

// Backups and disk
const backups = existsSync('data/backups') ? readdirSync('data/backups').filter(n => n.startsWith('studio-')).map(n => statSync(join('data/backups', n)).mtimeMs).sort((a, b) => b - a) : [];
!backups.length ? warn('No backup yet: npm run backup') : Date.now() - backups[0] > 7 * DAY ? warn(`Last backup ${ago(backups[0])}: npm run backup`) : ok(`Last backup ${ago(backups[0])} (${backups.length} kept)`);
const fs = statfsSync('.'), free = fs.bavail * fs.bsize / 1e9;
free < 5 ? warn(`Only ${free.toFixed(1)} GB free on disk`) : ok(`${free.toFixed(0)} GB free on disk`);

// Extension
const ext = JSON.parse(readFileSync(resolve('extension/manifest.json'), 'utf8'));
ok(`Extension on disk: ${ext.version} (if the side panel says Chrome loaded an older one, reload it in chrome://extensions)`);

console.log(broken ? `\n${broken} problem(s) to fix.` : '\nAll essentials working.');
process.exit(broken ? 1 : 0);
