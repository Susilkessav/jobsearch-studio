// "Use my résumé exactly as it is": your own PDF goes to every job unchanged. It is kept in your folder by its own
// fingerprint, and a job's main.tex is only a note that names it, so approval, linking and sending work as they always do.
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {KB, me, readJson} from './person.ts';

const run = promisify(execFile), sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
export const ownFile = (hash: string) => join(KB, 'own', `${hash}.pdf`);
export type Own = {sha: string; name: string; pages: number};
export const ownResume = (): Own | null => { const o = (readJson('profile.json', {}) as any).resume?.own; return o?.sha && existsSync(ownFile(o.sha)) ? o : null; };

export async function keepOwn(name: string, pdf: Buffer): Promise<Own & {text: string}> {
  const hash = sha(pdf), file = ownFile(hash);
  mkdirSync(join(KB, 'own'), {recursive: true}); writeFileSync(file, pdf, {mode: 0o600});
  const pages = Number(/^Pages:\s+(\d+)/m.exec((await run('pdfinfo', [file], {timeout: 20000})).stdout)?.[1] || 0);
  const text = (await run('pdftotext', ['-layout', file, '-'], {timeout: 20000, maxBuffer: 8e6})).stdout;
  return {sha: hash, name, pages, text};
}

const NOTE = /^% own-resume: ([0-9a-f]{64})\n/;
const note = (hash: string) => `% own-resume: ${hash}\n% This job uses your own PDF exactly as it is. Nothing in this file is sent.\n`
  + '\\documentclass{article}\n\\begin{document}\nThis job uses your own PDF exactly as it is.\n\\end{document}\n';
// Writes a job's draft: the note, a copy of your PDF, and its checks.
export function draftOwn(o: Own, dir: string) {
  writeFileSync(join(dir, 'main.tex'), note(o.sha)); copyFileSync(ownFile(o.sha), join(dir, 'main.pdf'));
  writeFileSync(join(dir, 'checks.json'), JSON.stringify({ok: true, fails: [], warnings: longNote(o.pages), pages: o.pages, pageFill: null, attempts: 1, polish: {tried: 0, accepted: 0, ms: 0, skipped: 'your own PDF'}, ms: 0, bullets: [], must: [], mode: 'truthful'}));
}
const longNote = (pages: number) => pages > ((me().years ?? 0) >= 10 ? 3 : 2) ? [`Your résumé is ${pages} pages long; most employers expect one or two.`] : [];
// The checks for such a job: the copy beside the note is your PDF, byte for byte. null: this is a résumé Studio wrote.
export function checkOwn(texPath: string) {
  const hash = NOTE.exec(readFileSync(texPath, 'utf8'))?.[1]; if (!hash) return null;
  const file = ownFile(hash), good = existsSync(file) && sha(readFileSync(file)) === hash;
  if (good) copyFileSync(file, texPath.replace(/\.tex$/, '.pdf'));
  const o = ownResume(), pages = o?.sha === hash ? o.pages : 1;
  return {ok: good, lint: good, keywordGap: good, ats: good, fails: good ? [] : ['✗ [P-01] Your own PDF is no longer in your folder. Add it again under Setup → Résumé look.'], warnings: longNote(pages), pages, pageFill: 0};
}
