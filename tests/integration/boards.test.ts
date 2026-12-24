// Board finder: a company's Greenhouse, Ashby or Lever board from a job link or its careers page, followed while
// keeping only roles that fit (Flexport's whole board brought 296 jobs, 7 relevant).
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {boardOf, boardOnPage, findBoard, followBoard} from '../../apps/server/src/boards.ts';

test('board links: postings, board pages, the embed script and the API name the board; other links do not', () => {
  assert.deepEqual(boardOf('https://job-boards.greenhouse.io/twitch/jobs/8929545002'), {ats: 'greenhouse', board: 'twitch'});
  assert.deepEqual(boardOf('https://boards.greenhouse.io/embed/job_board?for=Stripe'), {ats: 'greenhouse', board: 'Stripe'});
  assert.deepEqual(boardOf('https://boards-api.greenhouse.io/v1/boards/figma/jobs'), {ats: 'greenhouse', board: 'figma'});
  assert.deepEqual(boardOf('https://jobs.ashbyhq.com/Whoop/0b1c'), {ats: 'ashby', board: 'whoop'});
  assert.deepEqual(boardOf('https://jobs.lever.co/acme'), {ats: 'lever', board: 'acme'});
  for (const x of ['https://boards.greenhouse.io/embed/job_board', 'https://www.linkedin.com/jobs/view/1', 'not a url']) assert.equal(boardOf(x), null, x);
  // One employer's page names one board; an aggregator linking several boards names none.
  assert.deepEqual(boardOnPage('<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script><a href="/about">x</a>', 'https://acme.com/careers'), {ats: 'greenhouse', board: 'acme'});
  assert.equal(boardOnPage('<a href="https://jobs.lever.co/a">A</a><a href="https://jobs.ashbyhq.com/b">B</a>', 'https://list.example/'), null);
});

test('findBoard: the link itself, the page, then its /careers page; null when there is none', async () => {
  const pages: Record<string, string> = {'https://acme.com/': '<a href="/about">About</a>', 'https://acme.com/careers': '<iframe src="https://jobs.ashbyhq.com/acme?embed=js"></iframe>', 'https://none.com/': 'nothing'};
  const fetched: string[] = [];
  const fetcher = async (url: string) => { fetched.push(url); if (!(url in pages)) throw new Error('404'); return {body: pages[url], url}; };
  assert.deepEqual(await findBoard(fetcher, 'https://job-boards.greenhouse.io/twitch/jobs/1'), {ats: 'greenhouse', board: 'twitch', careersUrl: 'https://job-boards.greenhouse.io/twitch/jobs/1'});
  assert.equal(fetched.length, 0, 'a board link needs no fetch');
  assert.deepEqual(await findBoard(fetcher, 'https://acme.com/'), {ats: 'ashby', board: 'acme', careersUrl: 'https://acme.com/careers'});
  assert.equal(await findBoard(fetcher, 'https://none.com/'), null);
});

test('a followed board keeps only roles that fit; an imported board job follows its board', async () => {
  const db = database(':memory:'), store = new Store(db);
  const gh = (id: number, title: string, content = '0-2 years of experience. We provide visa sponsorship.') => ({id, internal_job_id: id + 1000, title, location: {name: 'Chicago, IL, United States'},
    absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`, content, first_published: '2026-11-01T12:00:00Z', updated_at: '2026-11-01T12:00:00Z'});
  const board = [gh(1, 'Data Engineer I'), gh(2, 'Account Executive'), gh(3, 'Senior Staff Software Engineer', '10+ years of experience.'), gh(4, 'Software Engineer, New Grad')];
  const fetcher = async (url: string) => url.includes('/jobs/1') && !url.includes('?') ? {body: JSON.stringify(board[0]), url, status: 200}
    : url.includes('boards-api.greenhouse.io/v1/boards/acme/jobs') ? {body: JSON.stringify({jobs: board, meta: {total: board.length}}), url, status: 200} : {body: '', url, status: 200};
  try {
    // Import one Acme job: its board is followed (relevant roles only) and collected.
    store.enqueue('import', 'manual', 'a1', {url: 'https://job-boards.greenhouse.io/acme/jobs/1'});
    const w = new Worker(store, fetcher as any, {followBoards: true});
    await w.run(store.claim('t')!);
    const src = db.prepare("SELECT config_json FROM sources WHERE source_key='greenhouse:acme'").get() as {config_json: string};
    assert.equal(JSON.parse(src.config_json).relevantOnly, true);
    await w.run(store.claim('t')!);
    assert.deepEqual(store.jobs().map(j => j.title).sort(), ['Data Engineer I', 'Software Engineer, New Grad'], 'no sales role, nothing too senior');
    // Following again changes nothing.
    assert.equal(followBoard(store, 'Acme', {ats: 'greenhouse', board: 'acme', careersUrl: 'https://acme.com/careers'}).added, false);
  } finally { db.close(); }
});
