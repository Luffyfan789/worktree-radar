import { homedir } from 'node:os';
import { scanGit } from './git.mjs';
import { detectServers } from './listeners.mjs';
import { attachPullRequests } from './prs.mjs';
import { demoRepositories } from './demo.mjs';

function shortPath(path, home) {
  if (path === home) return '~';
  return path.startsWith(home + '/') ? '~' + path.slice(home.length) : path;
}

// Keep the Git snapshot useful if an optional source is inaccessible. Never pass
// stderr, exception strings, remote URLs or command lines through to the page.
export async function snapshot(config, sources = {}) {
  const start = performance.now();
  const { demo, depth, servers, prs } = config;
  const home = demo ? '/Users/demo' : homedir();
  const roots = demo ? ['/Users/demo/Code'] : config.roots;
  const warnings = [];
  let repositories;
  let listeners = [];
  if (demo) {
    repositories = demoRepositories();
  } else {
    const git = await (sources.git ?? scanGit)(roots, { depth });
    repositories = git.repositories;
    warnings.push(...git.warnings);
    const paths = repositories.flatMap(repo =>
      repo.worktrees.filter(tree => !tree.prunable && !tree.error).map(tree => tree.path));
    if (paths.length) {
      const [ports, pulls] = await Promise.allSettled([
        servers ? (sources.servers ?? detectServers)(paths) : null,
        prs ? (sources.prs ?? attachPullRequests)(repositories) : null
      ]);
      if (ports.status === 'rejected') {
        warnings.push('Server detection failed. Check lsof access, then refresh.');
      } else if (ports.value) {
        listeners = ports.value.servers;
        warnings.push(...ports.value.warnings);
      }
      if (pulls.status === 'rejected') {
        warnings.push('GitHub lookup failed. Check local gh authentication, then refresh.');
      } else if (pulls.value) {
        repositories = pulls.value.repositories;
        warnings.push(...pulls.value.warnings);
      }
    }
  }
  const byPath = Map.groupBy(listeners, server => server.path);
  return {
    scannedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - start),
    config: { demo, depth, prs, servers, roots: roots.map(path => shortPath(path, home)) },
    warnings: [...new Set(warnings)],
    repositories: repositories.map(repo => ({
      name: repo.name, path: repo.path, label: shortPath(repo.path, home),
      worktrees: repo.worktrees.map(tree => ({
        ...tree,
        label: shortPath(tree.path, home),
        servers: demo ? tree.servers : tree.error || tree.prunable ? [] : byPath.get(tree.path) ?? []
      }))
    }))
  };
}
