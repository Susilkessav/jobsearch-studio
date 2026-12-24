// One command: check the local tools the resume pipeline needs, report Ollama, then start the dashboard.
// Resumes compile with Tectonic inside the dashboard (R4).
import {spawnSync} from 'node:child_process';
import {LABEL} from './service.ts';
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const PORT = Number(process.env.PORT || 4328);
const service = process.env.XPC_SERVICE_NAME === LABEL, wait = Number(process.env.STUDIO_WAIT_MS || 15000);

const get = async (url: string) => { try { const r = await fetch(url, {signal: AbortSignal.timeout(2000)}); return r.ok ? await r.json() : null; } catch { return null; } };
const has = (cmd: string) => spawnSync('which', [cmd], {stdio: 'ignore'}).status === 0;

// tectonic compiles (P-01); pdfinfo/pdftotext measure pages, fill and what an ATS parser reads (P, A rules).
const missing = ['tectonic', 'pdfinfo', 'pdftotext'].filter(c => !has(c));
if (missing.length) { console.error(`Missing: ${missing.join(', ')}. Install with: brew install ${missing.includes('tectonic') ? 'tectonic ' : ''}${missing.some(m => m.startsWith('pdf')) ? 'poppler' : ''}`.trim()); process.exit(1); }
console.log('TeX tools: ok (tectonic, poppler)');

const ollama = await get(`${OLLAMA}/api/version`);
// Ollama only polishes drafts; without it drafts are still written and checked.
console.log(ollama ? `Ollama: ok ${ollama.version}` : `Ollama: not reachable at ${OLLAMA} (drafts skip the model polish; start with: brew services start ollama)`);

const health = `http://127.0.0.1:${PORT}/health`;
if (await get(health) !== null) {
  console.log(`Dashboard: already running on http://127.0.0.1:${PORT}`);
  // Started from a terminal: the running copy is enough. Started by the login service: launchd never restarts a clean
  // exit, so the service waits for that copy (say, npm run up in a terminal) to stop and then takes over (Studio
  // was down for hours after the terminal copy stopped). Two missed checks in a row, so one slow answer isn't a stop.
  if (!service) process.exit(0);
  console.log('Login service: will take over when that copy stops');
  while (await get(health) !== null || await get(health) !== null) await new Promise(r => setTimeout(r, wait));
  console.log('Login service: the other copy stopped, starting Studio');
}
await import('../apps/server/src/main.ts');
