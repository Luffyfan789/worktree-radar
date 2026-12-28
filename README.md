# Worktree Radar

[![Tests](https://github.com/Luffyfan789/worktree-radar/actions/workflows/test.yml/badge.svg)](https://github.com/Luffyfan789/worktree-radar/actions/workflows/test.yml)

**Which branch is serving port 3001?** When several coding agents are working in parallel, a directory name rarely tells the whole story. Worktree Radar puts each branch next to its checkout path, local changes, upstream position and listening ports. Search for `:3001` to find the checkout behind a running app.

![The demo dashboard groups branches under their repositories and aligns file changes, upstream counts and local ports](docs/dashboard.png)

## Run it locally

Use Node.js 22 or newer and a recent Git that supports `git worktree list --porcelain -z`. The dashboard has no runtime dependencies, build step, external fonts or sign-in. The demo works without Git, `lsof` or GitHub access.

```sh
git clone https://github.com/Luffyfan789/worktree-radar.git
cd worktree-radar
npm run demo
```

Open the URL printed in the terminal, normally [http://127.0.0.1:4747](http://127.0.0.1:4747). The demo contains 12 fictional worktrees in four repositories. It never scans your machine, and the sample ports are inactive.

Try `orbit :3001` in search. Open `feat/command-palette` to see why two staged files and three unstaged files count as four changed files. One file has edits in both places.

### Point it at your work

Replace `~/Code` with a folder of repositories or one checkout. The OS chooses a free port with `--port 0`, so the demo can stay open.

```sh
npm start -- --root ~/Code --port 0
```

With no arguments, `npm start` scans this project. You can also give the CLI multiple roots and a depth limit.

```sh
node radar.mjs --root ~/Code --root "$HOME/Client projects" --depth 3
node radar.mjs ~/Code/project-a ~/Code/project-b --no-servers --port 4748
node radar.mjs --help
```

Press **Ctrl+C** in Radar’s own terminal to exit. The dashboard cannot switch branches, reset worktrees, edit files or stop your servers.

## Find a checkout

The lines under each repository connect it to its registered worktrees. With just one checkout, the dashboard shows the commit, file counts, upstream and process details directly.

| Single checkout | Worktree details |
| --- | --- |
| ![A single fictional checkout serving a local port](docs/checkout.png) | ![Example branch details with separate staged, unstaged and untracked counts](docs/details.png) |

All screenshots use fictional repositories, paths, hashes and processes.

- **Search** across repositories, branches, paths, commit IDs, upstreams, process names, ports and pull request numbers. Every search term must match.
- **Filter** by status. Modified includes untracked files. Behind compares against the local tracking ref. Servers counts ports and shows checkouts with at least one listener.
- **Select a branch** to inspect conflicts or copy the full path or commit ID. In a live scan, a port link opens the loopback HTTP address in a new tab.
- **Refresh** for a new scan. Open scan settings to review roots or enable a one-minute refresh for this tab. It pauses while the tab is hidden or a dialog is open. Reloading resets this preference.

| Key | Action |
| --- | --- |
| `/` | Focus search |
| `J` or `K` | Move to the next or previous visible checkout |
| `Enter` | Inspect the focused branch |
| `R` | Refresh the scan |
| `Esc` | Clear the focused search or close a panel |
| `?` | Open the shortcut guide |

## Options

| Option | Behavior |
| --- | --- |
| `--root DIR` | Scan one folder or repository. Repeat for multiple roots. Positional directories also work. |
| `--depth N` | Descend 0–8 levels. Default 3. Zero checks only the supplied roots and their registered worktrees. |
| `--port N` | Bind to IPv4 loopback. Default 4747. Use 0 for a free port. |
| `--no-servers` | Skip listener detection. |
| `--prs` | Enable authenticated, read-only GitHub.com queries through the installed `gh` CLI. |
| `--demo` | Use only sample data. May be combined with `--port`. |

## How it works

A small Node HTTP server serves the interface from `public/`. A refresh requests one JSON snapshot. Concurrent requests share the same scan. Search and filters run in the tab.

| Component | Responsibility |
| --- | --- |
| [CLI](radar.mjs) and [configuration](lib/config.mjs) | Validate roots, depth, port and optional data sources before listening. |
| [Git collector](lib/git.mjs) | Find common Git directories, enumerate linked worktrees and parse porcelain v2 status. |
| [Listener collector](lib/listeners.mjs) | Join TCP listeners to worktree paths by process working directory. |
| [Optional GitHub integration](lib/prs.mjs) | Match eligible branches to open PRs through an authenticated local `gh`. |
| [Snapshot](lib/snapshot.mjs) and [HTTP](lib/http.mjs) | Combine results and warnings, serve fixed read routes and reject cross-origin reads. |
| [Browser model](public/model.js) and [view](public/app.js) | Group and filter checkouts, validate links and manage keyboard focus. |

### Limits and interpretation

**Discovery.** Radar finds ordinary checkouts, linked worktrees and bare repositories with registered checkouts. It de-duplicates by Git common directory. Directory traversal stops at a checkout, skips hidden folders and common dependency or build trees, and does not follow nested directory symlinks. Explicit roots may be aliases. Git’s registered worktrees can be outside a root. Pass a nested repository or submodule as a separate root to inspect it directly.

**Git status.** Counts come from NUL-delimited porcelain v2. A tracked file counts once even when it has both staged and unstaged edits. Conflicts count as tracked changes. Ignored files are omitted. Submodule commit changes count, while edits inside submodules are excluded. Stale, missing or inaccessible checkouts are shown as unavailable. A failed scan leaves the last successful snapshot visible with a warning.

Git hooks, filesystem monitors, optional locks, lazy fetches and external clean/process filters are disabled during status inspection. For files that use a filter such as Git LFS, comparing raw bytes with the index can produce extra changes or miss changes, even when the row says “Clean.” An asterisk and scan warning flag potentially affected changes that Radar can identify. A clean row has no changed paths to check for filters. Confirm unexpected counts with your normal Git tooling in a trusted checkout.

**Upstream.** Ahead and behind are relative to the tracking ref already on disk. Radar never fetches. “No upstream” indicates no configured tracking ref. “Unknown” means Git could not supply divergence counts, for example when the tracked branch is missing locally.

**Servers.** On macOS or Linux with `lsof` available, Radar matches the current user’s listening TCP sockets to the deepest worktree containing the process’s working directory. It considers loopback and wildcard binds, excludes its own process, and never probes ports. A listener may use HTTPS or another protocol. Links assume HTTP. Containers, forwarded ports, processes started outside the checkout, and restricted process information can prevent matches.

**Bounds.** A scan walks at most 4,096 directories, inspects up to 256 repository candidates and reports up to 512 checkouts. Git commands run with up to four workers, eight seconds and 8 MiB of output per command. Listener inspection is limited to 1,024 candidate processes, four seconds and 4 MiB per `lsof` command. Use narrower roots if a limit or timeout is reported.

### Optional pull requests

GitHub access is **off by default**. If you already have a current, authenticated GitHub CLI supporting `gh auth status --no-refresh` and want to query eligible GitHub.com origins, run

```sh
npm start -- --root ~/Code --prs --port 0
```

Radar checks the active GitHub.com account through `gh` and lists open pull requests by repository. It accepts a single literal GitHub.com `origin` using HTTPS, `git@github.com:` or `ssh://git@github.com/`. Credential-bearing URLs, URL rewrites, other hosts and cross-repository PRs are excluded. The first match for the tracked `origin` branch, or the local name when untracked, provides a number, draft indicator and link. No local branch names are sent as search terms. The lookup considers at most 24 eligible repositories and 100 open pull requests per origin within a 12-second budget. Refreshing with this flag repeats the lookup. A CLI or authorization failure leaves Git data available.

## Privacy and scope

- The server listens only on `127.0.0.1`. All assets ship locally. There are no analytics, accounts, external fonts or persistent scan files.
- The HTTP surface accepts only fixed read routes. The snapshot route checks the host, request header and browser origin. The browser cannot select arbitrary filesystem paths. These controls do not authenticate other local programs or people with access to this computer. Use a trusted machine and avoid public tunnels or port forwarding.
- The UI needs local repository names, checkout paths, branch and ref names, commit IDs, status counts and matched listener metadata. It does not return file contents, lists of changed filenames, process arguments, environment variables, raw Git remote URLs, authentication output or PR descriptions. Keep real dashboard screenshots private if paths or names are sensitive.
- Scan only trusted local checkouts. Use `--no-servers` to avoid process inspection. Only the explicit `--prs` option enables GitHub requests. Opening a link is a separate browser action.

## Development and verification

`npm test` runs the built-in Node test suite with disposable Git repositories, linked worktrees, a temporary loopback listener, HTTP checks and simulated GitHub CLI responses. It requires no GitHub credentials.

For browser tests, install the pinned development driver and use a locally installed Chrome. The integration suite needs Git and `lsof`. No test command downloads a browser.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run test:all
```

| Command | Coverage |
| --- | --- |
| `npm test` | Git status and discovery, TCP matching, API boundaries and optional PR behavior |
| `npm run test:art` | Byte-for-byte reproduction of the illustrated masthead |
| `npm run test:browser` | Real linked checkout and listener, filters, scan failures, refresh and network isolation |
| `npm run test:layout` | Narrow panes, desktop widths, enlarged text, long names, unavailable worktrees and local links |
| `npm run test:keyboard` | Navigation, delayed scans, clipboard failure and focus after a dialog closes |
| `npm run test:ui` | All three browser suites |

Set `CHROME_PATH` for a custom Chrome executable. With a Playwright WebKit build already installed, run `RADAR_BROWSER=webkit npm run test:ui`. Set `WEBKIT_PATH` if needed. Browser output stays in the ignored `test-results/` directory. Use only synthetic fixtures for public screenshots.

### What has been verified

- [GitHub Actions](.github/workflows/test.yml) runs the full suite on Ubuntu with Node 22 and Chrome. The same browser tests passed locally on macOS in Chrome and Playwright WebKit.
- A manual check with the authenticated GitHub CLI read this public repository’s empty PR list. The automated tests use simulated `gh` responses for matching open and draft PRs, excluding forks, and handling authentication or network failures. A live match against an open PR remains unverified.
- Windows, native Safari and containerized environments have not been tested.

## Troubleshooting

| Symptom | Next step |
| --- | --- |
| Port is busy | Start a fresh instance with `--port 0` and open the printed URL. |
| No worktrees found | Check the root and depth, or supply the exact checkout directory. |
| Git unavailable or scan failed | Check `git --version`, directory permissions and Git’s ownership checks. Retry on a smaller root. |
| Missing server | Check `lsof` availability and the process working directory. A socket bound only to a non-loopback interface is omitted. |
| Missing pull request | Check the `--prs` flag, the active GitHub CLI account and the repository’s literal origin. Fork PRs are intentionally excluded. |

## Artwork and licensing

The lookout illustration and icons ship as local SVG. Run `node scripts/illustration.mjs` to regenerate the masthead from its [drawing code](scripts/illustration.mjs). The project has no open-source license selected. The package is marked private to prevent accidental npm publication. [Playwright Core](https://github.com/microsoft/playwright) is an Apache-2.0 development dependency and is not bundled with the dashboard.
