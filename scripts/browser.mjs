import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, webkit } from 'playwright-core';
import { configFromArgs } from '../lib/config.mjs';
import { createDashboard, listenLocal } from '../lib/http.mjs';
import { snapshot } from '../lib/snapshot.mjs';

const execute = promisify(execFile);
const output = process.env.RADAR_BROWSER === 'webkit' ? 'test-results/webkit' : 'test-results';
const root = await realpath(await mkdtemp(join(tmpdir(), 'worktree-radar-browser-')));
const main = join(root, 'sandbox');
const linked = join(root, 'feature checkout');
const chrome = process.env.CHROME_PATH;
const useWebKit = process.env.RADAR_BROWSER === 'webkit';
const engine = useWebKit ? webkit : chromium;
const launch = useWebKit ? { executablePath: process.env.WEBKIT_PATH } :
  chrome ? { executablePath: chrome } : { channel: 'chrome' };
let browser;
let listener;
let source = () => snapshot(configFromArgs(['--demo']));
const server = createDashboard(() => source());

async function git(...args) {
  await execute('git', ['-c', 'user.name=Radar Browser Test', '-c', 'user.email=radar@example.invalid',
    '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: main,
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }
  });
}

async function makeWorkspace() {
  await mkdir(main);
  await git('init', '-q', '-b', 'main');
  await writeFile(join(main, 'tracked.md'), 'before\n');
  await git('add', 'tracked.md');
  await git('commit', '-qm', 'Baseline for browser tests');
  await git('worktree', 'add', '-q', '-b', 'feat/browser', linked);
  await writeFile(join(linked, 'tracked.md'), 'after\n');
  await writeFile(join(linked, 'untracked.txt'), 'Not included in API data\n');

  // A distinct local fixture process is needed because Radar excludes its own PID.
  listener = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createServer } from 'node:http';
    const app = createServer((req, res) => res.end('Test server'));
    app.listen(0, '127.0.0.1', () => process.send(app.address().port));
    process.on('disconnect', () => app.close());
  `], { cwd: linked, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const [port] = await Promise.race([
    once(listener, 'message'),
    once(listener, 'exit').then(() => { throw new Error('Test listener exited before binding'); })
  ]);
  return port;
}

try {
  await mkdir(output, { recursive: true });
  const url = await listenLocal(server, 0);
  browser = await engine.launch({ ...launch, headless: true, timeout: 120000 });
  console.log('Browser ready · ' + engine.name() + ' ' + browser.version());
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(45000);
  const errors = [];
  const outside = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const destination = new URL(route.request().url());
    if (destination.origin === url) return route.continue();
    outside.push(destination.origin);
    return route.abort();
  });
  const rows = page.locator('.row');
  const filter = page.locator('#filter');
  const query = page.locator('#query');
  const panel = page.locator('#panel');
  const scan = async (trigger = () => page.locator('#refresh').click()) => {
    const done = page.waitForResponse(url + '/api/snapshot', { timeout: 95000 });
    await trigger();
    const response = await done;
    await page.locator('#groups[aria-busy="false"]').waitFor({ state: 'attached', timeout: 95000 });
    return response;
  };
  const screenshot = name => page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled' });
  const checkWidth = async () => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 1, 'Page overflowed at ' + page.viewportSize().width + 'px by ' + overflow);
  };
  await scan(() => page.goto(url));
  assert.equal(await rows.count(), 12);
  assert.equal(await page.locator('.group').count(), 4);
  assert.equal(await page.locator('#mode').textContent(), 'Demo data');
  assert.equal(await page.locator('a.port').count(), 0);
  assert.deepEqual(await page.locator('.metric .value').allTextContents(), ['12', '6', '3', '4']);
  await screenshot('demo');
  for (const [width, height] of [[1440, 930], [1024, 768], [768, 1024], [844, 390], [390, 844], [375, 812], [320, 650]]) {
    await page.setViewportSize({ width, height });
    await checkWidth();
    if (width === 390) await screenshot('mobile');
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  for (const width of [320, 375, 550, 900]) {
    await page.setViewportSize({ width, height: 812 });
    await checkWidth();
    assert.ok(await page.locator('#metrics').evaluate(el =>
      [...el.children].every(item => item.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right + 1)));
    if (width === 375) await screenshot('large-text');
  }
  await page.evaluate(() => { document.documentElement.style.removeProperty('font-size'); });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator('.row-button').nth(1).click();
  await panel.waitFor();
  assert.match(await panel.innerText(), /feat\/command-palette/);
  assert.match(await panel.innerText(), /Untracked\s*2/);
  await screenshot('details');
  await page.keyboard.press('Escape');
  assert.ok(!await panel.isVisible());
  assert.ok(await page.locator('.row-button').nth(1).evaluate(el => el === document.activeElement));
  await page.locator('#preferences').click();
  assert.match(await panel.innerText(), /fictional/);
  await page.locator('#auto').check();
  await page.locator('#close').click();
  await page.locator('#roots').click();
  assert.ok(await page.locator('#auto').isChecked());
  await page.locator('#auto').uncheck();
  await page.keyboard.press('Escape');
  console.log('PASS · layouts, summary counts, demo isolation, details, dialog focus and settings');

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.keyboard.press('/');
  assert.ok(await query.evaluate(el => el === document.activeElement));
  await query.fill('ORBIT palette :3001');
  assert.equal(await rows.count(), 1);
  await filter.selectOption('behind');
  assert.equal(await rows.count(), 0);
  assert.match(await page.locator('.empty').innerText(), /No matching/);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  assert.equal(await rows.count(), 12);
  await page.locator('[data-filter="modified"]').click();
  assert.equal(await rows.count(), 6);
  await page.locator('[data-filter="behind"]').click();
  assert.equal(await rows.count(), 3);
  await page.locator('[data-filter="servers"]').click();
  assert.equal(await rows.count(), 4);
  await page.locator('[data-filter="all"]').click();
  await page.locator('.repo-button').first().click();
  assert.equal(await page.locator('.row:visible').count(), 8);
  await page.locator('#fold').click();
  assert.equal(await page.locator('.row:visible').count(), 0);
  await page.locator('#fold').click();
  assert.equal(await page.locator('.row:visible').count(), 12);
  await filter.selectOption('conflicts');
  assert.equal(await rows.count(), 1);
  await scan();
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /1 conflict/);
  await filter.selectOption('all');
  const demo = source;
  source = async () => {
    const result = await demo();
    result.config.prs = true;
    const tree = result.repositories[0].worktrees[1];
    tree.filteredChanges = true;
    tree.pr = { number: 74, isDraft: true, url: 'https://github.com/example/orbit-web/pull/74' };
    return result;
  };
  await scan();
  await filter.selectOption('pr');
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.locator('a.pr').getAttribute('href'), 'https://github.com/example/orbit-web/pull/74');
  assert.match(await rows.innerText(), /4 changed\*/);
  await rows.locator('.row-button').click();
  assert.match(await panel.innerText(), /extra changes or miss changes/);
  assert.match(await panel.innerText(), /may depend on a filter/);
  assert.match(await panel.innerText(), /inside submodules are excluded/);
  await page.keyboard.press('Escape');
  await filter.selectOption('all');
  source = () => { throw Error('PRIVATE_DIAGNOSTIC'); };
  const failed = await scan();
  assert.equal(failed.status(), 503);
  assert.ok(await page.locator('#problem').isVisible());
  assert.match(await page.locator('#problem').innerText(), /last successful/);
  assert.equal(await rows.count(), 12);
  assert.doesNotMatch(await page.locator('body').innerText(), /PRIVATE_DIAGNOSTIC/);
  source = demo;
  await scan(() => page.getByRole('button', { name: 'Try again' }).click());
  assert.ok(!await page.locator('#problem').isVisible());
  console.log('PASS · filters, keyboard search, folding, stale-state recovery and refresh');

  source = async () => {
    const result = await demo();
    result.repositories = result.repositories.slice(0, 1);
    const repo = result.repositories[0];
    repo.name = '<img src=x onerror=alert(1)>';
    const tree = repo.worktrees[0];
    tree.branch = 'feature/' + 'very-long-name-'.repeat(18) + '<svg/onload=alert(1)>';
    tree.error = 'Unavailable <b>diagnostic</b>';
    tree.pr = { number: 123, url: 'javascript:alert(1)' };
    result.warnings = ['Check <script>input</script>'];
    return result;
  };
  await scan();
  assert.equal(await page.locator('.group img, .group [onload], .group a.pr, #warnings script').count(), 0);
  assert.match(await page.locator('.repo-name').textContent(), /<img/);
  assert.match(await rows.first().innerText(), /Unavailable/);
  await page.setViewportSize({ width: 375, height: 812 });
  await checkWidth();
  await page.locator('.row-button').first().click();
  assert.equal(await panel.locator('b, [onload]').count(), 0);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.keyboard.press('Escape');
  source = () => snapshot(configFromArgs(['--root', join(root, 'missing')]));
  await scan();
  assert.match(await page.locator('#warnings').innerText(), /Cannot access/);
  assert.match(await page.locator('.empty').innerText(), /No worktrees found/);
  await screenshot('missing-root');
  console.log('PASS · literal filenames, invalid links, unavailable rows and missing-root state');


  const port = await makeWorkspace();
  source = () => snapshot(configFromArgs(['--root', main, '--root', linked]));
  await page.setViewportSize({ width: 1280, height: 860 });
  const live = await scan();
  const body = await live.json();
  assert.deepEqual(body.warnings, []);
  assert.equal(body.repositories.length, 1);
  assert.equal(body.repositories[0].worktrees.length, 2);
  assert.doesNotMatch(JSON.stringify(body), /untracked\.txt|tracked\.md|Not included/);
  assert.equal(await page.locator('#mode').textContent(), 'Local only');
  assert.equal(await rows.count(), 2);
  const linkedRow = rows.filter({ hasText: 'feat/browser' });
  const mainRow = rows.filter({ hasText: 'main' });
  assert.match(await linkedRow.innerText(), /1 changed/);
  assert.match(await linkedRow.innerText(), /\+1 new/);
  assert.match(await mainRow.innerText(), /Clean/);
  assert.equal(await mainRow.locator('a.port').count(), 0);
  assert.equal(await linkedRow.locator('a.port').getAttribute('href'), 'http://127.0.0.1:' + port);
  await linkedRow.locator('.row-button').click();
  assert.match(await panel.innerText(), /feature checkout/);
  assert.match(await panel.innerText(), /PID /);
  await page.keyboard.press('Escape');
  await writeFile(join(main, 'local-only.txt'), 'private');
  await scan(() => page.keyboard.press('r'));
  assert.match(await mainRow.innerText(), /1 untracked/);
  await query.fill(':' + port);
  assert.equal(await rows.count(), 1);
  await query.press('Escape');
  assert.equal(await rows.count(), 2);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log('PASS · real Git worktree, live TCP listener, refreshed file changes, no off-origin activity');
  console.log('Screenshots · ' + output + '/demo.png, mobile.png, details.png, missing-root.png');
} finally {
  if (listener?.connected) {
    const exited = once(listener, 'exit');
    listener.disconnect();
    await exited;
  }
  if (browser) await browser.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
