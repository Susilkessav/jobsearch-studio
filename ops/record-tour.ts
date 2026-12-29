// Run after npm run build in development. Only the synthetic dashboard is allowed.
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {openMadeUp, NOW, goTo} from './made-up.ts';

// Use a disposable checkout with the fictional test knowledge base, never the owner's facts.
if (process.env.NO_NET !== '1' || process.env.STUDIO_KB !== 'tests/fixtures/kb') {
  throw new Error('Set NO_NET=1 and STUDIO_KB=tests/fixtures/kb.');
}
if (process.env.STUDIO_FULL) throw new Error('Record the public preview with STUDIO_FULL unset.');
const out = mkdtempSync('data/tour-');
const studio = await openMadeUp();
try {
  const browser = (await studio.page()).context().browser()!;
  const job = 'application/' + studio.jobs.ready[0];
  const scenes = [
    ['discovery', 'Today and job discovery', 'today', 'inbox', 'deck'],
    ['resume', 'Fit and résumé review', job + '/fit', job + '/resume', 'applications/resume'],
    ['packet', 'Questions and packet review', 'applications/questions', job + '/answers', job + '/packet'],
    ['pipeline', 'Pipeline by stage', 'applications/submitted',
      'applications/ready', 'applications/interviewing'],
    ['setup', 'Profile and facts', 'setup/profile', 'setup/facts'],
    ['interviews', 'Interview preparation and reports',
     'application/' + studio.jobs.interviewing[0] + '/interview', 'insights'],
  ];
  const links = ['### Dashboard recordings', '', 'Recorded with fictional data in the development dashboard.', ''];
  const size = {width: 1280, height: 900};
  for (const [key, title, ...routes] of scenes) {
    const dir = join(out, key);
    mkdirSync(dir);
    const context = await browser.newContext({
      timezoneId: 'America/New_York', locale: 'en-US', viewport: size,
      recordVideo: {dir, size}, serviceWorkers: 'block',
    });
    await context.route('**/*', route => new URL(route.request().url()).origin === studio.base
      ? route.continue() : route.abort());
    const page = await context.newPage();
    const video = page.video()!;
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    try {
      await page.clock.setFixedTime(NOW);
      for (const [index, address] of routes.entries()) {
        await goTo(page, studio.base, address);
        await page.waitForTimeout(500);
        const content = await page.locator('body').innerText();
        if (address.endsWith('/interview') && !content.includes('Interview  Built from')) throw new Error('Missing interview tab');
        console.log(key, index + 1, await page.locator('.page-title').innerText());
        if (errors.length) throw new Error(errors.join('\n'));
        await page.screenshot({path: join(dir, index + '.png')});
        await page.waitForTimeout(2500);
        await page.mouse.move(820, 540, {steps: 12});
        await page.mouse.wheel(0, 240);
        await page.waitForTimeout(2200);
      }
    } finally {
      await context.close();
    }
    const target = join(out, key + '.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-ss', '0.45', '-i', await video.path(), '-c:v', 'libx264',
      '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', target]);
    execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', target, '-f', 'null', '-']);
    links.push('- [' + title + '](docs/tour/' + key + '.mp4)');
  }
  writeFileSync(join(out, 'recordings.md'), links.join('\n') + '\n');
  console.log('Review these recordings for personal information and correct screens before inclusion:', out);
} finally {
  await studio.close();
}
