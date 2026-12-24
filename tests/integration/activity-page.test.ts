// One place for what Studio is doing (dashboard plan phase 3): task links open Activity, which holds running
// work, failed imports, background work and recent changes; Settings → System no longer repeats them; the sidebar
// shows one chip, not a list.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {taskHref} from '../../apps/web/src/tasks.tsx';

test('Activity: task links open it; it gathers the status lists; Settings and the sidebar no longer carry them', () => {
  assert.equal(taskHref('a b'), '#activity/a%20b');
  const main = readFileSync('apps/web/src/main.tsx', 'utf8');
  const page = /view==='activity'\?(<Columns>.*?<\/Columns>):/.exec(main)?.[1] || '';
  for (const part of ['<ActivityNow/>', '<FailedImports', '<Tasks ', '<Activity/>']) assert.ok(page.includes(part), `Activity shows ${part}`);
  const settings = main.slice(main.indexOf("view==='settings'?"), main.indexOf("view==='settings'?") + 400);
  assert.ok(!settings.includes('<FailedImports') && !settings.includes('<Tasks '), 'Settings → System no longer lists them');
  assert.match(main, /<div className="local-status"><WorkingChip\/><\/div>/, 'the sidebar shows the chip only');
});
