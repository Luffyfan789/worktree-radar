// Independent keyboard and interaction checks. All snapshots are synthetic.
// Clipboard writes are mocked, and the browser fulfills the fake port itself.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { engine, launchBrowser } from './browser-runtime.mjs';
import { configFromArgs } from '../lib/config.mjs';
import { createDashboard, listenLocal } from '../lib/http.mjs';
import { snapshot } from '../lib/snapshot.mjs';

const demo = await snapshot(configFromArgs(['--demo']));
const single = structuredClone(demo);
single.config.demo = false;
single.repositories.length = 1;
single.repositories[0].worktrees.length = 1;
const checkout = single.repositories[0].worktrees[0];
Object.assign(checkout, { upstream: null, ahead: null, behind: null });
checkout.servers[0].port = 52189;
const listener = 'http://127.0.0.1:52189/';
const output = 'test-results/keyboard-' + engine.name();
const failures = [];
const errors = [];
const visits = [];
let source;
let scans = 0;
let browser;
const server = createDashboard(async () => {
  scans++;
  return source();
});

try {
  await mkdir(output, { recursive: true });
  const origin = await listenLocal(server, 0);
  browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: 568, height: 726 }, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  context.setDefaultTimeout(30000);
  await context.route('**/*', route => {
    const url = route.request().url();
    if (new URL(url).origin === origin) return route.continue();
    if (url === listener) {
      visits.push(url);
      return route.fulfill({ contentType: 'text/plain', body: 'Keyboard QA listener' });
    }
    errors.push('Unexpected request outside the dashboard');
    return route.abort();
  });
  await context.addInitScript(() => {
    window.testClipboard = { writes: [], denied: false };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        async writeText(value) {
          if (window.testClipboard.denied) throw new Error('Mock clipboard denied');
          window.testClipboard.writes.push(value);
        },
      },
    });
  });

  // An independent page per scenario keeps keyboard focus, filters, and
  // settings from previous checks from hiding a failure in a later check.
  async function check(name, fixture, run) {
    source = () => structuredClone(fixture);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(name + ' · ' + error.message));
    const row = page.locator('.row-button:visible');
    const query = page.locator('#query');
    const panel = page.locator('#panel');
    const filter = page.locator('#filter');
    const key = stroke => page.keyboard.press(stroke);
    const idle = () => page.locator('#groups[aria-busy="false"]').waitFor({ state: 'attached' });
    const focused = async locator => {
      const result = await locator.evaluate(el => ({
        match: document.activeElement === el,
        actual: document.activeElement.outerHTML.slice(0, 150),
        expected: el.outerHTML.slice(0, 150),
      }));
      assert.ok(result.match, 'Expected focus ' + result.expected + ' but got ' + result.actual);
    };
    const close = async opener => {
      // Browsers hide the native dialog before dispatching its asynchronous
      // close event. The old opener may have been replaced by a refresh.
      await panel.evaluate(el => {
        window.testPanelClosed = false;
        el.addEventListener('close', () => { window.testPanelClosed = true; }, { once: true });
      });
      await key('Escape');
      await panel.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => window.testPanelClosed);
      await focused(opener);
    };
    const refresh = async (trigger = () => key('r'), status = 200) => {
      const [response] = await Promise.all([page.waitForResponse(origin + '/api/snapshot'), trigger()]);
      await idle();
      assert.equal(response.status(), status);
    };
    const shot = label => page.screenshot({ path: output + '/' + label + '.png', animations: 'disabled' });
    try {
      await refresh(() => page.goto(origin));
      await run({ page, row, query, filter, panel, key, idle, focused, close, refresh, shot });
      console.log('PASS · ' + name);
    } catch (error) {
      console.error('FAIL · ' + name + ' · ' + error.stack);
      failures.push(name);
      await shot('failure-' + failures.length).catch(() => {});
    } finally {
      await page.close();
    }
  }

  console.log('Keyboard QA · ' + engine.name() + ' ' + browser.version());
  await check('row navigation, wraparound, dialog, help and focus return', demo,
    async ({ page, row, panel, key, focused, close, shot }) => {
      assert.equal(await row.count(), 12);
      assert.equal(await page.locator('a.port').count(), 0);
      await key('j');
      await focused(row.first());
      await key('k');
      await focused(row.last());
      assert.match(await row.last().textContent(), /Detached HEAD/);
      assert.ok(await row.last().evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1));
      await key('j');
      await key('j');
      await focused(row.nth(1));
      await key('Enter');
      await panel.waitFor();
      await focused(page.locator('#close'));
      assert.match(await panel.innerText(), /feat\/command-palette/);
      const before = scans;
      for (const shortcut of ['j', 'k', 'r', '/', '?']) await key(shortcut);
      assert.equal(scans, before);
      await focused(page.locator('#close'));
      await shot('details');
      await close(row.nth(1));
      await key('?');
      await panel.waitFor();
      assert.match(await panel.innerText(), /Next or previous worktree/);
      await close(row.nth(1));
      await key('Space');
      await panel.waitFor();
      await close(row.nth(1));
    });

  await check('search typing, escaped search, filters, collapse, visible rows and clear', demo,
    async ({ page, row, filter, query, panel, key, focused }) => {
      await key('/');
      await focused(query);
      const before = scans;
      await page.keyboard.type('jkr/?');
      assert.equal(await query.inputValue(), 'jkr/?');
      assert.equal(await row.count(), 0);
      assert.equal(await panel.isVisible(), false);
      assert.equal(scans, before);
      await key('Escape');
      assert.equal(await query.inputValue(), '');
      assert.equal(await row.count(), 12);
      await page.locator('.repo-button').first().press('Enter');
      assert.equal(await row.count(), 8);
      await key('j');
      await focused(row.first());
      assert.match(await row.first().getAttribute('aria-label'), /atlas-api/);
      // Compact layouts use the repository headings for folding. The
      // global control becomes available in the wider toolbar.
      await page.setViewportSize({ width: 800, height: 726 });
      await page.locator('#fold').waitFor();
      await page.locator('#fold').press('Space');
      assert.equal(await row.count(), 0);
      await key('k');
      await focused(page.locator('#fold'));
      await page.locator('#fold').press('Space');
      assert.equal(await row.count(), 12);
      await page.setViewportSize({ width: 568, height: 726 });
      await key('/');
      await page.keyboard.type('ORBIt palette :3001');
      assert.equal(await row.count(), 1);
      await filter.selectOption('behind');
      assert.equal(await row.count(), 0);
      await page.locator('.empty [data-clear]').press('Enter');
      await focused(query);
      assert.equal(await row.count(), 12);
      await page.locator('[data-filter="servers"]').press('Enter');
      assert.equal(await row.count(), 4);
      await key('j');
      await focused(row.first());
      await key('k');
      await focused(row.last());
      assert.match(await row.last().getAttribute('aria-label'), /prism-ui/);
      await page.locator('[data-filter="servers"]').press('Space');
      assert.equal(await row.count(), 12);
    });

  await check('settings, automatic refresh preference and help controls', demo,
    async ({ page, panel, key, close, focused }) => {
      const settings = page.locator('#preferences');
      const roots = page.locator('#roots');
      const shortcuts = page.locator('#shortcuts');
      await settings.press('Enter');
      await panel.waitFor();
      assert.match(await panel.innerText(), /fictional/);
      await focused(page.locator('#close'));
      await page.locator('#auto').press('Space');
      assert.equal(await page.locator('#auto').isChecked(), true);
      await close(settings);
      await roots.press('Space');
      await panel.waitFor();
      assert.equal(await page.locator('#auto').isChecked(), true);
      await page.locator('#auto').press('Space');
      await close(roots);
      await shortcuts.press('Enter');
      await panel.waitFor();
      assert.match(await panel.innerText(), /Keyboard shortcuts/);
      await key('Enter');
      await panel.waitFor({ state: 'hidden' });
      await focused(shortcuts);
    });

  await check('refresh by path after reordering, stale scan recovery and vanished checkout', demo,
    async ({ page, row, query, key, focused, refresh }) => {
      await page.locator('[data-filter="modified"]').press('Enter');
      await key('j');
      await focused(row.first());
      const reordered = structuredClone(demo);
      reordered.repositories.reverse();
      source = () => reordered;
      await refresh();
      assert.equal(await row.count(), 6);
      await focused(row.filter({ hasText: 'feat/command-palette' }));
      source = () => { throw new Error('PRIVATE_FAILURE'); };
      await refresh(undefined, 503);
      assert.match(await page.locator('#problem').innerText(), /last successful/);
      assert.doesNotMatch(await page.locator('body').innerText(), /PRIVATE_FAILURE/);
      assert.equal(await row.count(), 6);
      reordered.repositories.at(-1).worktrees.splice(1, 1);
      source = () => reordered;
      await refresh();
      assert.equal(await page.locator('#problem').isVisible(), false);
      assert.equal(await row.count(), 5);
      await focused(query);
    });

  await check('a slow refresh respects a subsequent keyboard search', demo,
    async ({ page, query, key, idle, focused }) => {
      const hold = Promise.withResolvers();
      source = () => hold.promise;
      try {
        await key('j');
        await key('r');
        await page.locator('#groups[aria-busy="true"]').waitFor({ state: 'attached' });
        await key('/');
        await page.keyboard.type('main');
        await focused(query);
      } finally {
        hold.resolve(demo);
      }
      await idle();
      await focused(query);
      await page.keyboard.type(' orbit');
      assert.equal(await query.inputValue(), 'main orbit');
    });

  await check('refresh preserves the focused action on a single checkout', single,
    async ({ page, refresh }) => {
      const changed = [];
      const actions = ['[data-copy="path"]', '[data-copy="head"]', 'a.port', '.inspect'];
      for (const selector of actions) {
        const control = page.locator('.row.single ' + selector);
        await control.focus();
        await refresh();
        if (!await control.evaluate(el => el === document.activeElement)) changed.push(selector);
      }
      assert.deepEqual(changed, [], 'Focus moved away from ' + changed.join(', '));
    });

  await check('closing a dialog after a pending refresh returns to its checkout', demo,
    async ({ page, row, panel, key, idle, close }) => {
      const hold = Promise.withResolvers();
      source = () => hold.promise;
      try {
        await key('j');
        await key('j');
        await key('r');
        await page.locator('#groups[aria-busy="true"]').waitFor({ state: 'attached' });
        await key('Enter');
        await panel.waitFor();
        assert.match(await panel.innerText(), /feat\/command-palette/);
      } finally {
        hold.resolve(demo);
      }
      await idle();
      await close(row.nth(1));
    });

  await check('single checkout, direct copy, denied clipboard and details', single,
    async ({ page, row, panel, key, focused, close, shot }) => {
      assert.equal(await row.count(), 1);
      assert.equal(await page.locator('#metrics').isVisible(), false);
      assert.equal(await page.locator('#fold').isVisible(), false);
      const solo = page.locator('.row.single');
      assert.match(await solo.innerText(), /No upstream/);
      assert.match(await solo.innerText(), /1 local server/i);
      await shot('single');
      await key('k');
      await focused(row.first());
      await key('j');
      await focused(row.first());
      const path = solo.locator('[data-copy="path"]');
      const head = solo.locator('[data-copy="head"]');
      await path.press('Space');
      await head.press('Enter');
      assert.equal(await panel.isVisible(), false);
      assert.deepEqual(await page.evaluate(() => window.testClipboard.writes), [checkout.path, checkout.head]);
      const details = solo.locator('.inspect');
      await details.press('Enter');
      await panel.waitFor();
      await panel.locator('[data-copy="head"]').press('Enter');
      await panel.locator('[data-copy="path"]').press('Space');
      assert.deepEqual(await page.evaluate(() => window.testClipboard.writes.slice(-2)), [checkout.head, checkout.path]);
      await close(details);
      await page.evaluate(() => { window.testClipboard.denied = true; });
      await head.press('Enter');
      await panel.waitFor();
      assert.match(await panel.locator('#copy-hint').innerText(), /Selection ready/);
      assert.equal(await page.evaluate(() => window.getSelection().toString()), checkout.head);
      await shot('clipboard-denied');
      await close(head);
    });

  await check('filtered result copies the original checkout path', demo, async ({ page, query }) => {
    await query.fill('ORBIT :3001');
    const path = page.locator('.row [data-copy="path"]');
    assert.equal(await path.count(), 1);
    await path.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.testClipboard.writes), [demo.repositories[0].worktrees[1].path]);
    assert.equal(await page.locator('#panel').isVisible(), false);
  });

  await check('repeated copy restores the original button tooltip', single, async ({ page }) => {
    const button = page.locator('.row [data-copy="path"]');
    const title = await button.getAttribute('title');
    await button.press('Enter');
    await button.press('Enter');
    assert.equal(await button.getAttribute('title'), 'Copied');
    await page.waitForFunction(() => document.querySelector('.row [data-copy="path"]').title !== 'Copied',
      undefined, { timeout: 3200 }).catch(() => {});
    assert.equal(await button.getAttribute('title'), title);
  });

  await check('port activation from sheet and dialog is deliberate, isolated and independent', single,
    async ({ page, row, panel, close }) => {
      assert.deepEqual(visits, []);
      async function activate(link) {
        assert.equal(await link.getAttribute('href'), listener.slice(0, -1));
        assert.equal(await link.getAttribute('target'), '_blank');
        const [popup] = await Promise.all([context.waitForEvent('page'), link.press('Enter')]);
        try {
          await popup.waitForURL(listener);
          assert.equal(await popup.locator('body').innerText(), 'Keyboard QA listener');
          assert.ok(await popup.evaluate(() => !window.opener && !document.referrer));
        } finally {
          await popup.close();
        }
      }
      await activate(page.locator('.row a.port'));
      assert.equal(await panel.isVisible(), false);
      await row.first().press('Enter');
      await panel.waitFor();
      await activate(panel.locator('a.port'));
      assert.equal(await panel.isVisible(), true);
      await close(row.first());
      assert.deepEqual(visits, [listener, listener]);
    });
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
  console.log('PASS · all keyboard scenarios, no browser errors or unexpected network requests');
} finally {
  if (browser) await browser.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
}
