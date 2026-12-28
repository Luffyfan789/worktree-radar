import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { attachPullRequests } from '../lib/prs.mjs';

const execFileAsync = promisify(execFile);
const repo = (name, worktrees = [{ branch: 'work' }]) => ({ name, path: '/' + name, worktrees });
const pr = (number, extra = {}) => ({ number, headRefName: 'work', isDraft: false, isCrossRepository: false, ...extra });

// No live gh calls: every test uses this fixture, including the real Git smoke test.
function fake({ origin = p => 'git@github.com:team' + p + '.git\0', auth, list = () => [] } = {}) {
  const commands = [];
  const exec = async (bin, args, { env, timeout, maxBuffer }) => {
    commands.push({ bin, args, timeout, maxBuffer, interactive: env.GH_PROMPT_DISABLED, telemetry: env.GH_TELEMETRY });
    if (bin === 'git') return { stdout: await origin(args[1]) };
    if (bin === 'gh' && args[0] === 'auth') return { stdout: await auth?.() };
    if (bin === 'gh' && args[0] === 'pr') return { stdout: JSON.stringify(await list(args[3])) };
    throw new Error('Unexpected command');
  };
  return { commands, exec };
}

test('matches by origin and head branch, handles forks, and strips unrequested fields', async () => {
  const input = [repo('app', [
    { branch: 'work' }, { branch: 'local', upstream: 'origin/remote' },
    { branch: 'work', upstream: 'other/work' }, { branch: 'not-open' },
    { branch: 'work', detached: true }, { branch: 'work', error: 'missing' },
    { branch: 'bad' }, { branch: 'weird' },
  ])];
  const { commands, exec } = fake({ list: () => [
    pr(3, { isCrossRepository: true }),
    pr(2, { title: 'never shown', url: 'javascript:never' }), pr(1),
    pr(4, { headRefName: 'remote', isDraft: true }),
    pr(-1, { headRefName: 'bad' }), pr(8, { headRefName: 'weird', isCrossRepository: undefined }),
  ] });
  const { repositories, warnings } = await attachPullRequests(input, { exec });
  assert.deepEqual(warnings, []);
  assert.deepEqual(repositories[0].worktrees.map(t => t.pr), [
    { number: 2, isDraft: false, url: 'https://github.com/team/app/pull/2' },
    { number: 4, isDraft: true, url: 'https://github.com/team/app/pull/4' },
    null, null, null, null, null, null,
  ]);
  assert.equal(input[0].worktrees[0].pr, undefined);
  assert.deepEqual(commands.map(c => c.bin), ['git', 'gh', 'gh']);
  assert.deepEqual(commands[0].args, ['-C', '/app', 'config', '--local', '--no-includes', '--null', '--get-all', 'remote.origin.url']);
  assert.deepEqual(commands[1].args, ['auth', 'status', '--active', '--hostname', 'github.com', '--no-refresh']);
  assert.deepEqual(commands[2].args, [
    'pr', 'list', '--repo', 'github.com/team/app', '--state', 'open', '--limit', '100',
    '--json', 'number,headRefName,isDraft,isCrossRepository',
  ]);
  assert.ok(commands.every(c => c.timeout > 0 && c.timeout <= 5000 && c.maxBuffer <= 524288));
  assert.ok(commands.slice(1).every(c => c.interactive === '1' && c.telemetry === '0'));
});

test('ignores untrusted, ambiguous, and non-GitHub destinations without invoking gh', async () => {
  const origins = [
    'https://github.com.other.test/org/repo', 'https://github.com@other.test/org/repo',
    'https://token@github.com/org/repo', 'https://github.com/org/../repo',
    'https://github.com/org/..', 'https://github.com/org/.git', 'https://github.com/org/repo?token=secret',
    'https://github.com/org/repo#ref', 'ssh://git@github.com:2222/org/repo',
    'git@github.com:org/a\0git@github.com:org/b', 'git@github.com:org/a\n--help',
    'https://github.com/org/name%2fother', 'https://github.com/-bad/repo', 'https://github.com/org/a;ls',
    'git@gitlab.com:org/repo', '/local/path', 'https://github.com/org/repo\n',
  ];
  const { commands, exec } = fake({ origin: path => origins[Number(path.slice(1))] + '\0' });
  const result = await attachPullRequests(origins.map((_, i) => repo(String(i))), { exec });
  assert.equal(commands.length, origins.length);
  assert.ok(commands.every(c => c.bin === 'git'));
  assert.ok(result.repositories.every(r => r.worktrees[0].pr === null));
  assert.doesNotMatch(JSON.stringify(result), /token|secret/);
});

test('uses a single call for duplicate origins across transports, skipping ineligible branches', async () => {
  const remotes = {
    '/web': 'https://github.com/org/web.git/',
    '/clone': 'ssh://git@github.com/org/web',
    '/also': 'git@github.com:org/web.git',
  };
  const { commands, exec } = fake({ origin: path => remotes[path] + '\0', list: () => [pr(99)] });
  const input = [repo('web'), repo('clone'), repo('also'), repo('skip', [
    { branch: null, detached: true }, { branch: 'local', upstream: 'fork/local' },
  ])];
  const { repositories } = await attachPullRequests(input, { exec });
  assert.equal(commands.filter(c => c.bin === 'git').length, 3);
  assert.equal(commands.filter(c => c.bin === 'gh').length, 2);
  assert.deepEqual(repositories.map(r => r.worktrees[0].pr?.number), [99, 99, 99, undefined]);
});

test('missing or unauthenticated gh degrades safely without listing PRs', async () => {
  for (const code of [1, 'ENOENT']) {
    const { commands, exec } = fake({ auth: () => { throw Object.assign(new Error('secret'), { code }); } });
    const result = await attachPullRequests([repo('app', [{ branch: 'work', pr: { number: 99 } }])], { exec });
    assert.equal(result.repositories[0].worktrees[0].pr, null);
    assert.equal(commands.length, 2);
    assert.match(result.warnings[0], code === 1 ? /gh auth status/ : /Install/);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  }
});

test('partial errors never expose command output and do not cancel successful lookups', async () => {
  const { exec } = fake({
    origin: path => {
      if (path === '/broken') throw new Error('secret');
      if (path === '/local') throw Object.assign(new Error('secret'), { code: 1 });
      return 'git@github.com:team' + path + '.git\0';
    },
    list: slug => {
      if (slug.endsWith('/denied')) throw new Error('secret');
      if (slug.endsWith('/malformed')) return { data: 'secret' };
      return [pr(8)];
    },
  });
  const input = ['broken', 'local', 'denied', 'malformed', 'ok'].map(name => repo(name));
  const result = await attachPullRequests(input, { exec });
  assert.equal(result.repositories.at(-1).worktrees[0].pr.number, 8);
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings[0], /1 repository\./);
  assert.match(result.warnings[1], /2 GitHub repositor/);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test('limits the repository count, response size, and concurrent CLI work', async () => {
  let active = 0;
  let peak = 0;
  const { commands, exec } = fake({ list: async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return Array.from({ length: 101 }, (_, i) => pr(i + 1, { headRefName: i === 100 ? 'work' : 'other' }));
  } });
  const result = await attachPullRequests(Array.from({ length: 30 }, (_, i) => repo('project' + i)), { exec });
  assert.equal(peak, 4);
  assert.equal(commands.filter(c => c.args[0] === 'pr').length, 24);
  assert.ok(result.repositories.every(r => r.worktrees[0].pr === null));
  assert.match(result.warnings.join(' '), /24.*100/);
});

test('real Git reads only the literal local origin, including when URL rewriting is configured', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worktree-radar-pr-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
  await execFileAsync('git', ['init', '--quiet', '--bare', root], { env });
  await writeFile(join(root, 'extra'), '[remote "origin"]\n\turl = https://github.com/unused/other.git\n');
  const config = join(root, 'config');
  const common = '[core]\n\tbare = true\n[include]\n\tpath = extra\n[url "https://github.com/unused/"]\n\tinsteadOf = local:\n';
  const { commands, exec: mock } = fake({ list: () => [pr(42)] });
  const exec = (bin, args, options) => bin === 'git' ? execFileAsync(bin, args, options) : mock(bin, args, options);
  const input = [{ ...repo('fixture'), path: root }];
  await writeFile(config, common + '[remote "origin"]\n\turl = local:app.git\n');
  const ignored = await attachPullRequests(input, { exec });
  assert.deepEqual(ignored.warnings, []);
  assert.equal(commands.length, 0);
  await writeFile(config, common + '[remote "origin"]\n\turl = https://github.com/team/app.git\n');
  const result = await attachPullRequests(input, { exec });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.repositories[0].worktrees[0].pr.url, 'https://github.com/team/app/pull/42');
});

test('a checkout that lost its own Git metadata cannot inherit a parent origin', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worktree-radar-parent-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
  await execFileAsync('git', ['init', '--quiet', root], { env });
  await execFileAsync('git', ['-C', root, 'config', '--local', 'remote.origin.url', 'https://github.com/org/parent.git'], { env });
  const path = join(root, 'child');
  await mkdir(path);
  const { commands, exec: mock } = fake({ list: () => [pr(42)] });
  const exec = (bin, args, options) => bin === 'git' ? execFileAsync(bin, args, options) : mock(bin, args, options);
  const result = await attachPullRequests([{ ...repo('child'), path }], { exec });
  assert.equal(commands.length, 0);
  assert.equal(result.repositories[0].worktrees[0].pr, null);
});
