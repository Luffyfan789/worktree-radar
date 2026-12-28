// Fictional data only. Demo mode never inspects the filesystem, ports or GitHub.
export function demoRepositories() {
  const base = '/Users/demo/Code';
  let serial = 0;
  function repo(name, rows) {
    const path = base + '/' + name;
    const worktrees = rows.map(([branch, folder, options = {}], index) => {
      const { ports = [], ...fields } = options;
      const worktreePath = folder ? base + '/' + folder : path;
      serial += 1;
      return {
        path: worktreePath, branch,
        head: ((serial * 934723013) % 0xffffffff).toString(16).padStart(8, '0').repeat(5),
        primary: index === 0, locked: false, prunable: false, detached: branch === null,
        upstream: branch ? 'origin/' + branch : null, ahead: 0, behind: 0,
        changed: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0, error: null,
        ...fields,
        servers: ports.map(port => ({
          path: worktreePath, port, host: '127.0.0.1', process: port === 8080 ? 'go' : 'node',
          pid: 12000 + port
        }))
      };
    });
    return { name, path, worktrees };
  }
  const local = { upstream: null, ahead: null, behind: null };
  return [
    repo('orbit-web', [
      ['main', null, { ports: [3000] }],
      ['feat/command-palette', 'orbit-palette', {
        changed: 4, staged: 2, unstaged: 3, untracked: 2, ahead: 3, ports: [3001]
      }],
      ['fix/auth-redirect', 'orbit-auth', { changed: 2, unstaged: 2, behind: 4 }],
      ['refactor/routes', 'orbit-routes', { ...local, untracked: 3 }]
    ]),
    repo('atlas-api', [
      ['main', null, { behind: 2, ports: [8080] }],
      ['feat/rate-limits', 'atlas-limits', { changed: 6, staged: 6, ahead: 2, behind: 1 }],
      ['fix/retry-policy', 'atlas-retry', { changed: 1, unstaged: 1, conflicts: 1 }]
    ]),
    repo('prism-ui', [
      ['main', null, { ports: [6006] }],
      ['feat/theme-tokens', 'prism-tokens', { changed: 8, staged: 3, unstaged: 5, ahead: 5 }],
      ['docs/accessibility', 'prism-docs', { locked: true, ahead: 1 }]
    ]),
    repo('relay-cli', [
      ['main', null],
      [null, 'relay-bisect', { ...local }]
    ])
  ];
}
