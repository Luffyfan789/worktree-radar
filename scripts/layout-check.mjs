// Run with node scripts/layout-check.mjs. Uses only synthetic snapshots, even
// when checking live-mode links. The browser fulfills both listener requests.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { launchBrowser } from './browser-runtime.mjs';
import { configFromArgs } from '../lib/config.mjs';
import { createDashboard, listenLocal } from '../lib/http.mjs';
import { snapshot } from '../lib/snapshot.mjs';

const demo = await snapshot(configFromArgs(['--demo']));
const one = structuredClone(demo);
one.repositories.length = 1;
one.config.demo = false;
const repo = one.repositories[0];
repo.worktrees.length = 1;
Object.assign(repo.worktrees[0], { servers: [], upstream: null, ahead: null, behind: null });
const mixed = structuredClone(demo);
mixed.config.demo = false;
mixed.repositories.length = 1;
const project = mixed.repositories[0];
project.name = 'workspace-' + 'longrepository'.repeat(8);
project.path = '/Users/demo/Code/' + project.name;
project.label = '~/Code/' + project.name;
const [main, changed, unavailable] = project.worktrees;
Object.assign(main, { path: project.path, label: project.label, branch: 'feature/' + 'longbranch'.repeat(12),
  upstream: 'origin/pending', ahead: null, behind: null, locked: true, servers: [] });
Object.assign(changed, { changed: 124, unstaged: 123, untracked: 56, ahead: 35, behind: 119,
  servers: [
    { host: '127.0.0.2', port: 52147, process: 'node', pid: 4221 },
    { host: '::1', port: 52148, process: 'vite', pid: 4222 },
  ] });
Object.assign(unavailable, { error: 'Cannot read the checkout.', upstream: null,
  changed: null, staged: null, unstaged: null, untracked: null, conflicts: null, ahead: null, behind: null });
const detached = demo.repositories.at(-1).worktrees.at(-1);
project.worktrees.push(detached, { ...unavailable, branch: 'old-checkout', path: '/missing',
  label: '/missing', prunable: true, error: 'Stale worktree registration.' });
const listeners = ['http://127.0.0.2:52147/', 'http://[::1]:52148/'];
const singleActive = structuredClone(mixed);
singleActive.config.roots = [project.label];
singleActive.repositories[0].worktrees = [{ ...changed, primary: true,
  path: main.path, label: main.label, branch: main.branch, upstream: 'origin/' + main.branch }];
const singleMissing = structuredClone(one);
singleMissing.config.servers = false;
singleMissing.repositories[0].worktrees = [{ ...unavailable, primary: true, head: null }];

let fixture = demo;
const server = createDashboard(() => fixture);
const issues = [];
const requests = [];
let browser;
try {
  await mkdir('test-results', { recursive: true });
  const output = await mkdtemp('test-results/layout-');
  console.log('QA screenshots · ' + output);
  const origin = await listenLocal(server, 0);
  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 568, height: 726 },
    serviceWorkers: 'block', reducedMotion: 'reduce' });
  context.setDefaultTimeout(30000);
  await context.route('**/*', route => {
    const url = route.request().url();
    if (new URL(url).origin === origin) return route.continue();
    if (listeners.includes(url)) {
      requests.push(url);
      return route.fulfill({ contentType: 'text/plain', body: 'Test listener' });
    }
    issues.push('Unexpected request outside the dashboard');
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => issues.push(error.message));
  const rows = page.locator('.row');
  const query = page.locator('#query');
  const panel = page.locator('#panel');
  const shot = name => page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled' });
  async function load(data) {
    fixture = data;
    const [response] = await Promise.all([
      page.waitForResponse(origin + '/api/snapshot'),
      page.url() === 'about:blank' ? page.goto(origin) : page.locator('#refresh').click(),
    ]);
    assert.equal(response.status(), 200);
    await page.locator('#groups[aria-busy="false"]').waitFor();
    assert.equal(await page.locator('.group').count(), data.repositories.length);
    assert.equal(await rows.count(), data.repositories.flatMap(repo => repo.worktrees).length);
  }

  // Check inner containers too. A clipped group can hide horizontal overflow
  // from the usual document.scrollWidth assertion. Names may use ellipses.
  async function layout(name, width, height, takeShot = false) {
    await page.setViewportSize({ width, height });
    const result = await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo(0, 0);
      const errors = new Set();
      const excess = document.documentElement.scrollWidth - innerWidth;
      if (excess > 1) errors.add('page overflows by ' + excess + 'px');
      const panel = document.querySelector('#panel[open]');
      const selectors = panel ? '#panel, #panel .port' :
        '#refresh, #query, #groups, .group, .row, .row-button, .row .port';
      for (const el of document.querySelectorAll(selectors)) {
        const rect = el.getBoundingClientRect();
        const id = el.id || el.classList[0];
        if (rect.width < 1 || rect.left < -1 || rect.right > innerWidth + 1) errors.add(id + ' outside viewport');
        if (!el.matches('input, .row-button') && el.clientWidth && el.scrollWidth > el.clientWidth + 1) {
          errors.add(id + ' clips by ' + (el.scrollWidth - el.clientWidth) + 'px');
        }
        if (el.matches('.row-button') && rect.width < 22) errors.add('branch label collapsed');
        // The tree guide can cross a label without increasing scrollWidth.
        if (el.matches('.row')) {
          const guide = getComputedStyle(el, '::before');
          if (guide.content === 'none' || guide.display === 'none') continue;
          const x = rect.left + parseFloat(guide.left) + parseFloat(guide.width) / 2;
          const top = rect.top + parseFloat(guide.top);
          const bottom = top + parseFloat(guide.height);
          for (const item of el.querySelectorAll('span, svg, button')) {
            const b = item.getBoundingClientRect();
            if (b.width > 2 && b.left <= x && b.right >= x && b.bottom > top && b.top < bottom) {
              errors.add('tree guide crosses row content');
            }
          }
        }
      }
      const bottom = Math.ceil(document.querySelector('.row').getBoundingClientRect().bottom);
      const branch = Math.ceil(document.querySelector('.row-button').getBoundingClientRect().bottom);
      return { errors: [...errors], bottom, branch };
    });
    const label = name + '-' + width;
    issues.push(...result.errors.map(error => label + ' · ' + error));
    if (width === 568 && (name === 'demo' || name === 'single')) {
      console.log(label + ' · first worktree ends at ' + result.bottom + 'px of ' + height + 'px');
      if (result.branch > height || (name === 'demo' && result.bottom > height)) {
        issues.push(label + ' · first worktree below fold');
      }
    }
    if (takeShot) await shot(label);
  }

  const sizes = [[568, 726], [320, 650], [390, 844], [768, 1024], [1024, 768], [1440, 930]];
  await load(demo);
  assert.equal(await page.locator('a.port').count(), 0);
  for (const [w, h] of sizes) await layout('demo', w, h, true);
  await load(one);
  await layout('single', 568, 726, true);
  assert.match(await rows.innerText(), /clean/i);
  assert.equal(await rows.locator('.port').count(), 0);
  await rows.locator('.row-button').press('Enter');
  await panel.waitFor();
  assert.match(await panel.innerText(), /no matching listeners/i);
  await page.keyboard.press('Escape');
  assert.ok(await rows.locator('.row-button').evaluate(el => el === document.activeElement));

  await load(singleMissing);
  await layout('unavailable', 568, 726, true);
  assert.match(await rows.innerText(), /Cannot read the checkout/);
  assert.doesNotMatch(await rows.innerText(), /clean|in sync|null staged|0 local servers/i);

  await load(mixed);
  for (const [w, h] of sizes) await layout('mixed', w, h, w === 320 || w === 568 || w === 1024);
  assert.match(await rows.first().innerText(), /unknown/i);
  assert.match(await rows.nth(1).innerText(), /124 changed/i);
  assert.match(await rows.nth(1).innerText(), /56 new/i);
  assert.match(await rows.nth(2).innerText(), /unavailable/i);
  assert.doesNotMatch(await rows.nth(2).innerText(), /clean|in sync/i);
  assert.match(await rows.nth(3).innerText(), /no upstream/i);
  assert.match(await rows.nth(4).innerText(), /detached/i);
  assert.match(await rows.last().innerText(), /stale/i);
  // Reflow equivalents for 150% zoom at 568px and 200% zoom at 1024px.
  await layout('reflow', 379, 484);
  await layout('reflow', 512, 384);
  await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
  await layout('text-150', 568, 726, true);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await layout('text-200', 320, 650, true);
  await layout('text-200', 568, 726, true);
  await layout('text-200', 390, 844);
  await layout('text-200', 721, 900, true);
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await rows.first().locator('.row-button').click();
  await panel.waitFor();
  const details = await panel.innerText();
  assert.ok(details.includes(main.branch) && details.includes(main.path), 'Full branch and path must be available');
  await layout('long-details', 320, 650, true);
  await layout('long-details', 568, 726, true);
  await page.keyboard.press('Escape');

  await query.fill(':52148');
  assert.equal(await rows.count(), 1);
  assert.deepEqual(requests, [], 'Listeners must never be probed during rendering or search');
  async function openListener(link, expected) {
    assert.equal(new URL(await link.getAttribute('href')).href, expected);
    const [popup] = await Promise.all([context.waitForEvent('page'), link.click()]);
    await popup.waitForURL(expected);
    assert.equal(await popup.locator('body').innerText(), 'Test listener');
    assert.ok(await popup.evaluate(() => !window.opener && !document.referrer));
    await popup.close();
  }
  await openListener(rows.locator('a.port'), listeners[0]);
  assert.ok(!await panel.isVisible());
  await rows.locator('.row-button').click();
  await panel.waitFor();
  assert.equal(await panel.locator('a.port').count(), 2);
  assert.match(await panel.innerText(), /PID 4222/);
  await openListener(panel.locator('a.port').last(), listeners[1]);
  assert.ok(await panel.isVisible());
  await shot('listener-details-568');
  await page.keyboard.press('Escape');
  await query.press('Escape');
  assert.equal(await rows.count(), project.worktrees.length);
  await load(singleActive);
  for (const [w, h] of sizes) await layout('single-live', w, h, w === 568 || w === 320 || w === 1440);
  assert.equal(await rows.locator('a.port').count(), 2);
  assert.match(await rows.innerText(), /56 untracked/);
  await openListener(rows.locator('a.port').last(), listeners[1]);
  assert.deepEqual(requests, [...listeners, listeners[1]]);
  assert.deepEqual(issues, []);
  console.log('PASS · six viewport sizes, zoom reflow, enlarged text, long labels, mixed states, isolated IPv4 and IPv6 links');
} finally {
  if (browser) await browser.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
}
