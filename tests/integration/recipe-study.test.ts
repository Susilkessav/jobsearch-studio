// Recipe study mode: a proposal is stored apart, never used; only a valid one can be approved into the recipe book.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {recipeStudy, outline} from '../../apps/server/src/recipe-study.ts';
import {loadRecipes} from '../../apps/server/src/recipes.ts';

const PAGE = `<h2>Experience</h2><div role="group" aria-label="Work Experience"><button>Add</button><label for="job-0--title">Job Title</label><input id="job-0--title"><label for="job-0--company">Company</label><input id="job-0--company"></div><button>Save and Continue</button><input type="hidden" id="csrf" value="x">`;
const good = {id: 'acme/experience', version: 1, system: 'acme', match: {host: 'acme\\.example$'}, stopBefore: 'Save and Continue',
  blocks: [{forEach: 'work', as: 'w', do: [{op: 'press', target: {section: 'Work Experience'}, button: '^Add$', purpose: 'add', expect: {more: {idContains: '--title'}}, say: 'Add'},
    {op: 'text', target: {idContains: '--title', entry: 'last'}, value: '$w.title', say: 'Job Title'}, {op: 'text', target: {idContains: '--company', entry: 'last'}, value: '$w.company', say: 'Company'}]}]};

test('Study a saved layout: proposals are kept apart; only a valid one is approved into the book, never over an existing one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'study-')), book = join(root, 'book');
  mkdirSync(join(root, 'data', 'snapshots'), {recursive: true}); cpSync('extension/recipes', book, {recursive: true});
  writeFileSync(join(root, 'data', 'snapshots', 'acme.example-2026-11-10T00-00-00-000Z.html'), PAGE);
  let reply: any = good; const prompts: string[] = [];
  const app = Fastify(); recipeStudy(app, {root, recipeDir: book, ask: async p => { prompts.push(p); return reply; }});
  const study = () => app.inject({method: 'POST', url: '/api/v1/recipes/study', payload: {snapshot: 'acme.example-2026-11-10T00-00-00-000Z.html'}}).then(r => r.json());
  const before = loadRecipes(book).length;
  try {
    assert.match(outline(PAGE), /group "Work Experience"\nbutton "Add"\nfield input id="job-0--title" label="Job Title"/);
    assert.ok(!outline(PAGE).includes('csrf'), 'hidden fields are not shown to the model');
    let d = await study(); assert.deepEqual(d.problems, []);
    assert.match(prompts[0], /PAGE OUTLINE/); assert.equal(loadRecipes(book).length, before, 'a proposal is not in the book');
    // A bad proposal: literal text and a Submit press.
    reply = {...good, id: 'acme/bad', blocks: [{op: 'text', target: {idContains: 'x'}, value: 'Jane Doe'}, {op: 'press', target: {label: 'Submit'}, button: '^Submit$', purpose: 'add'}]};
    const bad = await study(); assert.ok(bad.problems.length >= 2, JSON.stringify(bad.problems));
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/recipes/proposals/${bad.file}/approve`, payload: {}})).statusCode, 422);
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/recipes/proposals/${d.file}/approve`, payload: {}})).statusCode, 200);
    assert.ok(loadRecipes(book).some(r => r.id === 'acme/experience'), 'approved: in the book');
    reply = good; d = await study();
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/recipes/proposals/${d.file}/approve`, payload: {}})).statusCode, 409, 'never over an existing recipe');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/recipes/proposals/..%2F..%2Fetc/approve', payload: {}})).statusCode, 404);
    await app.inject({method: 'POST', url: `/api/v1/recipes/proposals/${bad.file}/reject`, payload: {}});
    assert.equal(readdirSync(join(root, 'data', 'recipe-proposals')).length, 1);
    assert.ok(!existsSync(join('extension', 'recipes', 'acme-experience.json')), "the real recipe book wasn't touched");
  } finally { await app.close(); rmSync(root, {recursive: true, force: true}); }
});
