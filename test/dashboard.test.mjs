import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { configFromArgs } from '../lib/config.mjs';
import { createDashboard, listenLocal } from '../lib/http.mjs';
import { snapshot } from '../lib/snapshot.mjs';
import { demoRepositories } from '../lib/demo.mjs';
import { escapeText, filters, localEndpoint, matches, prEndpoint, selectTrees, summarize } from '../public/model.js';

test('CLI roots are explicit, resolved and de-duplicated with safe defaults', () => {
  assert.deepEqual(configFromArgs([], '/sandbox'), {
    roots: ['/sandbox'], depth: 3, port: 4747, demo: false, servers: true, prs: false
  });
  const options = configFromArgs(['--port', '0', '--root', './a', '--root=b', 'a', '--no-servers', '--depth=0'], '/test');
  assert.deepEqual(options.roots, ['/test/a', '/test/b']);
  assert.equal(options.port, 0);
  assert.equal(options.servers, false);
  assert.equal(options.depth, 0);
  assert.equal(configFromArgs(['--prs']).prs, true);
  assert.deepEqual(configFromArgs(['-h']), { help: true });
  for (const args of [['--root='], ['--depth=9'], ['--port', '65536'], ['--port=2.3'],
    ['--port='], ['--host=0.0.0.0'], ['--demo', '--prs'], ['--demo', '/folder']]) {
    assert.throws(() => configFromArgs(args));
  }
});

test('demo is completely independent of real sources and contains useful filter combinations', async () => {
  let calls = 0;
  function unexpected() { calls++; throw Error('Unexpected lookup'); }
  const data = await snapshot(configFromArgs(['--demo']), { git: unexpected, servers: unexpected, prs: unexpected });
  assert.equal(calls, 0);
  assert.deepEqual(data.config.roots, ['~/Code']);
  assert.deepEqual(data.warnings, []);
  assert.deepEqual(summarize(data.repositories), { all: 12, modified: 6, behind: 3, servers: 4 });
  const select = (filter, query = '') => selectTrees(data.repositories, filter, query).flatMap(r => r.worktrees);
  assert.equal(select('all', 'orbit PALETTE :3001').length, 1);
  assert.equal(select('all', 'orbit PALETTE :3001')[0].treeIndex, 1);
  assert.equal(select('behind', 'orbit PALETTE').length, 0);
  assert.equal(select('all', '  main  ').length, 4);
  assert.equal(select('all', 'origin/feat/theme').length, 1);
  assert.equal(select('all', '~/code/relay-bisect').length, 1);
  assert.equal(select('detached').length, 1);
  assert.equal(select('untracked').length, 2);
  assert.equal(select('conflicts').length, 1);
  assert.equal(select('clean').length, 6);
  assert.equal(select('locked').length, 1);
  assert.equal(select('servers').length, 4);
  assert.equal(select('unknown').length, 0);
  assert.equal(new Set(filters.map(([key]) => key)).size, filters.length);
  const unavailable = { changed: null, untracked: null, error: 'Cannot read', servers: [] };
  assert.ok(matches(unavailable, 'errors'));
  assert.ok(!matches(unavailable, 'clean'));
  assert.ok(!matches(unavailable, 'unlinked'));
});

test('optional source failures preserve Git data, redact diagnostics, and respect opt-in', async () => {
  const repo = demoRepositories()[0];
  for (const tree of repo.worktrees) delete tree.servers;
  const git = async () => ({ repositories: [repo], warnings: ['Missing directory'] });
  let serverCalls = 0;
  let prCalls = 0;
  const sources = {
    git,
    servers: async () => { serverCalls++; throw new Error('SENSITIVE'); },
    prs: async () => { prCalls++; throw new Error('SENSITIVE'); }
  };
  const local = await snapshot(configFromArgs(['--no-servers']), sources);
  assert.equal(prCalls, 0);
  assert.equal(serverCalls, 0);
  assert.deepEqual(local.warnings, ['Missing directory']);
  const normal = await snapshot(configFromArgs([]), sources);
  assert.equal(prCalls, 0);
  assert.equal(serverCalls, 1);
  assert.equal(normal.warnings.length, 2);
  const both = await snapshot(configFromArgs(['--prs']), sources);
  assert.equal(prCalls, 1);
  assert.equal(both.warnings.length, 3);
  assert.equal(both.repositories[0].worktrees.length, 4);
  assert.doesNotMatch(JSON.stringify(both), /SENSITIVE/);
});

test('a stale registration never inherits the replacement checkout’s ports', async () => {
  const tree = { path: '/test/reused', error: null };
  const repositories = [
    { name: 'prior', path: '/test/prior', worktrees: [{ ...tree, error: 'Different repository' }] },
    { name: 'current', path: tree.path, worktrees: [tree] }
  ];
  const listener = { path: tree.path, port: 3111, host: '127.0.0.1', process: 'node', pid: 111 };
  const result = await snapshot(configFromArgs([]), {
    git: async () => ({ repositories, warnings: [] }),
    servers: async paths => {
      assert.deepEqual(paths, [tree.path]);
      return { servers: [listener], warnings: [] };
    }
  });
  assert.deepEqual(result.repositories[0].worktrees[0].servers, []);
  assert.deepEqual(result.repositories[1].worktrees[0].servers, [listener]);
});

test('only validated loopback and canonical GitHub links can become actions', () => {
  assert.equal(localEndpoint({ host: '127.0.0.1', port: 3000 }), 'http://127.0.0.1:3000');
  assert.equal(localEndpoint({ host: '::1', port: 8080 }), 'http://[::1]:8080');
  for (const host of ['0.0.0.0', '127.1', '127.0.0.256', '127.0.0.1@evil.invalid', 'localhost', '127.0.00.1']) {
    assert.equal(localEndpoint({ host, port: 80 }), null);
  }
  for (const port of [-1, 0, 65536, 2.5, '3000']) assert.equal(localEndpoint({ host: '::1', port }), null);
  const url = 'https://github.com/owner/repo/pull/123';
  assert.equal(prEndpoint({ url, number: 123 }), url);
  assert.equal(prEndpoint({ url, number: 12 }), null);
  assert.equal(prEndpoint({ url: 'https://github.com/owner/../pull/123', number: 123 }), null);
  assert.equal(prEndpoint({ url: 'javascript:alert(1)', number: 123 }), null);
  assert.equal(escapeText('"><img src=x>&\'\u202e'), '&quot;&gt;&lt;img src=x&gt;&amp;&#39;�');
});

async function fixture(t, load) {
  const server = createDashboard(load);
  const root = await listenLocal(server, 0);
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  assert.equal(server.address().address, '127.0.0.1');
  function get(path = '/api/snapshot', headers = { 'X-Radar-Request': '1' }, method = 'GET') {
    return new Promise((resolve, reject) => {
      const req = request(root + path, { headers, method }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      });
      req.on('error', reject);
      req.end();
    });
  }
  return { server, root, get };
}

test('HTTP serves only bundled public assets, forbids cross-origin access and cannot change scan roots', async t => {
  let scans = 0;
  const { get, root } = await fixture(t, () => { scans++; return { ok: true }; });
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.body, /Worktree Radar/);
  assert.match(page.headers['content-security-policy'], /connect-src 'self'/);
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['access-control-allow-origin'], undefined);
  for (const path of ['/app.js', '/styles.css', '/model.js', '/icons.js', '/radar.svg', '/logo.svg']) {
    assert.equal((await get(path)).status, 200);
  }
  for (const path of ['/api/snapshot?root=/tmp', '/radar.mjs', '/.git/config', '/lib/git.mjs', '/api/delete', '/package.json']) {
    assert.equal((await get(path)).status, 404);
  }
  for (const method of ['POST', 'DELETE', 'OPTIONS', 'PUT', 'PATCH', 'HEAD']) {
    assert.equal((await get('/api/snapshot', {}, method)).status, 405);
  }
  const auth = { 'X-Radar-Request': '1' };
  assert.equal((await get('/api/snapshot', {})).status, 403);
  for (const headers of [{ Host: 'evil.invalid' }, { Origin: 'null' }, { Origin: 'https://evil.invalid' },
    { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) {
    assert.equal((await get('/api/snapshot', { ...auth, ...headers })).status, 403);
  }
  assert.equal(scans, 0);
  const response = await get('/api/snapshot', { ...auth, Origin: root, 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { ok: true });
  assert.equal(scans, 1);
});

test('concurrent refreshes share one scan and new requests retry a failed scan', async t => {
  let calls = 0;
  const pending = Promise.withResolvers();
  const { get, server } = await fixture(t, async () => {
    calls++;
    if (calls === 1) return pending.promise;
    if (calls === 2) throw new Error('PRIVATE_OUTPUT');
    return { version: 3 };
  });
  const received = Promise.withResolvers();
  let requests = 0;
  server.on('request', () => { if (++requests === 3) received.resolve(); });
  const responses = Promise.all([get(), get(), get()]);
  await received.promise;
  assert.equal(calls, 1);
  pending.resolve({ version: 1 });
  for (const response of await responses) assert.deepEqual(JSON.parse(response.body), { version: 1 });
  const failed = await get();
  assert.equal(failed.status, 503);
  assert.doesNotMatch(failed.body, /PRIVATE_OUTPUT/);
  assert.deepEqual(JSON.parse((await get()).body), { version: 3 });
  assert.equal(calls, 3);
});
