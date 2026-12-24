// Save a real application page (page load only: nothing is typed, clicked or submitted) as a HAR fixture,
// so the extension can be tested offline against the real markup and scripts.
// Usage: npm run record-fixture -- <url> <name> [css selector to wait for, default: form]
import {chromium} from 'playwright';
import {mkdirSync} from 'node:fs';

const [url, name, ready = 'form'] = process.argv.slice(2);
if (!url || !/^[\w-]+$/.test(name || '')) throw new Error('Usage: record-fixture <url> <name>');
mkdirSync('tests/fixtures', {recursive: true});
const browser = await chromium.launch();
// Keep the posting's own site (e.g. kula.ai, greenhouse.io); third-party analytics are left out and aborted at replay.
const site = new URL(url).hostname.split('.').slice(-2).join('.').replace(/\./g, '\\.');
const context = await browser.newContext({recordHar: {path: `tests/fixtures/${name}.har`, content: 'embed', urlFilter: new RegExp(site)}});
const page = await context.newPage();
await page.goto(url, {waitUntil: 'networkidle'});
await page.waitForSelector(ready);
await context.close(); await browser.close();
// Drop images (the banner alone is ~18 MB); missing ones are aborted at replay.
const {readFileSync, writeFileSync} = await import('node:fs');
const har = JSON.parse(readFileSync(`tests/fixtures/${name}.har`, 'utf8'));
har.log.entries = har.log.entries.filter((e: any) => !String(e.response.content.mimeType).startsWith('image/'));
writeFileSync(`tests/fixtures/${name}.har`, JSON.stringify(har));
console.log(`Saved tests/fixtures/${name}.har`);
