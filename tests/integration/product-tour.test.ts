import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const html = readFileSync('docs/tour/index.html', 'utf8');

test('tour offers six locally bundled videos', () => {
  const clips = [...html.matchAll(/<option value="([a-z-]+)">/g)];
  assert.equal(clips.length, 6);
  for (const [, clip] of clips) assert.ok(statSync('docs/tour/' + clip + '.mp4').size);
});

test('both fictional roles keep evidence, Trial and confirmation separate', () => {
  // Exercise the inline decisions without launching a browser or contacting a service.
  class Element {
    textContent = '';
    children: Element[] = [];
    onclick = () => {};
    replaceChildren(...items: Element[]) { this.children = items; }
    get lastChild() { return this.children.at(-1)!; }
    setAttribute() {}
    focus() {}
    pause() {}
    removeAttribute() {}
    load() {}
  }
  const nodes = Object.fromEntries([...html.matchAll(/id="([a-z]+)"/g)].map(m => [m[1], new Element()]));
  const document = {
    getElementById: (key: string) => nodes[key],
    querySelector: () => new Element(),
    createElement: () => new Element(),
  };
  runInNewContext(html.split('<script>')[1].split('</script>')[0], {document}, {timeout: 1000});
  const choose = (label: string) => {
    const option = nodes.actions.children.find(b => b.textContent === label);
    assert.ok(option, label);
    option.onclick();
  };
  for (const role of ['Data Engineer', 'Analytics Engineer']) {
    assert.equal(nodes.title.textContent, role);
    choose('Review résumé');
    choose('Add “saved 40%”');
    assert.match(nodes.title.textContent, /No support/);
    nodes.back.onclick();
    choose('Keep verified wording');
    choose('Check readiness');
    assert.match(nodes.title.textContent, /question remains/);
    choose('Return to packet');
    choose('Show resolved example');
    choose('Open sample receipt');
    choose('Review later');
    assert.equal(nodes.meta.textContent, 'Pipeline · Submitted');
    choose('Review invitation');
    choose('Confirm interview');
    choose('See practice tips');
    choose('Try another role');
  }
  for (const key of ['today', 'queue', 'mail', 'startup', 'report']) {
    nodes[key].onclick();
    const initial = nodes.detail.textContent;
    nodes.decision.onclick();
    assert.notEqual(nodes.detail.textContent, initial);
    nodes.decision.onclick();
    assert.equal(nodes.detail.textContent, initial);
  }
  choose('Switch role');
  nodes.restart.onclick();
  assert.equal(nodes.title.textContent, 'Data Engineer');
});
