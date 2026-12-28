# Worktree Radar

A local dashboard for the question “Which checkout was I working in, what changed, and where is it running?” Worktree Radar groups linked Git worktrees by repository, shows branch status and upstream divergence, and matches listening TCP ports to checkout directories.

![Worktree Radar with four fictional repositories and twelve worktrees](docs/dashboard.png)

## Start in under a minute

Use Node.js 22 or newer and a recent Git with `git worktree list --porcelain -z`. The app has **no runtime packages, build step, or external assets**. Run the following from this folder.

```sh
npm run demo
```

Open the loopback URL printed in the terminal, normally [http://127.0.0.1:4747](http://127.0.0.1:4747). Demo mode shows 12 fictional worktrees in four repositories. It does no Git, listener or GitHub inspection. The sample ports are inert.

To inspect your projects, use another terminal and supply a real parent folder or individual checkout. The example asks the OS for a free port so the demo can stay open.

```sh
npm start -- --root ~/Code --port 0
```

Without arguments, `npm start` scans the package directory. You can also use Node directly. Replace the example folders with paths on your machine.

```sh
node radar.mjs --root ~/Code --root "$HOME/Client projects" --depth 3
node radar.mjs ~/Code/project-a ~/Code/project-b --no-servers --port 4748
node radar.mjs --help
```

Use **Ctrl+C** in Radar’s own terminal when you are done. It has no controls for stopping other processes, deleting worktrees, switching branches, or changing files.

## Use the dashboard

- Choose a number in **Workspace overview** to filter the list. **Modified** includes untracked files. **Servers** counts listening ports and filters to worktrees with a listener.
- Search across repository names, branches, paths, commit IDs, upstreams, process names, ports and PR numbers. Combine terms such as `orbit :3001`. Use the status menu for conflicts, ahead, behind, untracked, locked, detached and unavailable checkouts.
- Select a branch for staged, unstaged, untracked and conflict counts. Copy the full checkout path or commit hash from the detail panel. A port link opens its loopback HTTP address in a new tab.
- Use **Refresh** for a new scan. The settings button shows the selected roots and lets you enable one-minute refresh for this tab. Automatic scans pause while the page is hidden or a dialog is open. Reloading resets the preference.
- Press `/` to search, `R` to refresh, or `Esc` to clear the focused search or close a dialog. Expand individual repositories or fold them all from the toolbar.

## Options

| Option | Behavior |
| --- | --- |
| `--root DIR` | Scan one folder or repository. Repeat for multiple roots. Positional directories also work. |
| `--depth N` | Descend 0–8 levels. Default 3. Zero checks only the supplied roots and their registered worktrees. |
| `--port N` | Bind to IPv4 loopback. Default 4747. Use 0 for a free port. |
| `--no-servers` | Skip listener detection. |
| `--prs` | Enable authenticated, read-only GitHub.com queries through the installed `gh` CLI. |
| `--demo` | Use only sample data. May be combined with `--port`. |

### How to read the results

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

## Tests

The unit and integration tests use the built-in Node test runner. They create disposable repositories, exercise real Git and local listeners, and simulate GitHub CLI responses. They require no GitHub credentials.

```sh
npm test
```

Browser checks use the pinned development-only `playwright-core` package and a locally installed Chrome. No browser download is triggered by the test command. A custom Chrome executable can be selected with `CHROME_PATH`.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run test:browser
npm run test:all
```

An installed Playwright WebKit build can also run the suite with `RADAR_BROWSER=webkit npm run test:browser`. Set `WEBKIT_PATH` if the executable is in a different location. The suite checks desktop and mobile layouts, filtering, focus restoration, refresh recovery, escaping, a real linked checkout and a temporary loopback listener. It blocks and reports off-origin page requests. Screenshots are written under the ignored `test-results/` directory.

## Troubleshooting

| Symptom | Next step |
| --- | --- |
| Port is busy | Start a fresh instance with `--port 0` and open the printed URL. |
| No worktrees found | Check the root and depth, or supply the exact checkout directory. |
| Git unavailable or scan failed | Check `git --version`, directory permissions and Git’s ownership checks. Retry on a smaller root. |
| Missing server | Check `lsof` availability and the process working directory. A socket bound only to a non-loopback interface is omitted. |
| Missing pull request | Check the `--prs` flag, the active GitHub CLI account and the repository’s literal origin. Fork PRs are intentionally excluded. |
