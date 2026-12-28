import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const lsof = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof';
const partial = 'Some listeners could not be inspected. Check process permissions and refresh.';

function runLsof(args) {
  return execute(lsof, args, { timeout: 4000, maxBuffer: 4 * 1024 * 1024 });
}

// With -F0, lsof ends fields with NUL and process/file groups with NUL + LF.
// Only read the command name, not the argument vector or environment.
function* files(output) {
  let pid, command;
  for (const group of output.split('\0\n')) {
    if (!group) continue;
    const fields = Object.fromEntries(group.split('\0').map(s => [s[0], s.slice(1)]));
    if (fields.p !== undefined) {
      pid = Number(fields.p);
      command = fields.c;
    } else if (Number.isSafeInteger(pid) && pid > 0 && fields.n) {
      yield { pid, command, fd: fields.f, type: fields.t, name: fields.n };
    }
  }
}

// lsof escapes backslashes and non-printable bytes even in machine output.
function unescapePath(name) {
  if (!name.includes('\\')) return name;
  const controls = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' };
  const bytes = Buffer.from(name).toString('latin1').replace(/\\(x[\da-fA-F]{2}|[0-7]{3}|[abfnrtv\\])/g,
    (_, escape) => controls[escape] ?? String.fromCharCode(
      escape[0] === 'x' ? parseInt(escape.slice(1), 16) : parseInt(escape, 8)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

function endpoint({ type, name }) {
  const match = /^(?:\[([^\]]+)\]|(.+)):(\d{1,5})$/.exec(name);
  if (!match || !['IPv4', 'IPv6'].includes(type)) return;
  const port = Number(match[3]);
  if (port < 1 || port > 65535) return;
  let host = match[1] || match[2];
  if (host === '*') host = type === 'IPv6' ? '::1' : '127.0.0.1';
  if (host === '0.0.0.0') host = '127.0.0.1';
  if (host === '::') host = '::1';
  host = host.replace(/^::ffff:/i, '');
  if (host === '::1' || (isIPv4(host) && host.startsWith('127.'))) return { host, port };
}

function commandLabel(name) {
  const first = name?.split(/\s/, 1)[0] || '';
  return /^[\w.+-]{1,32}$/.test(first) ? first : 'app';
}

async function worktrees(paths) {
  const entries = await Promise.all([...new Set(paths)].map(async path => {
    const dir = await realpath(path).catch(() => resolve(path));
    return { path, dir, prefix: dir.endsWith(sep) ? dir : dir + sep };
  }));
  return entries.sort((a, b) => b.dir.length - a.dir.length);
}

// Passive snapshot. A socket in a worktree is a candidate, not proof of HTTP.
// No requests to listeners, process arguments, system-wide cwd dump, or sudo.
export async function detectServers(worktreePaths, { excludePid = process.pid, run = runLsof } = {}) {
  if (!worktreePaths.length) return { servers: [], warnings: [] };
  if (!process.getuid) return { servers: [], warnings: ['Server detection needs macOS or Linux with lsof.'] };

  const warnings = new Set();
  const found = new Map();
  async function inspect(...args) {
    // -nPl disables DNS, service and login lookups. -a intersects the filters.
    const result = await run(['-nPl', '-a', '-u', String(process.getuid()), ...args]).catch(err => {
      // lsof exits 1 if any selection missed. Keep valid rows when a process exited.
      if (err.code === 1) return err;
      throw err;
    });
    if (result.stderr?.trim()) warnings.add(partial);
    return files(result.stdout || '');
  }

  try {
    const candidates = new Map();
    for (const file of await inspect('-iTCP', '-sTCP:LISTEN', '-F0pcftn')) {
      if (file.pid === excludePid) continue;
      const address = endpoint(file);
      if (!address) continue;
      if (!candidates.has(file.pid)) candidates.set(file.pid, []);
      candidates.get(file.pid).push({ command: file.command, ...address });
    }
    if (candidates.size) {
      const trees = await worktrees(worktreePaths);
      const pids = [...candidates.keys()];
      if (pids.length > 1024) warnings.add('Server scan limited to 1,024 listening processes.');
      const dirs = await inspect('-p', pids.slice(0, 1024).join(','), '-d', 'cwd', '-F0pcfn');
      for (const { pid, command, fd, name } of dirs) {
        if (fd !== 'cwd') continue;
        if (!name.startsWith('/')) {
          warnings.add(partial);
          continue;
        }
        const cwd = unescapePath(name);
        const tree = trees.find(({ dir, prefix }) => cwd === dir || cwd.startsWith(prefix));
        if (!tree) continue;
        for (const listener of candidates.get(pid) || []) {
          // Ignore processes that changed identity between the two snapshots.
          if (listener.command !== command) continue;
          const { host, port } = listener;
          const key = pid + ':' + port;
          if (!found.has(key) || host === '127.0.0.1') {
            found.set(key, { path: tree.path, port, process: commandLabel(command), pid, host });
          }
        }
      }
    }
  } catch (err) {
    if (err.code === 'ENOENT') warnings.add('Server detection needs lsof. Install it and refresh.');
    else if (err.killed || err.code === 'ETIMEDOUT') warnings.add('Server detection timed out. Refresh to retry.');
    else warnings.add(partial);
  }
  const servers = [...found.values()].sort((a, b) => a.port - b.port || a.pid - b.pid);
  return { servers, warnings: [...warnings] };
}
