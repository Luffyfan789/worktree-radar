export const filters = [
  ['all', 'All statuses'], ['modified', 'Modified'], ['clean', 'Clean'],
  ['untracked', 'Untracked'], ['conflicts', 'Conflicts'], ['ahead', 'Ahead'],
  ['behind', 'Behind'], ['unlinked', 'No upstream'], ['servers', 'With servers'],
  ['detached', 'Detached'], ['locked', 'Locked'], ['pr', 'Open pull request'],
  ['errors', 'Unavailable']
];

export function matches(tree, filter) {
  const unavailable = Boolean(tree.error || tree.prunable);
  const modified = tree.changed > 0 || tree.untracked > 0 || tree.conflicts > 0;
  switch (filter) {
    case 'all': return true;
    case 'modified': return !unavailable && modified;
    case 'clean': return !unavailable && !modified;
    case 'untracked': return tree.untracked > 0;
    case 'conflicts': return tree.conflicts > 0;
    case 'ahead': return tree.ahead > 0;
    case 'behind': return tree.behind > 0;
    case 'unlinked': return !unavailable && !tree.upstream;
    case 'servers': return tree.servers.length > 0;
    case 'pr': return Boolean(tree.pr);
    case 'errors': return unavailable;
    case 'locked': return tree.locked;
    case 'detached': return tree.detached;
    default: return false;
  }
}

export function summarize(repositories) {
  const trees = repositories.flatMap(repo => repo.worktrees);
  return {
    all: trees.length,
    modified: trees.filter(tree => matches(tree, 'modified')).length,
    behind: trees.filter(tree => matches(tree, 'behind')).length,
    servers: trees.reduce((sum, tree) => sum + tree.servers.length, 0)
  };
}

export function selectTrees(repositories, filter, query) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return repositories.flatMap((repo, groupIndex) => {
    const worktrees = repo.worktrees.flatMap((tree, treeIndex) => {
      if (!matches(tree, filter)) return [];
      const values = [repo.name, repo.path, tree.branch, tree.head, tree.upstream,
        tree.path, tree.label, tree.pr && '#' + tree.pr.number,
        ...tree.servers.flatMap(server => [server.process, ':' + server.port])];
      const text = values.join(' ').toLowerCase();
      return words.every(word => text.includes(word)) ? [{ ...tree, treeIndex }] : [];
    });
    return worktrees.length ? [{ ...repo, groupIndex, worktrees }] : [];
  });
}

export function localEndpoint(server) {
  if (!Number.isInteger(server.port) || server.port < 1 || server.port > 65535) return null;
  const host = server.host;
  if (host === '::1') return 'http://[::1]:' + server.port;
  if (!/^127(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host)) return null;
  if (host.split('.').some(part => Number(part) > 255)) return null;
  return 'http://' + host + ':' + server.port;
}

export function prEndpoint(pr) {
  if (!pr || !Number.isSafeInteger(pr.number) || pr.number < 1) return null;
  if (!/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/pull\/[0-9]+$/.test(pr.url)) return null;
  const url = new URL(pr.url);
  if (url.href !== pr.url || !pr.url.endsWith('/' + pr.number)) return null;
  return url.href;
}

export function escapeText(text) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(text ?? '').replace(/[&<>"']/g, c => entities[c])
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '\ufffd');
}
