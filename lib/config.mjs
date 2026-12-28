import { parseArgs } from 'node:util';
import { resolve } from 'node:path';

export const help = `Worktree Radar · a read-only local Git dashboard

  node radar.mjs [directory ...] [options]
  npm start -- --root ~/Code --root ~/clients
  npm run demo

  --root DIR      Folder or repository to scan. Repeat as needed.
                  Without roots, scan the current directory.
  --depth N       Descend up to N levels per root (0–8, default 3).
  --port N        Listen on 127.0.0.1 (default 4747, 0 picks a free port).
  --no-servers    Skip lookup of local TCP listeners.
  --prs           Opt in to authenticated GitHub.com reads through gh.
  --demo          Show fictional sample data without scanning the machine.
  -h, --help      Show these options and exit.

Refresh reads the same roots. No fetch, checkout, file changes, or server controls.`;

function numberOption(value, name, max) {
  if (!/^[0-9]+$/.test(value) || Number(value) > max) {
    throw new Error('--' + name + ' must be a whole number from 0 to ' + max + '.');
  }
  return Number(value);
}

export function configFromArgs(args, cwd = process.cwd()) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      root: { type: 'string', multiple: true, default: [] },
      depth: { type: 'string', default: '3' },
      port: { type: 'string', default: '4747' },
      'no-servers': { type: 'boolean', default: false },
      prs: { type: 'boolean', default: false },
      demo: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false }
    }
  });
  if (values.help) return { help: true };
  const roots = [...values.root, ...positionals];
  if (values.demo && (values.prs || roots.length || values['no-servers'])) {
    throw new Error('Demo mode uses sample data only. Remove scan options or --demo.');
  }
  if (roots.some(path => !path.trim())) throw new Error('Specify a non-empty root directory.');
  return {
    roots: [...new Set((roots.length ? roots : [cwd]).map(path => resolve(cwd, path)))],
    depth: numberOption(values.depth, 'depth', 8),
    port: numberOption(values.port, 'port', 65535),
    demo: values.demo,
    prs: values.prs,
    servers: !values['no-servers']
  };
}
