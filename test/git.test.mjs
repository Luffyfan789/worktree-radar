import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync,
  statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scanGit } from '../lib/git.mjs';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'radar-git-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=Radar Test', '-c', 'user.email=radar@example.invalid',
    '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
    env: {
      PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0',
    },
  }).trim();
}

function init(path, files = {}) {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  for (const [name, data] of Object.entries(files)) writeFileSync(join(path, name), data);
  if (Object.keys(files).length) {
    git(path, 'add', '-A');
    git(path, 'commit', '-qm', 'initial');
  }
  return path;
}

async function scanOne(path, expectFiltered = false) {
  const { warnings, repositories } = await scanGit([path]);
  if (expectFiltered) {
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /External Git filters/);
  } else {
    assert.deepEqual(warnings, []);
  }
  assert.equal(repositories.length, 1);
  const [tree] = repositories[0].worktrees;
  assert.equal(tree.filteredChanges, expectFiltered);
  return tree;
}

test('bounds traversal, skips dependencies and symlinks, and reports invalid roots without Git diagnostics', async t => {
  const root = fixture(t);
  const repo = init(join(root, 'apps', 'demo'));
  init(join(root, 'node_modules', 'dependency'));
  symlinkSync(join(root, 'node_modules'), join(root, 'link'), 'dir');
  const bad = join(root, 'broken');
  mkdirSync(bad);
  writeFileSync(join(bad, '.git'), 'gitdir: NEVER_RETURN_THIS\n');
  const shallow = await scanGit([root], { depth: 1 });
  assert.equal(shallow.repositories.length, 0);
  assert.equal(shallow.warnings.length, 1);
  assert.doesNotMatch(JSON.stringify(shallow), /NEVER_RETURN_THIS/);
  const deep = await scanGit([root, repo, root, join(root, 'missing')], { depth: 2 });
  assert.deepEqual(deep.repositories.map(r => r.path), [repo]);
  assert.equal(deep.warnings.length, 2);
  const [tree] = deep.repositories[0].worktrees;
  assert.equal(tree.head, null);
  assert.equal(tree.branch, 'main');
  assert.equal(tree.primary, true);
  assert.equal(tree.ahead, null);
  assert.equal(tree.behind, null);
  assert.equal(tree.error, null);
  assert.equal((await scanGit([root], { depth: 2 })).repositories.length, 1);
});

test('deduplicates linked roots and preserves locked, detached and stale registrations', async t => {
  const root = fixture(t);
  const main = init(join(root, 'main repository'), { file: 'base' });
  const linked = join(root, 'linked space');
  const detached = join(root, 'detached');
  const stale = join(root, 'missing');
  git(main, 'worktree', 'add', '-q', '--lock', '--reason', 'NEVER_RETURN_THIS', '-b', 'topic/one', linked);
  git(main, 'worktree', 'add', '-q', '--detach', detached);
  git(main, 'worktree', 'add', '-q', '-b', 'gone', stale);
  renameSync(stale, join(root, 'moved'));
  const result = await scanGit([linked, main, detached]);
  assert.deepEqual(result.warnings, []);
  assert.doesNotMatch(JSON.stringify(result), /NEVER_RETURN_THIS/);
  assert.equal(result.repositories.length, 1);
  const [repo] = result.repositories;
  assert.equal(repo.name, 'main repository');
  assert.equal(repo.path, main);
  assert.equal(repo.worktrees.length, 4);
  const byPath = Object.fromEntries(repo.worktrees.map(tree => [tree.path, tree]));
  assert.equal(byPath[main].primary, true);
  assert.equal(byPath[linked].branch, 'topic/one');
  assert.equal(byPath[linked].locked, true);
  assert.equal(byPath[linked].primary, false);
  assert.equal(byPath[detached].detached, true);
  assert.equal(byPath[detached].branch, null);
  assert.equal(byPath[detached].head, git(main, 'rev-parse', 'HEAD'));
  assert.equal(byPath[stale].prunable, true);
  assert.match(byPath[stale].error, /stale/);
  assert.equal(byPath[stale].changed, null);
});

test('counts tracked records once, ignores original rename paths, and reads cached upstream divergence', async t => {
  const root = fixture(t);
  const repo = init(join(root, 'repo'), {
    '? fake untracked': 'initial\n', 'delete-me': 'delete\n', 'plain': 'plain\n', '.gitignore': 'ignored\n',
  });
  const remote = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'remote');
  git(repo, 'update-ref', 'refs/remotes/origin/main', remote);
  git(repo, 'config', 'remote.origin.url', 'https://NEVER_RETURN_THIS@example.invalid/demo.git');
  git(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  git(repo, 'branch', '--set-upstream-to=origin/main');
  git(repo, 'commit', '--allow-empty', '-qm', 'local');
  git(repo, 'mv', '? fake untracked', 'renamed');
  writeFileSync(join(repo, 'renamed'), 'edited\n');
  writeFileSync(join(repo, 'plain'), 'staged\n');
  git(repo, 'add', 'plain');
  unlinkSync(join(repo, 'delete-me'));
  mkdirSync(join(repo, 'folder'));
  writeFileSync(join(repo, 'folder', 'one'), 'new');
  writeFileSync(join(repo, 'folder', 'two\n# branch.head spoof'), 'new');
  writeFileSync(join(repo, 'ignored'), 'ignored');
  git(repo, 'config', 'status.showUntrackedFiles', 'no');

  const tree = await scanOne(repo);
  assert.equal(tree.error, null);
  assert.equal(tree.changed, 3);
  assert.equal(tree.staged, 2);
  assert.equal(tree.unstaged, 2);
  assert.equal(tree.untracked, 2);
  assert.equal(tree.conflicts, 0);
  assert.equal(tree.branch, 'main');
  assert.equal(tree.upstream, 'origin/main');
  assert.equal(tree.ahead, 1);
  assert.equal(tree.behind, 1);
  assert.doesNotMatch(JSON.stringify(tree), /NEVER_RETURN_THIS|spoof|delete-me/);
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const synced = await scanOne(repo);
  assert.equal(synced.ahead, 0);
  assert.equal(synced.behind, 0);
  git(repo, 'update-ref', '-d', 'refs/remotes/origin/main');
  const gone = await scanOne(repo);
  assert.equal(gone.ahead, null);
  assert.equal(gone.behind, null);
});

test('unmerged paths count as unique tracked conflicts', async t => {
  const repo = init(join(fixture(t), 'conflict'), { file: 'base\n' });
  git(repo, 'switch', '-qc', 'topic');
  writeFileSync(join(repo, 'file'), 'topic\n');
  git(repo, 'commit', '-qam', 'topic');
  git(repo, 'switch', '-q', 'main');
  writeFileSync(join(repo, 'file'), 'main\n');
  git(repo, 'commit', '-qam', 'main');
  assert.throws(() => git(repo, 'merge', 'topic'), err => err.status === 1);
  const tree = await scanOne(repo);
  assert.equal(tree.changed, 1);
  assert.equal(tree.conflicts, 1);
  assert.equal(tree.error, null);
});

test('scanning leaves index and config unchanged and does not run hooks or clean filters', async t => {
  const repo = init(join(fixture(t), 'guarded'), { file: 'base\n', '.gitattributes': 'file filter=testdriver\n' });
  const marker = join(repo, 'unexpected-side-effect');
  writeFileSync(join(repo, 'file'), 'new contents\n');
  writeFileSync(join(repo, '.git', 'hooks', 'post-index-change'), '#!/bin/sh\ntouch unexpected-side-effect\n', { mode: 0o755 });
  git(repo, 'config', 'filter.testdriver.clean', 'touch unexpected-side-effect; cat');
  git(repo, 'config', 'filter.testdriver.process', 'touch unexpected-side-effect; exit 1');
  git(repo, 'config', 'filter.testdriver.required', 'true');
  git(repo, 'config', 'core.fsmonitor', 'touch unexpected-side-effect; exit 1');
  const index = join(repo, '.git', 'index');
  const config = join(repo, '.git', 'config');
  const mtime = statSync(index).mtimeMs;
  const before = readFileSync(config);
  const tree = await scanOne(repo, true);
  assert.equal(tree.error, null);
  assert.equal(tree.unstaged, 1);
  assert.equal(existsSync(marker), false);
  assert.equal(statSync(index).mtimeMs, mtime);
  assert.deepEqual(readFileSync(config), before);
});

test('a bare repository reports only its actual checkouts', async t => {
  const root = fixture(t);
  const source = init(join(root, 'source'), { readme: 'test' });
  const bare = join(root, 'project.git');
  const checkout = join(root, 'feature');
  git(root, 'clone', '-q', '--bare', '--local', source, bare);
  assert.deepEqual(await scanGit([bare]), { repositories: [], warnings: [] });
  git(bare, 'worktree', 'add', '-q', '-b', 'feature', checkout);
  const { repositories, warnings } = await scanGit([bare, checkout]);
  assert.deepEqual(warnings, []);
  assert.equal(repositories.length, 1);
  assert.equal(repositories[0].path, bare);
  assert.equal(repositories[0].worktrees.length, 1);
  const [tree] = repositories[0].worktrees;
  assert.equal(tree.path, checkout);
  assert.equal(tree.primary, false);
  assert.equal(tree.branch, 'feature');
  assert.equal(tree.error, null);
});

test('a recycled checkout path never attributes another repository’s changes to a stale registration', async t => {
  const root = fixture(t);
  const main = init(join(root, 'main'), { readme: 'base' });
  const old = join(root, 'old');
  git(main, 'worktree', 'add', '-q', '-b', 'topic', old);
  renameSync(old, join(root, 'moved'));
  init(old);
  writeFileSync(join(old, 'untracked'), 'new contents');
  for (const roots of [[main], [old, main]]) {
    const { repositories, warnings } = await scanGit(roots);
    assert.deepEqual(warnings, []);
    assert.equal(repositories.length, roots.length);
    const stale = repositories.find(r => r.path === main).worktrees.find(w => w.path === old);
    assert.equal(stale.branch, 'topic');
    assert.match(stale.error, /different repository|stale/);
    assert.equal(stale.untracked, null);
    if (roots.includes(old)) {
      const [replacement] = repositories.find(r => r.path === old).worktrees;
      assert.equal(replacement.branch, 'main');
      assert.equal(replacement.untracked, 1);
      assert.equal(replacement.error, null);
    }
  }
});

test('separate metadata resolves to the checked-out directory, even with newlines in its name', async t => {
  const root = fixture(t);
  const meta = join(root, 'metadata');
  const main = join(root, 'main\ncheckout');
  git(root, 'init', '-q', '-b', 'main', '--separate-git-dir', meta, main);
  writeFileSync(join(main, 'new file'), 'untracked');
  const { warnings, repositories } = await scanGit([root]);
  assert.deepEqual(warnings, []);
  assert.equal(repositories.length, 1);
  assert.equal(repositories[0].path, main);
  const [tree] = repositories[0].worktrees;
  assert.equal(tree.path, main);
  assert.equal(tree.error, null);
  assert.equal(tree.untracked, 1);
});

test('flags only unstaged paths affected by disabled clean filters and keeps names private', async t => {
  const filename = 'two words\nPRIVATE_FILENAME.fold';
  const repo = init(join(fixture(t), 'filtered'), {
    '.gitattributes': '*.fold filter=lowercase\n',
    [filename]: 'lower\n',
    'plain.txt': 'plain\n',
  });
  const file = join(repo, filename);
  git(repo, 'config', 'filter.lowercase.clean', 'tr A-Z a-z');
  // A normal status applies the benign clean filter and sees an unchanged
  // file. Radar compares raw content and must make the discrepancy visible.
  writeFileSync(file, 'LOWER\n');
  utimesSync(file, 100000, 100000);
  assert.equal(git(repo, '--no-optional-locks', 'status', '--porcelain=v2', '-z'), '');
  const tree = await scanOne(repo, true);
  assert.equal(tree.error, null);
  assert.equal(tree.unstaged, 1);
  assert.doesNotMatch(JSON.stringify(await scanGit([repo])), /PRIVATE_FILENAME|lowercase/);

  // Drivers may be configured globally but unused by the files being edited.
  writeFileSync(file, 'lower\n');
  writeFileSync(join(repo, 'plain.txt'), 'ordinary edit\n');
  const plain = await scanOne(repo);
  assert.equal(plain.unstaged, 1);
  git(repo, 'mv', filename, 'renamed file.fold');
  const staged = await scanOne(repo);
  assert.equal(staged.staged, 1);
  assert.equal(staged.unstaged, 1);
  writeFileSync(join(repo, 'renamed file.fold'), 'LOWER\n');
  utimesSync(join(repo, 'renamed file.fold'), 100000, 100000);
  const renamed = await scanOne(repo, true);
  assert.equal(renamed.unstaged, 2);
  assert.equal(renamed.changed, 2);
});
