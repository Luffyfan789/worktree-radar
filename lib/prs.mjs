import { execFile } from 'node:child_process';
import { devNull } from 'node:os';
import { dirname, isAbsolute } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_REPOS = 24;
const MAX_PRS = 100;
const SCAN_MS = 12_000;
const repoNoun = count => count === 1 ? 'repository' : 'repositories';

// Read one literal local origin. Don't follow includes, URL rewrites, credentials,
// alternate hosts, extra path segments, or multiple configured destinations.
function githubSlug(raw) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9._-]{1,104})\/?\0$/i.exec(raw);
  if (!match || match[1].includes('--')) return null;
  const name = match[2].replace(/\.git$/i, '');
  if (!name || name.length > 100 || name === '.' || name === '..') return null;
  return match[1] + '/' + name;
}

function originBranch(tree) {
  if (!tree.branch || tree.detached || tree.prunable || tree.error) return null;
  if (!tree.upstream) return tree.branch;
  return tree.upstream.startsWith('origin/') ? tree.upstream.slice(7) : null;
}

function ghEnvironment() {
  const env = {
    ...process.env,
    GH_HOST: 'github.com',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    GH_TELEMETRY: '0',
    NO_COLOR: '1',
  };
  for (const key of ['GH_DEBUG', 'DEBUG', 'GH_REPO', 'GH_FORCE_TTY', 'GH_PAGER', 'PAGER']) delete env[key];
  return env;
}

async function parallel(items, fn) {
  const pending = items.values();
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
    for (const item of pending) await fn(item);
  }));
}

// The caller opts in via --prs. No gh subprocess runs without a matching local
// origin. We request open PR metadata by repository, never by local branch name.
export async function attachPullRequests(input, { exec = execFileAsync } = {}) {
  const repositories = input.map(repo => ({
    ...repo,
    worktrees: repo.worktrees.map(tree => ({ ...tree, pr: null })),
  }));
  const warnings = [];
  const result = { repositories, warnings };
  const candidates = repositories.filter(repo => isAbsolute(repo.path) && repo.worktrees.some(originBranch));
  if (candidates.length > MAX_REPOS) warnings.push(`PR lookup is limited to the first ${MAX_REPOS} eligible repositories.`);

  const deadline = performance.now() + SCAN_MS;
  const run = async (command, args, env, limit) => {
    const timeout = Math.min(limit, Math.ceil(deadline - performance.now()));
    if (timeout <= 0) throw new Error('PR lookup timed out');
    const { stdout } = await exec(command, args, { env, timeout, maxBuffer: 512 * 1024, encoding: 'utf8' });
    return stdout;
  };

  const groups = new Map();
  let unreadable = 0;
  await parallel(candidates.slice(0, MAX_REPOS), async repo => {
    try {
      const raw = await run('git', [
        '-C', repo.path, 'config', '--local', '--no-includes', '--null', '--get-all', 'remote.origin.url',
      ], {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CEILING_DIRECTORIES: dirname(repo.path),
        GIT_ALLOW_PROTOCOL: '',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
      }, 2000);
      const slug = githubSlug(raw);
      if (!slug) return;
      const key = slug.toLowerCase();
      if (!groups.has(key)) groups.set(key, { slug, trees: [] });
      groups.get(key).trees.push(...repo.worktrees);
    } catch (error) {
      if (error.code !== 1) unreadable++; // Git exits 1 for a missing origin.
    }
  });
  if (unreadable) warnings.push(`Could not read the local origin for ${unreadable} ${repoNoun(unreadable)}. Check Git and directory access.`);
  if (!groups.size) return result;

  const env = ghEnvironment();
  try {
    await run('gh', ['auth', 'status', '--active', '--hostname', 'github.com', '--no-refresh'], env, 4000);
  } catch (error) {
    warnings.push(error.code === 'ENOENT'
      ? 'Install the GitHub CLI (gh) to show pull requests.'
      : 'PR lookup unavailable. Check gh auth status for github.com, your connection, and your GitHub CLI version.');
    return result;
  }

  let failed = 0;
  let truncated = false;
  await parallel([...groups.values()], async ({ slug, trees }) => {
    try {
      const rows = JSON.parse(await run('gh', [
        'pr', 'list', '--repo', 'github.com/' + slug, '--state', 'open', '--limit', String(MAX_PRS),
        '--json', 'number,headRefName,isDraft,isCrossRepository',
      ], env, 5000));
      if (!Array.isArray(rows)) throw new Error('Unexpected PR list');
      if (rows.length >= MAX_PRS) truncated = true;
      const matches = new Map();
      for (const row of rows.slice(0, MAX_PRS)) {
        if (row?.isCrossRepository !== false || typeof row.headRefName !== 'string' ||
            typeof row.isDraft !== 'boolean' || !Number.isSafeInteger(row.number) || row.number < 1) continue;
        if (matches.has(row.headRefName)) continue; // The first open PR wins.
        matches.set(row.headRefName, {
          number: row.number,
          isDraft: row.isDraft,
          url: `https://github.com/${slug}/pull/${row.number}`,
        });
      }
      for (const tree of trees) tree.pr = matches.get(originBranch(tree)) ?? null;
    } catch {
      // stderr and error.message can contain tokens, URLs, or local paths.
      failed++;
    }
  });
  if (failed) warnings.push(`PR lookup failed for ${failed} GitHub ${repoNoun(failed)}. Check network and repository access.`);
  if (truncated) warnings.push(`Some repositories reached the ${MAX_PRS} open PR limit. Older PRs may be missing.`);
  return result;
}
