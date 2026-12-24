// The company's own careers page: an ad whose employer has no board under its name, but is in YC's list with
// its website, is resolved through the board that website uses. A large employer's site comes from Wikidata, and its
// careers host's Workday site is named, never searched. A social link is never taken for the company's site.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {resolveJob} from '../../apps/server/src/resolve.ts';
import {careersSearch, companySites, refreshYc, resetYc, resetWiki, siteName, wikiSite, ycSite, type Browse} from '../../apps/server/src/careers.ts';

test('the board behind a company\'s own site', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'careers-')), db = database(':memory:'), store = new Store(db);
  const pages: Record<string, unknown> = {
    'https://yc-oss.github.io/api/companies/all.json': [{name: 'Lumen Grid', former_names: ['Lumengrid Labs'], website: 'https://lumengrid.example'}, {name: 'NoSite'}],
    'https://lumengrid.example': '<a href="/careers">Careers</a>',
    'https://lumengrid.example/careers': '<script src="https://boards.greenhouse.io/embed/job_board/js?for=lumengrid"></script>',
    'https://boards-api.greenhouse.io/v1/boards/lumengrid/jobs': {jobs: [{id: 77, title: 'Data Engineer', location: {name: 'Austin, TX'}}, {id: 78, title: 'Account Executive', location: {name: 'Austin, TX'}}]},
    'https://wdco.example': '<p>Welcome</p>',
    'https://careers.wdco.example': '<a href="https://wdco.wd5.myworkdayjobs.com/External">Search jobs</a>',
    'https://www.wikidata.org/w/api.php?action=wbsearchentities&search=WD%20Co&language=en&type=item&limit=5&format=json': {search: [{id: 'Q0', label: 'WD Co', description: 'family name'}, {id: 'Q1', label: 'WD Co Corporation', description: 'American defense contractor'}]},
    'https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=Q1&property=P856&format=json': {claims: {P856: [{mainsnak: {datavalue: {value: 'https://wdco.example'}}}]}},
    'https://www.wikidata.org/w/api.php?action=wbsearchentities&search=CSL&language=en&type=item&limit=5&format=json': {search: [{id: 'Q2', label: 'Comma-separated values', description: 'file format'}]},
  };
  const get = async (url: string) => { const v = pages[url.replace(/\/$/, '')]; if (v === undefined) throw new Error('404'); return {body: typeof v === 'string' ? v : JSON.stringify(v), url}; };
  // Only legal endings are dropped when finding a website ("Salt AI" got Salt Security's site).
  assert.equal(siteName('Salt AI'), 'salt ai'); assert.equal(siteName('Salt Security, Inc.'), 'salt security'); assert.equal(siteName('Nessie Labs'), 'nessie labs');
  try {
    resetYc();
    assert.deepEqual(await refreshYc(get, Date.now(), dir), {fresh: true, companies: 2});
    assert.deepEqual(await refreshYc(get, Date.now(), dir), {fresh: false}, 'once a week');
    resetYc(); assert.equal(ycSite('Lumen Grid, Inc.', dir), 'https://lumengrid.example'); assert.equal(ycSite('Lumengrid Labs', dir), 'https://lumengrid.example');
    const noWiki = async () => null;
    assert.deepEqual(await companySites(store, 'Nobody', ['https://www.linkedin.com/company/x', 'https://nobody.example/about'], noWiki), ['https://nobody.example/about'], 'social links are not the site');
    // Wikidata: the first of the top 5 that is the company by name and an organization (a family name and a file format
    // are passed over), cached after.
    resetWiki();
    assert.equal(await wikiSite('WD Co', get, Date.now(), dir, 0), 'https://wdco.example');
    assert.equal(await wikiSite('WD Co', async () => { throw new Error('not asked again'); }, Date.now(), dir, 0), 'https://wdco.example', 'cached');
    assert.equal(await wikiSite('CSL', get, Date.now(), dir, 0), null);

    // An ad on LinkedIn: no board named "lumengrid" answers by name, so the YC site's board is used.
    store.enqueue('import', 'manual', 'ad', {title: 'Data Engineer', company: 'Lumen Grid', location: 'Austin, TX', text: 'Python and SQL.', url: 'https://www.linkedin.com/jobs/view/data-engineer-at-lumen-grid-4447000555'});
    await new Worker(store).run(store.claim('t')!);
    const id = store.jobs()[0].id;
    const r = await resolveJob(store, id, async url => { if (url.includes('boards-api.greenhouse.io/v1/boards/lumengrid') && !url.endsWith('/jobs')) throw new Error('404'); return get(url); });
    assert.deepEqual(r, {found: 'https://job-boards.greenhouse.io/lumengrid/jobs/77', how: "their site's Greenhouse board (lumengrid.example)"});

    // Its careers. host leads to its Workday site: named, never searched.
    const asked: string[] = [];
    const w = await careersSearch(async url => { asked.push(url); return get(url); }, ['https://wdco.example'], {title: 'Data Engineer'}, (_j, list) => list[0] || null);
    assert.equal(w.hit, null); assert.match(w.seen[0], /Workday site wdco\.wd5\.myworkdayjobs\.com\/External \(not searched\)/);
    assert.ok(!asked.some(u => /myworkday/.test(new URL(u).hostname)), 'nothing asked of Workday');

    // P5: careers pages a browser draws. Phenom's own search (MITRE-like), SuccessFactors' (ExxonMobil-like), and a
    // Workday link that only the rendered page shows (GDIT-like). The fetched pages show nothing.
    const opened: string[] = [];
    const b: Browse = {
      page: async url => { opened.push(url); const h = new URL(url).host;
        if (h === 'careers.mitre.example') return {url: 'https://careers.mitre.example/us/en', html: '<div id="ph"></div>', phenom: true};
        if (h === 'jobs.exxon.example') return {url, html: '<script src="https://rmkcdn.successfactors.com/x.js"></script>', phenom: false};
        if (h === 'www.gdit.example' && url.endsWith('/careers')) return {url, html: '<a href="https://gdit.wd5.myworkdayjobs.com/External_Career_Site">Jobs</a>', phenom: false};
        throw new Error('404'); },
      phenom: async url => { opened.push(url); return [{title: 'Data Engineer', location: 'McLean, Virginia, United States', url: 'https://careers.mitre.example/us/en/job/R1/Data-Engineer'}, {title: 'Lead Data Engineer', location: 'McLean', url: 'https://careers.mitre.example/us/en/job/R2/Lead-Data-Engineer'}]; },
      sf: async url => { opened.push(url); return [{title: 'Data Engineer', location: 'Spring, TX, US', url: 'https://jobs.exxon.example/ExxonMobil/job/Spring-Data-Engineer/123/'}]; },
    };
    const exact = (j: {title: string}, list: {title: string; location: string; url: string}[]) => list.find(p => p.title === j.title) || null;
    const nothing = async () => { throw new Error('404'); };
    let c = await careersSearch(nothing, ['https://mitre.example'], {title: 'Data Engineer'}, exact, b);
    assert.deepEqual(c.hit, {title: 'Data Engineer', location: 'McLean, Virginia, United States', url: 'https://careers.mitre.example/us/en/job/R1/Data-Engineer', how: 'their Phenom career site (careers.mitre.example)'});
    assert.ok(opened.includes('https://careers.mitre.example/us/en/search-results?keywords=Data%20Engineer'), 'its own search, with its locale');
    c = await careersSearch(nothing, ['https://exxon.example'], {title: 'Data Engineer'}, exact, b);
    assert.equal(c.hit?.url, 'https://jobs.exxon.example/ExxonMobil/job/Spring-Data-Engineer/123/');
    assert.ok(opened.includes('https://jobs.exxon.example/search/?q=Data%20Engineer'));
    c = await careersSearch(nothing, ['https://www.gdit.example'], {title: 'Data Engineer'}, exact, b);
    assert.equal(c.hit, null); assert.match(c.seen[0], /Workday site .* \(not searched\)/, 'the same for a link only the drawn page shows');
  } finally { resetYc(); resetWiki(); db.close(); }
});
