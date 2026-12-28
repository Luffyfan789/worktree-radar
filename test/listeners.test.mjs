import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { detectServers } from '../lib/listeners.mjs';

const group = (...fields) => fields.join('\0') + '\0\n';
const owner = (pid, name = 'node') => group('p' + pid, 'c' + name);
const socket = (name, family = 'IPv4') => group('f10', 't' + family, 'n' + name);
const cwd = (pid, path, name) => owner(pid, name) + group('fcwd', 'n' + path);
const roots = ['/example/app', '/example/app/web server'];

function simulated(sockets, directories = '') {
  const calls = [];
  const run = async args => {
    calls.push(args);
    return { stdout: args.includes('-d') ? directories : sockets, stderr: '' };
  };
  return { run, calls, excludePid: 100 };
}

test('chooses the nearest parent, respects folder boundaries and scopes lsof to candidate PIDs', async () => {
  const mock = simulated(
    owner(100) + socket('127.0.0.1:8888') +
    owner(101) + socket('127.0.0.1:5173') + socket('[::1]:5173', 'IPv6') +
    owner(102, 'python3') + socket('*:8000') +
    owner(103) + socket('127.0.0.1:3000') +
    owner(104) + socket('192.168.0.5:9090'),
    cwd(101, '/example/app/web server/src') + cwd(102, '/example/app', 'python3') +
    cwd(103, '/example/app-backup') + cwd(104, '/example/app')
  );
  const { servers, warnings } = await detectServers(roots, mock);
  assert.deepEqual(warnings, []);
  assert.deepEqual(servers, [
    { path: roots[1], port: 5173, process: 'node', pid: 101, host: '127.0.0.1' },
    { path: roots[0], port: 8000, process: 'python3', pid: 102, host: '127.0.0.1' },
  ]);
  const filters = ['-nPl', '-a', '-u', String(process.getuid())];
  assert.deepEqual(mock.calls, [
    [...filters, '-iTCP', '-sTCP:LISTEN', '-F0pcftn'],
    [...filters, '-p', '101,102,103', '-d', 'cwd', '-F0pcfn'],
  ]);
});

test('handles wildcard binds, loopback aliases, mapped IPv4 and distinct ports', async () => {
  const mock = simulated(
    owner(101) + socket('*:6000', 'IPv6') + socket('0.0.0.0:5000') + socket('[::]:4040', 'IPv6') +
    socket('[::ffff:127.0.0.1]:3000', 'IPv6') + socket('127.0.0.2:8080') +
    socket('[fe80::1]:6060', 'IPv6') + socket('127.0.0.1:70000') + socket('127.0.0.1:0') +
    socket('localhost:3001') + socket('127.0.0.1:53421->127.0.0.1:8080'),
    cwd(101, roots[0])
  );
  const { servers } = await detectServers(roots, mock);
  assert.deepEqual(servers.map(({ host, port }) => [host, port]), [
    ['127.0.0.1', 3000], ['::1', 4040], ['127.0.0.1', 5000], ['::1', 6000], ['127.0.0.2', 8080],
  ]);
});

test('decodes lsof escapes without losing Unicode or literal backslashes', async () => {
  const path = '/example/café\\n \n文件';
  const mock = simulated(owner(101) + socket('*:8888'), cwd(101, '/example/caf\\xc3\\xa9\\\\n \\n文件/sub'));
  const result = await detectServers([path], mock);
  assert.equal(result.servers[0].path, path);
});

test('drops processes that exited or changed identity and omits arguments and arbitrary labels', async () => {
  const secret = 'node --token=PRIVATE';
  const mock = simulated(
    owner(101) + socket('*:8080') + owner(102) + socket('*:8081') +
    owner(103, secret) + socket('*:8082') + owner(104, 'PRIVATE=foo') + socket('*:8083'),
    cwd(102, roots[0], 'other') + cwd(103, roots[0], secret) + cwd(104, roots[0], 'PRIVATE=foo')
  );
  const result = await detectServers(roots, mock);
  assert.deepEqual(result.servers.map(s => [s.port, s.process]), [[8082, 'node'], [8083, 'app']]);
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('does no inspection without worktrees, and skips cwd lookup when nothing matches', async () => {
  const mock = simulated(owner(100) + socket('*:9000'));
  const empty = { servers: [], warnings: [] };
  assert.deepEqual(await detectServers([], mock), empty);
  assert.equal(mock.calls.length, 0);
  assert.deepEqual(await detectServers(roots, mock), empty);
  assert.equal(mock.calls.length, 1);
  const noMatch = async () => { throw Object.assign(new Error(), { code: 1, stderr: '' }); };
  assert.deepEqual(await detectServers(roots, { run: noMatch }), empty);
});

test('missing tools, permissions, timeouts and partial reads never reveal stderr', async () => {
  for (const [code, message] of [['ENOENT', /lsof/], ['EACCES', /permissions/], ['ETIMEDOUT', /timed out/], [1, /permissions/]]) {
    const run = async () => { throw Object.assign(new Error('PRIVATE'), { code, stderr: 'PRIVATE' }); };
    const result = await detectServers(roots, { run });
    assert.deepEqual(result.servers, []);
    assert.match(result.warnings[0], message);
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  }
  const partial = await detectServers(roots, { run: async () => ({ stdout: '', stderr: 'PRIVATE' }) });
  assert.match(partial.warnings[0], /permissions/);
  assert.ok(!JSON.stringify(partial).includes('PRIVATE'));
});

test('preserves known listeners when another process exits or has an unreadable cwd', async () => {
  const run = async args => {
    if (!args.includes('cwd')) return { stdout: owner(101) + socket('*:8080') + owner(102) + socket('*:9090') };
    throw Object.assign(new Error('PRIVATE'), {
      code: 1, stdout: cwd(101, roots[0]) + cwd(102, 'unknown (PRIVATE)'), stderr: 'PRIVATE',
    });
  };
  const result = await detectServers(roots, { run, excludePid: null });
  assert.deepEqual(result.servers.map(s => s.port), [8080]);
  assert.equal(result.warnings.length, 1);
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('real lsof finds a temporary loopback listener, does not connect, and excludes Radar by default',
  { skip: !process.getuid }, async t => {
    let connections = 0;
    const server = createServer(socket => { connections++; socket.destroy(); });
    t.after(() => server.close());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    const paths = [process.cwd()];
    const found = await detectServers(paths, { excludePid: null });
    if (found.warnings.some(w => w.includes('Install it'))) return t.skip('lsof not installed');
    const match = found.servers.find(s => s.pid === process.pid && s.port === port);
    assert.ok(match, 'Fixture was not detected. ' + found.warnings.join(' '));
    assert.equal(match.host, '127.0.0.1');
    assert.equal(match.path, paths[0]);
    const excluded = await detectServers(paths);
    assert.ok(!excluded.servers.some(s => s.pid === process.pid));
    assert.equal(connections, 0);
  });
