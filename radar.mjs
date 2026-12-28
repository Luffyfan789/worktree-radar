#!/usr/bin/env node
import { help, configFromArgs } from './lib/config.mjs';
import { createDashboard, listenLocal } from './lib/http.mjs';
import { snapshot } from './lib/snapshot.mjs';

async function main() {
  let config;
  try {
    config = configFromArgs(process.argv.slice(2));
  } catch (error) {
    console.error('Worktree Radar · ' + error.message + '\nRun node radar.mjs --help for usage.');
    process.exitCode = 2;
    return;
  }
  if (config.help) {
    console.log(help);
    return;
  }
  const server = createDashboard(() => snapshot(config));
  try {
    const url = await listenLocal(server, config.port);
    console.log('Worktree Radar · ' + url);
    const mode = config.demo ? 'Demo data only' : 'Read-only · ' + config.roots.length + ' scan root(s)';
    console.log(mode + (config.prs ? ' · GitHub PRs via gh' : '') + ' · Ctrl+C to exit');
  } catch (error) {
    const problem = error.code === 'EADDRINUSE'
      ? 'Port ' + config.port + ' is busy. Choose another port or use --port 0.'
      : 'Cannot listen on 127.0.0.1. Check the port and local network permissions.';
    console.error('Worktree Radar · ' + problem);
    process.exitCode = 1;
  }
}
await main();
