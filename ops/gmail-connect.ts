// Step 10d: connect Gmail once, read-only, so the extension can find a site's verification code or link.
//   npm run gmail:connect -- path/to/client_secret.json   (first time)
//   npm run gmail:connect                                (later: reuses the client saved in Keychain)
// The JSON is a Google Cloud OAuth client of type "Desktop app" (APIs & Services -> Credentials; enable the Gmail API).
// Scope: gmail.readonly only (mail is never sent, deleted or marked read). The token is saved in macOS Keychain
// (service jobsearch-studio-app.gmail); revoke it any time at myaccount.google.com/permissions.
//   npm run gmail:connect -- --send   (R4, optional) a separate send-only permission (gmail.send: it can send mail
// and nothing else, not read it), saved apart (jobsearch-studio-app.gmail-send) so sending can be removed on its own.
import {createServer} from 'node:http';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {GMAIL_SERVICE, keychain} from '../apps/server/src/accounts.ts';
import {GMAIL_SEND_SERVICE} from '../apps/server/src/sending.ts';
const SEND = process.argv.includes('--send');
if (SEND) process.argv = process.argv.filter(a => a !== '--send');

// No file: reuse the client from the last connection (Keychain keeps it with the token). Google's console lets you
// download a client's JSON only when it is created, so a reconnect shouldn't need one.
let clientId = '', clientSecret = '';
let file = process.argv[2];
if (!file) {
  const saved = keychain(GMAIL_SERVICE); let c: any = null; try { c = saved && JSON.parse(saved.secret); } catch {}
  if (!c?.clientId || !c?.clientSecret) { console.error('No saved Gmail client in Keychain. Usage: npm run gmail:connect -- path/to/client_secret.json'); process.exit(1); }
  ({clientId, clientSecret} = c); console.log(`Reusing the OAuth client saved in Keychain (${GMAIL_SERVICE}).`);
} else {
  // Google downloads it as client_secret_<id>.apps.googleusercontent.com.json: use the only one in that folder.
  if (!existsSync(file)) { const dir = dirname(file), hits = existsSync(dir) ? readdirSync(dir).filter(f => /^client_secret.*\.json$/.test(f)) : []; if (hits.length === 1) file = join(dir, hits[0]); else if (hits.length > 1) { console.error(`Several client files in ${dir}: ${hits.join(', ')}. Pass the one to use.`); process.exit(1); } }
  if (!existsSync(file)) { console.error(`No file at ${file}, and no client_secret_….json in ${dirname(file)}. Download the Desktop app client's JSON from Google Cloud (APIs & Services → Credentials), or find where it went: mdfind -name client_secret`); process.exit(1); }
  const c = JSON.parse(readFileSync(file, 'utf8')); ({client_id: clientId, client_secret: clientSecret} = c.installed || c.web || {});
  if (!clientId) { console.error('That file is not an OAuth client (expected "installed" from a Desktop app client).'); process.exit(1); }
}
const verifier = randomBytes(32).toString('base64url'), state = randomBytes(16).toString('hex');
const server = createServer(async (req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  if (u.pathname !== '/') { res.writeHead(404).end(); return; }
  if (u.searchParams.get('state') !== state || !u.searchParams.get('code')) { res.writeHead(400).end('Sign-in was cancelled or did not match. Run the command again.'); return; }
  try {
    const t = await (await fetch('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, code: u.searchParams.get('code')!, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect}).toString()})).json();
    if (!t.refresh_token) throw new Error(t.error_description || 'Google returned no refresh token.');
    // Send-only can't read the mailbox profile: the address comes from the sign-in (openid email), and it must be the
    // same account as the read-only connection (sending checks replies through that one).
    const me = SEND ? {emailAddress: JSON.parse(Buffer.from(String(t.id_token || '').split('.')[1] || '', 'base64url').toString() || '{}').email}
      : await (await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {headers: {authorization: `Bearer ${t.access_token}`}})).json();
    if (SEND && (!me.emailAddress || me.emailAddress !== keychain(GMAIL_SERVICE)?.account)) throw new Error(`Sign in as ${keychain(GMAIL_SERVICE)?.account || 'the read-only account (connect it first: npm run gmail:connect)'} for sending, not ${me.emailAddress || 'another account'}.`);
    // ponytail: the token passes through argv for a moment (visible to local `ps`); fine on a one-user Mac.
    const service = SEND ? GMAIL_SEND_SERVICE : GMAIL_SERVICE, what = SEND ? 'send-only' : 'read-only';
    execFileSync('security', ['add-generic-password', '-U', '-s', service, '-a', me.emailAddress, '-w', JSON.stringify({clientId, clientSecret, refreshToken: t.refresh_token})]);
    res.writeHead(200, {'content-type': 'text/plain'}).end(`Connected ${me.emailAddress} (${what}). You can close this tab.`);
    console.log(`Gmail connected: ${me.emailAddress}, ${what}. Saved in Keychain (${service}).${SEND ? ' Sending stays off until you switch it on in People → Sending.' : ''}`);
  } catch (e) { res.writeHead(500).end((e as Error).message); console.error((e as Error).message); process.exitCode = 1; }
  server.close();
});
let redirect = '';
server.listen(0, '127.0.0.1', () => {
  redirect = `http://127.0.0.1:${(server.address() as any).port}/`;
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SEND ? 'https://www.googleapis.com/auth/gmail.send openid email' : 'https://www.googleapis.com/auth/gmail.readonly',
    access_type: 'offline', prompt: 'consent', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'});
  console.log(`Opening Google sign-in (${SEND ? 'send-only' : 'read-only'} Gmail access). If no tab opens, paste this into Chrome:\n\n${url}\n\nWaiting for you to approve…`);
  try { execFileSync('open', [url]); } catch { /* the printed link still works */ }
});
