import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {paced} from '../../apps/server/src/poll.ts';
import {scanInBrowser} from '../../apps/server/src/forms.ts';
import {inPage, closeCareersBrowser} from '../../apps/server/src/careers-browser.ts';
import {safeFetch} from '../../apps/server/src/fetch.ts';

test('403, 429 and 503 cool down the host across HTTP callers, then expire', async () => {
  for (const status of [403, 429, 503]) {
    let now = Date.now(), calls = 0;
    const url = `https://refusal-${status}.example/jobs`;
    const after = status === 503 ? new Date(now + 7200000).toUTCString() : '7200';
    const first = paced(async () => { calls++; throw new Error(`Source returned HTTP ${status}; retry after ${after}.`); }, {now: () => now});
    const second = paced(async u => { calls++; return {body: '', url: u, status: 200}; }, {now: () => now});
    await assert.rejects(first(url), new RegExp(`HTTP ${status}`));
    await assert.rejects(second(url + '/other'), /retry after 7200/);
    await assert.rejects(safeFetch(url), new RegExp(`HTTP ${status}; retry after`));
    assert.equal(calls, 1, 'another caller cannot retry the refused host');
    await second(`https://other-${status}.example/jobs`);
    now += 7200000;
    await second(url);
    assert.equal(calls, 3, 'another host and the expired cooldown can proceed');
  }
});

test('a refusal on the Apply page stops reading and prevents another browser visit', async () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/favicon.ico') { res.writeHead(404); res.end(); return; }
    hits.push(req.url || '');
    res.writeHead(req.url === '/apply' ? 503 : 200, {'content-type': 'text/html', 'retry-after': '7200'});
    res.end('<a href="/apply">Apply</a>');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const url = `http://localhost:${(server.address() as {port: number}).port}/jobs`;
  try {
    await assert.rejects(scanInBrowser(url), /HTTP 503/);
    await assert.rejects(scanInBrowser(url), /retry after 7\d\d\d/);
    assert.deepEqual(hits, ['/jobs', '/apply']);
  } finally { await new Promise<void>(r => server.close(() => r())); }
});

test('a refused form page is never followed and its cooldown covers browser and HTTP readers', async () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url || '');
    res.writeHead(429, {'content-type': 'text/html', 'retry-after': '7200'});
    res.end('<a href="/apply">Apply</a>');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}/jobs`;
  try {
    await assert.rejects(scanInBrowser(url), /HTTP 429/);
    await assert.rejects(scanInBrowser(url), /retry after 7\d\d\d/);
    await assert.rejects(inPage(url, async () => 'read'), /retry after 7\d\d\d/);
    let calls = 0;
    await assert.rejects(paced(async u => { calls++; return {body: '', url: u, status: 200}; })(url), /retry after 7\d\d\d/);
    assert.equal(calls, 0);
    assert.deepEqual(hits, ['/jobs']);
  } finally { await closeCareersBrowser(); await new Promise<void>(r => server.close(() => r())); }
});
