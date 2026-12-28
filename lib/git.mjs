import { execFile } from 'node:child_process';
import { readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const skip = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'coverage', 'Pods', 'venv', 'DerivedData']);
const maxDirs = 4096;
const maxCandidates = 256;
const maxWorktrees = 512;
const concurrency = 4;

// Only pass the settings Git needs. GIT_DIR, index overrides, tracing and
// credentials from the process which launched Radar must not affect a scan.
function git(cwd, ...args) {
  return runGit(cwd, args);
}

async function runGit(cwd, args, input) {
  const { PATH, HOME, XDG_CONFIG_HOME, TMPDIR, SystemRoot } = process.env;
  const command = run('git', [
    '--no-optional-locks', '--no-pager',
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
    '-c', 'status.submoduleSummary=false', ...args,
  ], {
    cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 8000,
    env: {
      PATH, HOME, XDG_CONFIG_HOME, TMPDIR, SystemRoot, LC_ALL: 'C',
      GIT_CEILING_DIRECTORIES: dirname(cwd), GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    },
  });
  let inputError;
  if (input !== undefined && command.child.stdin) {
    command.child.stdin.on('error', error => { inputError = error; });
    command.child.stdin.end(input);
  }
  const { stdout } = await command;
  if (inputError) throw inputError;
  return stdout;
}

// Never send raw stderr, config, or failed command lines to the browser.
function failure(error) {
  if (error.killed || error.code === 'ETIMEDOUT') return 'Git timed out.';
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'Git output exceeded the scan limit.';
  if (error.code === 'ENOENT') return 'Git or the worktree directory is missing.';
  if (error.code === 'EACCES' || error.code === 'EPERM') return 'Permission denied.';
  if (error.stderr?.includes('dubious ownership')) return 'Git declined to inspect a repository owned by another user.';
  return 'Git could not read this checkout. Check its path, permissions and Git version.';
}

async function discover(roots, depth, warnings) {
  const candidates = [];
  const queue = [];
  const seen = new Set();
  function enqueue(path, level) {
    if (seen.has(path)) return;
    if (seen.size >= maxDirs) {
      warnings.add('Directory scan limit reached. Select more specific roots.');
      return;
    }
    seen.add(path);
    queue.push({ path, level });
  }
  for (const root of roots) {
    try {
      enqueue(await realpath(resolve(root)), 0);
    } catch {
      warnings.add('Cannot access root ' + root + '. Check the path and permissions.');
    }
  }

  // Explicit roots may be aliases. Do not follow directory symlinks during
  // traversal, descend into dependencies, or walk through a checkout's files.
  for (const { path, level } of queue) {
    let entries;
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch {
      warnings.add('Cannot read directory ' + path + '. Check the path and permissions.');
      continue;
    }
    const marker = entries.find(entry => entry.name === '.git');
    const bare = !marker && entries.some(e => e.name === 'HEAD' && e.isFile())
      && entries.some(e => e.name === 'objects' && e.isDirectory())
      && entries.some(e => e.name === 'refs' && e.isDirectory());
    if (marker || bare) {
      if (marker?.isSymbolicLink()) {
        warnings.add('Skipped symbolic .git link in ' + path + '.');
      } else if (candidates.length >= maxCandidates) {
        warnings.add('Repository scan limit reached. Select more specific roots.');
        break;
      } else {
        candidates.push(path);
      }
      continue;
    }
    if (level >= depth) continue;
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && !skip.has(entry.name)) {
        enqueue(resolve(path, entry.name), level + 1);
      }
    }
  }
  return candidates;
}

function objectId(value) {
  return value && /^[a-f0-9]+$/.test(value) && !/^0+$/.test(value) ? value : null;
}

function parseList(text) {
  const records = text.split('\0\0').filter(Boolean).map((record, index) => {
    const fields = new Map(record.split('\0').map(field => {
      const space = field.indexOf(' ');
      return space < 0 ? [field, ''] : [field.slice(0, space), field.slice(space + 1)];
    }));
    const path = fields.get('worktree');
    if (!path || !isAbsolute(path)) throw new Error('Invalid worktree record');
    return {
      path, branch: fields.get('branch')?.replace(/^refs\/heads\//, '') ?? null,
      head: objectId(fields.get('HEAD')), primary: index === 0, bare: fields.has('bare'),
      locked: fields.has('locked'), prunable: fields.has('prunable'), detached: fields.has('detached'),
    };
  });
  if (!records.length) throw new Error('No worktree records');
  return records;
}

// Porcelain v2 has eight fixed fields on an ordinary entry and nine on
// a rename. Preserve all whitespace in the pathname after those fields.
function changedPath(record) {
  let start = 0;
  const fields = record[0] === '1' ? 8 : 9;
  for (let i = 0; i < fields; i++) {
    start = record.indexOf(' ', start) + 1;
    if (!start) return '';
  }
  return record.slice(start);
}

function parseStatus(text, tree, checkFilters) {
  const paths = [];
  const result = { changed: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0 };
  const records = text.split('\0');
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (record.startsWith('# branch.oid ')) result.head = objectId(record.slice(13));
    if (record.startsWith('# branch.head ')) {
      const name = record.slice(14);
      result.detached = name === '(detached)';
      result.branch = result.detached ? null : name;
    }
    if (record.startsWith('# branch.upstream ')) result.upstream = record.slice(18);
    const ab = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
    if (ab) {
      result.ahead = Number(ab[1]);
      result.behind = Number(ab[2]);
    }
    if (record.startsWith('? ')) result.untracked++;
    if (record.startsWith('u ')) {
      result.conflicts++;
      result.changed++;
    }
    if (record.startsWith('1 ') || record.startsWith('2 ')) {
      result.changed++;
      if (record[2] !== '.') result.staged++;
      if (record[3] !== '.') {
        result.unstaged++;
        if (checkFilters && record[3] !== 'D' && record[5] !== 'S') paths.push(changedPath(record));
      }
      // A rename or copy adds a NUL-separated original path. It may itself
      // start with a status prefix, so it must never be parsed as a record.
      if (record[0] === '2') index++;
    }
  }
  Object.assign(tree, result);
  return paths;
}

// Pass only affected paths, over stdin. check-attr resolves the effective
// attributes without running conversion commands. If the lookup is incomplete,
// retain the status counts but flag them as uncertain.
async function filteredChanges(cwd, paths, drivers, overrides) {
  if (!paths.length) return false;
  if (paths.some(path => !path || path.includes('\uFFFD'))) return true;
  try {
    const attrs = await runGit(cwd, [...overrides, 'check-attr', '-z', '--stdin', 'filter'], paths.join('\0') + '\0');
    const fields = attrs.split('\0');
    if (fields.length !== paths.length * 3 + 1 || fields.at(-1) !== '') return true;
    return paths.some((path, index) => {
      const i = index * 3;
      return fields[i] !== path || fields[i + 1] !== 'filter' || drivers.has(fields[i + 2]);
    });
  } catch {
    return true;
  }
}

async function parallel(items, operation) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await operation(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

async function commonDirectory(path) {
  const output = await git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return output.slice(0, -1); // Preserve whitespace and newlines in paths.
}

async function inspect(tree, common, known) {
  Object.assign(tree, {
    upstream: null, ahead: null, behind: null, changed: null, staged: null,
    unstaged: null, untracked: null, conflicts: null, filteredChanges: false, error: null,
  });
  if (tree.prunable) {
    tree.error = 'Git reports a stale worktree registration.';
    return;
  }

  try {
    // Git can retain a registration even after another repository takes
    // over the same path. Never report that other checkout's status here.
    const current = known.get(tree.path) ?? await commonDirectory(tree.path);
    if (common !== current) {
      tree.error = 'This registered path now belongs to a different repository.';
      return;
    }
    // Even status can launch a repository-defined clean/process filter. Mask
    // each effective driver for this command, without reading config values
    // into this process or making any edits to the user's Git configuration.
    const keys = await git(tree.path, 'config', '--null', '--list', '--name-only');
    const drivers = new Set();
    for (const key of keys.split('\0')) {
      const match = /^filter\.(.*)\.(clean|process)$/is.exec(key);
      if (match) drivers.add(match[1]);
    }
    const overrides = [];
    for (const driver of drivers) {
      if (!driver || /[=\r\n\uFFFD]/.test(driver)) {
        tree.error = 'Cannot safely disable an external Git filter.';
        return;
      }
      const prefix = 'filter.' + driver;
      overrides.push('-c', prefix + '.clean=', '-c', prefix + '.process=', '-c', prefix + '.required=false');
    }
    const status = await git(tree.path, ...overrides, 'status', '--porcelain=v2', '-z', '--branch',
      '--ahead-behind', '--untracked-files=all', '--ignore-submodules=dirty', '--find-renames');
    const paths = parseStatus(status, tree, drivers.size > 0);
    tree.filteredChanges = await filteredChanges(tree.path, paths, drivers, overrides);
  } catch (error) {
    tree.error = failure(error);
  }
}

/** Scan local Git metadata only. Divergence reflects the last local fetch. */
export async function scanGit(roots, { depth = 3 } = {}) {
  const warnings = new Set();
  const repositories = [];
  const candidates = await discover(roots, depth, warnings);
  const known = new Map();
  const groups = new Map();
  const sources = await parallel(candidates, async path => {
    try {
      return { path, common: await commonDirectory(path) };
    } catch (error) {
      warnings.add(path + ' — ' + failure(error));
    }
  });
  for (const source of sources) {
    if (!source) continue;
    const { path, common } = source;
    known.set(path, common);
    if (!groups.has(common)) groups.set(common, []);
    groups.get(common).push(path);
  }

  const lists = await parallel([...groups], async ([common, paths]) => {
    try {
      const entries = parseList(await git(paths[0], 'worktree', 'list', '--porcelain', '-z'));
      // With init --separate-git-dir Git names the metadata directory as
      // the primary. Recover the checkout if it was among the scanned paths.
      if (!entries[0].bare && entries[0].path === common) {
        for (const path of paths) {
          if (entries.some(e => e.path === path)) continue;
          if ((await git(path, 'rev-parse', '--absolute-git-dir')).slice(0, -1) === common) {
            entries[0].path = path;
            break;
          }
        }
      }
      return { common, entries };
    } catch (error) {
      warnings.add(paths[0] + ' — ' + failure(error));
    }
  });

  const pending = [];
  for (const list of lists) {
    if (!list) continue;
    const { common, entries } = list;
    const path = entries[0].path;
    const checkouts = entries.filter(entry => !entry.bare);
    if (!checkouts.length) continue;
    if (pending.length + checkouts.length > maxWorktrees) {
      warnings.add('Worktree scan limit reached. Select more specific roots.');
      checkouts.length = maxWorktrees - pending.length;
      if (!checkouts.length) break;
    }
    for (const tree of checkouts) {
      delete tree.bare;
      pending.push({ tree, common });
    }
    repositories.push({ name: basename(path), path, worktrees: checkouts });
  }
  await parallel(pending, ({ tree, common }) => inspect(tree, common, known));
  if (pending.some(({ tree }) => tree.filteredChanges)) {
    warnings.add('External Git filters are disabled. Unstaged counts may differ in flagged worktrees.');
  }
  repositories.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  return { repositories, warnings: [...warnings].sort() };
}
