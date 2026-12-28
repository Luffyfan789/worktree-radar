import { icon } from './icons.js';
import { escapeText as e, filters, localEndpoint, matches, prEndpoint, selectTrees, summarize } from './model.js';

const $ = id => document.getElementById(id);
const labels = new Map(filters);
let data;
let currentGroups = [];
let busy = false;
let stale = false;
let auto = false;
let lastAttempt = 0;
let activeTree;
const collapsed = new Set();

for (const el of document.querySelectorAll('[data-icon]')) {
  el.innerHTML = icon(el.dataset.icon);
}

function count(n, singular, plural = singular + 's') {
  return n + ' ' + (n === 1 ? singular : plural);
}

function announce(message) {
  $('announce').textContent = message;
}

function renderMetrics() {
  const totals = data && summarize(data.repositories);
  const items = [
    ['all', 'branch', 'Worktrees', 'Show all worktrees'],
    ['modified', 'diff', 'Modified', 'Tracked changes or untracked files'],
    ['behind', 'behind', 'Behind', 'Behind the last locally known upstream'],
    ['servers', 'server', 'Servers', 'Worktrees with listening ports']
  ];
  $('metrics').innerHTML = items.map(([key, glyph, label, title]) => {
    const enabled = data && (key !== 'servers' || data.config.servers);
    const value = enabled ? totals[key] : '–';
    const caption = value === 1 && ['all', 'servers'].includes(key) ? label.slice(0, -1) : label;
    return `<button type="button" data-filter="${key}" class="metric ${key}" title="${enabled ? title : 'Unavailable'}" ${enabled ? '' : 'disabled'}>
        <span class="value">${value}</span>
        <span class="metric-label">${icon(glyph, 16)}${caption}</span>
      </button>`;
  }).join('');
}

function renderControls() {
  const previous = $('filter').value;
  const choices = filters.filter(([key]) =>
    (key !== 'pr' || data?.config.prs) && (key !== 'servers' || data?.config.servers));
  $('filter').replaceChildren(...choices.map(([key, label]) => new Option(label, key)));
  if (choices.some(([key]) => key === previous)) $('filter').value = previous;
}

function branchName(tree) {
  return tree.detached ? 'Detached HEAD' : tree.branch || 'Unknown branch';
}

function changes(tree) {
  if (tree.error) {
    return `<span class="negative" title="${e(tree.error)}">${icon('warning', 15)}${tree.prunable ? 'Stale' : 'Unavailable'}</span>`;
  }
  if (tree.conflicts > 0) {
    return `<span class="negative">${icon('warning', 15)}${count(tree.conflicts, 'conflict')}${tree.filteredChanges ? '*' : ''}</span>` +
      (tree.untracked ? `<span class="new">+${tree.untracked} new</span>` : '');
  }
  if (matches(tree, 'clean')) return `<span class="clean" title="No direct changes found with external Git filters disabled. Edits inside submodules are excluded.">${icon('clean', 15)}Clean</span>`;
  return (tree.changed ? `<span class="modified-text"><i></i>${tree.changed} changed${tree.filteredChanges ? '*' : ''}</span>` : '') +
    (tree.untracked ? `<span class="new">${tree.changed ? '+' : ''}${tree.untracked} ${tree.changed ? 'new' : 'untracked'}</span>` : '');
}

function sync(tree) {
  if (tree.error || tree.detached) return '<span class="blank" aria-label="Unavailable">—</span>';
  if (!tree.upstream) return '<span class="muted">No upstream</span>';
  if (tree.ahead === null || tree.behind === null) return '<span class="muted" title="The tracking ref may be missing locally.">Unknown</span>';
  if (!tree.ahead && !tree.behind) return `<span class="muted">${icon('sync', 16)}In sync</span>`;
  return (tree.ahead ? `<span class="ahead" aria-label="${tree.ahead} ahead">${icon('up', 15)}${tree.ahead}<span class="direction"> ahead</span></span>` : '') +
    (tree.behind ? `<span class="behind-text" aria-label="${tree.behind} behind">${icon('behind', 15)}${tree.behind}<span class="direction"> behind</span></span>` : '');
}

function serverTag(server) {
  const url = localEndpoint(server);
  const label = `<i></i>:${e(server.port)}`;
  if (!url || data.config.demo) {
    return `<span class="port" title="Sample server · ${e(server.process)}">${label}</span>`;
  }
  return `<a class="port" href="${e(url)}" target="_blank" rel="noopener noreferrer"
      title="Open ${e(url)} · ${e(server.process)}" aria-label="Open local port ${e(server.port)} over HTTP in a new tab">
      ${label}${icon('external', 13)}</a>`;
}

function prTag(pr) {
  const url = prEndpoint(pr);
  return url ? `<a class="pr" href="${e(url)}" target="_blank" rel="noopener noreferrer" title="View ${pr.isDraft ? 'draft' : 'open'} pull request on GitHub">
    ${icon('pr', 14)}${pr.isDraft ? 'Draft ' : ''}#${pr.number}${icon('external', 12)}</a>` : '';
}

function renderRow(tree, groupIndex) {
  const key = groupIndex + '-' + tree.treeIndex;
  const name = branchName(tree);
  const badges = [
    tree.primary ? '<span class="primary">Primary</span>' : '',
    tree.locked ? `<span class="locked" title="Locked" aria-label="Locked">${icon('lock', 14)}</span>` : '',
    tree.pr ? prTag(tree.pr) : ''
  ].join('');
  const branchIcon = tree.detached ? 'commit' : 'branch';
  const value = name + (tree.detached && tree.head ? ' · ' + tree.head.slice(0, 7) : '');
  const ports = tree.servers.slice(0, 1).map(serverTag).join('') +
    (tree.servers.length > 1 ? `<span class="more">+${tree.servers.length - 1}</span>` : '');
  return `<li class="row data-grid" data-key="${key}">
    <div class="identity">
      <span class="branch-icon">${icon(branchIcon, 17)}</span>
      <div class="branch-info">
        <div class="branch-line">
          <button class="row-button" type="button" data-tree="${key}" aria-haspopup="dialog"
            aria-label="Details for ${e(value)} at ${e(tree.label)}" title="${e(value)}">${e(value)}</button>${badges}
        </div>
        <span class="path" title="${e(tree.path)}">${e(tree.label)}</span>
      </div>
    </div>
    <div class="changes"><span class="sr-only">Changes </span>${changes(tree)}</div>
    <div class="sync" title="${e(tree.upstream || 'No upstream')}"><span class="sr-only">Upstream </span>${sync(tree)}</div>
    <div class="ports"><span class="sr-only">Servers </span>${ports || '<span class="blank">—</span>'}</div>
    <span class="open-row">${icon('right', 16)}</span>
  </li>`;
}

function renderGroup(repo) {
  const expanded = !collapsed.has(repo.path);
  const index = repo.groupIndex;
  const body = 'trees-' + index;
  const duplicate = data.repositories.some(other => other !== data.repositories[index] && other.name === repo.name);
  return `<section class="group" aria-labelledby="repo-${index}">
    <div class="group-head data-grid">
      <h3 id="repo-${index}">
        <button class="repo-button" type="button" data-repo="${index}" aria-expanded="${expanded}" aria-controls="${body}" title="${e(repo.label)}">
          <span class="repo-mark tone-${index % 5}">${icon('repo', 16)}</span>
          <span class="repo-name">${e(duplicate ? repo.label : repo.name)}</span>
          <span class="count">${repo.worktrees.length}</span>
          <span class="repo-caret">${icon('down', 15)}</span>
        </button>
      </h3>
      <span class="column">Changes</span><span class="column">Upstream</span><span class="column">Servers</span>
    </div>
    <ul id="${body}" ${expanded ? '' : 'hidden'}>${repo.worktrees.map(tree => renderRow(tree, index)).join('')}</ul>
  </section>`;
}

function emptyState(filtered) {
  if (filtered) return `<div class="empty">${icon('search', 30)}
    <h3>No matching worktrees</h3><p>Try a different branch, path or status.</p>
    <button class="secondary" type="button" data-clear>Clear filters</button></div>`;
  return `<div class="empty">${icon('folder', 32)}
    <h3>No worktrees found</h3><p>Check the scan roots and depth, then refresh. To scan a different folder, restart Radar with its path.</p>
    <code>npm start -- --root ~/Code</code><button type="button" class="secondary" data-settings>View scan roots</button></div>`;
}

function updateFold() {
  const expand = currentGroups.every(repo => collapsed.has(repo.path));
  const button = $('fold');
  button.disabled = currentGroups.length === 0;
  button.title = expand ? 'Expand all repositories' : 'Collapse all repositories';
  button.setAttribute('aria-label', button.title);
  button.innerHTML = icon(expand ? 'expand' : 'collapse');
}

function renderGroups() {
  if (!data) return;
  const filter = $('filter').value;
  const query = $('query').value.trim();
  const filtered = filter !== 'all' || query !== '';
  currentGroups = selectTrees(data.repositories, filter, query);
  const shown = currentGroups.reduce((sum, repo) => sum + repo.worktrees.length, 0);
  const total = summarize(data.repositories).all;
  $('selected-filter').textContent = labels.get(filter);
  $('filter').parentElement.classList.toggle('active', filter !== 'all');
  for (const metric of $('metrics').children) {
    const active = metric.dataset.filter === filter;
    metric.setAttribute('aria-pressed', String(active && (filter !== 'all' || !query)));
    metric.classList.toggle('active', active && filter !== 'all');
  }
  $('repo-heading').textContent = currentGroups.length === 1 ? 'Repository' : 'Repositories';
  $('repo-count').textContent = currentGroups.length;
  $('results-meta').hidden = !filtered || !shown;
  $('results-meta').innerHTML = `Showing ${shown} of ${total} worktrees <button type="button" data-clear>Clear filters</button>`;
  $('groups').innerHTML = currentGroups.length ? currentGroups.map(renderGroup).join('') : emptyState(total > 0);
  updateFold();
  announce(count(shown, 'worktree') + ' in ' + count(currentGroups.length, 'repository', 'repositories'));
}

function renderWarnings() {
  const warnings = data.warnings;
  const box = $('warnings');
  box.hidden = !warnings.length;
  if (!warnings.length) return;
  box.innerHTML = warnings.length === 1
    ? `<div class="warning-line">${icon('warning', 17)}<span>${e(warnings[0])}</span></div>`
    : `<details><summary>${count(warnings.length, 'scan warning')}</summary>
        <ul>${warnings.map(warning => `<li>${e(warning)}</li>`).join('')}</ul></details>`;
}


function openPanel(title, html, opener) {
  // Safari does not focus pointer-activated buttons. Give native dialogs a
  // concrete return target for both pointer and keyboard activation.
  opener?.focus({ preventScroll: true });
  $('panel-title').textContent = title;
  $('panel-body').innerHTML = html;
  $('panel').showModal();
  $('panel').scrollTop = 0;
  $('close').focus();
}

function openDetails(key) {
  if (!data || !key) return;
  const [group, index] = key.split('-').map(Number);
  const repo = data.repositories[group];
  const tree = repo.worktrees[index];
  activeTree = tree;
  const label = branchName(tree);
  const state = [
    tree.primary && 'Primary checkout', tree.locked && 'Locked', tree.detached && 'Detached',
    !tree.head && !tree.error && 'No commits'
  ].filter(Boolean);
  const details = [['Tracked changes', tree.changed], ['Staged', tree.staged],
    ['Unstaged', tree.unstaged], ['Untracked', tree.untracked], ['Conflicts', tree.conflicts]];
  const serverList = tree.servers.map(server => `<li>
    ${serverTag(server)}<span>${e(server.process)} <small>PID ${server.pid}</small></span></li>`).join('');
  openPanel('Worktree details', `
    <div class="dialog-identity">
      <p id="copy-hint" role="status" hidden></p>
      <span class="eyebrow">${icon('repo', 15)} ${e(repo.name)}</span>
      <h3>${icon(tree.detached ? 'commit' : 'branch', 20)}<bdi>${e(label)}</bdi></h3>
      ${state.length ? `<p>${state.join(' · ')}</p>` : ''}
      <div class="copy-line"><code>${e(tree.path)}</code><button class="square" type="button" data-copy="path" title="Copy path" aria-label="Copy worktree path">${icon('copy', 16)}</button></div>
      ${tree.head ? `<div class="copy-line"><code>${e(tree.head)}</code><button class="square" type="button" data-copy="head" title="Copy commit hash" aria-label="Copy commit hash">${icon('copy', 16)}</button></div>` : ''}
    </div>
    ${tree.error ? `<p class="error-text">${e(tree.error)} Check the worktree on disk, then refresh.</p>` : `
      <section class="info-section"><h3>Working tree</h3>
        <dl>${details.map(([name, n]) => `<div><dt>${name}</dt><dd>${n ?? '—'}</dd></div>`).join('')}</dl>
        <p>Tracked changes count each file once, even when it has both staged and unstaged edits. Edits inside submodules are excluded.</p>
        <p>Radar disables external Git filters. In projects that use them, this can show extra changes or miss changes, even on a clean row.</p>
        ${tree.filteredChanges ? '<p class="error-text">* One or more changes may depend on a filter. Confirm these counts with Git in a trusted checkout.</p>' : ''}
      </section>
      <section class="info-section"><h3>Upstream</h3>
        <div class="upstream-info"><code>${e(tree.upstream || 'Not configured')}</code>
        <div class="sync">${tree.upstream ? sync(tree) : ''}</div></div>
        ${tree.pr ? prTag(tree.pr) : ''}
        <p>Based on local tracking refs. Radar never runs a fetch.</p>
      </section>`}
    <section class="info-section"><h3>Development servers</h3>
      ${serverList ? `<ul class="server-list">${serverList}</ul>
        <p>${data.config.demo ? 'Sample ports are disabled in demo mode.' : 'These TCP listeners were matched by working directory. Links assume HTTP. No ports were probed.'}</p>`
        : `<p>${data.config.servers ? 'No matching listeners detected.' : 'Server detection is off.'}</p>`}
    </section>`, document.querySelector(`[data-tree="${key}"]`));
}

function settings(event) {
  if (!data) return;
  activeTree = undefined;
  const { roots, depth, demo, servers, prs } = data.config;
  openPanel('Scan settings', `<section class="info-section">
      <h3>${demo ? 'Demo workspace' : 'Scan roots'}</h3>
      <ul class="root-list">${roots.map(root => `<li>${icon('folder', 16)}<code>${e(root)}</code></li>`).join('')}</ul>
      ${demo ? '<p>All repositories, changes and ports are fictional. Run <code>npm start -- --root ~/Code</code> to inspect a real workspace.</p>'
        : `<p>Search depth is ${depth}. Registered worktrees can be outside these folders. To change roots, restart with <code>--root &lt;folder&gt;</code>.</p>`}
    </section>
    <section class="info-section">
      <h3>Refresh</h3>
      <label class="switch-row"><span>Refresh every minute</span>
        <input type="checkbox" id="auto" ${auto ? 'checked' : ''}></label>
      <p>Only while this tab is visible and no panel is open. This choice lasts until the page reloads.${prs ? ' Refresh includes GitHub requests.' : ''}</p>
    </section>
    <section class="info-section">
      <h3>Data sources</h3>
      <dl><div><dt>Local Git</dt><dd>${demo ? 'Sample' : 'Read-only'}</dd></div>
      <div><dt>TCP listeners</dt><dd>${demo ? 'Sample' : servers ? 'Passive' : 'Off'}</dd></div>
      <div><dt>GitHub pull requests</dt><dd>${prs ? 'On via gh' : 'Off'}</dd></div></dl>
      <p>Git checks each checkout directly. It includes submodule commit changes and skips edits inside submodules. To inspect one, add its directory as a separate scan root.</p>
      <p>External Git filters are disabled. For filtered files, confirm unexpected changes or a clean result with your normal Git tools.</p>
      <p>${prs ? 'The local GitHub CLI reads open pull requests from eligible GitHub.com origins.' : 'No GitHub requests. Use --prs at startup to opt in with an authenticated GitHub CLI.'}</p>
    </section>
    <section class="info-section">
      <h3>Keyboard shortcuts</h3>
      <dl><div><dt>Search worktrees</dt><dd><kbd>/</kbd></dd></div>
        <div><dt>Refresh</dt><dd><kbd>R</kbd></dd></div>
        <div><dt>Clear search or close panel</dt><dd><kbd>Esc</kbd></dd></div></dl>
    </section>`, event?.currentTarget);
}

function timestamp() {
  if (!data || busy) return;
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(data.scannedAt)) / 1000));
  const ago = seconds < 10 ? 'just now' : seconds < 60 ? seconds + 's ago' :
    seconds < 3600 ? Math.floor(seconds / 60) + 'm ago' : Math.floor(seconds / 3600) + 'h ago';
  $('updated').textContent = (stale ? 'Last successful scan ' : 'Updated ') + ago;
  $('updated').dateTime = data.scannedAt;
  $('updated').title = new Date(data.scannedAt).toLocaleString();
}

async function refresh() {
  if (busy) return;
  busy = true;
  lastAttempt = Date.now();
  $('refresh').disabled = true;
  $('updated').textContent = 'Scanning…';
  $('groups').setAttribute('aria-busy', 'true');
  announce('Scanning worktrees');
  const focused = document.activeElement;
  const previousPath = focused?.dataset.tree && focused.closest('.row')?.querySelector('.path')?.title;
  try {
    const response = await fetch('/api/snapshot', {
      headers: { 'X-Radar-Request': '1' },
      cache: 'no-store', signal: AbortSignal.timeout(90000)
    });
    if (!response.ok) throw new Error('scan');
    const next = await response.json();
    if (!Array.isArray(next.repositories) || !next.config) throw new Error('scan');
    data = next;
    stale = false;
    $('problem').hidden = true;
    $('preferences').disabled = false;
    $('roots').disabled = false;
    const { demo, roots } = data.config;
    $('mode').hidden = false;
    $('mode').textContent = demo ? 'Demo data' : 'Local only';
    if (data.config.prs) $('mode').textContent = 'Local + GitHub';
    $('mode').classList.toggle('demo', demo);
    $('roots').children[1].textContent = roots.length === 1 ? roots[0] : count(roots.length, 'scan root');
    $('roots').title = 'View scan roots · ' + roots.join(' · ');
    $('summary').textContent = count(data.repositories.length, 'repository', 'repositories') +
      ' · ' + count(summarize(data.repositories).all, 'worktree') +
      (demo ? ' · Sample data' : ' · Scanned in ' + (data.durationMs / 1000).toFixed(2) + 's');
    renderMetrics();
    renderControls();
    renderWarnings();
    renderGroups();
    if (previousPath && !focused.isConnected && !$('panel').open) {
      const match = [...document.querySelectorAll('.row')].find(row => row.querySelector('.path').title === previousPath);
      (match?.querySelector('button') || $('query')).focus({ preventScroll: true });
    }
  } catch (error) {
    stale = true;
    $('problem').hidden = false;
    const message = error.name === 'TimeoutError' ? 'The scan timed out. Try a smaller scan root.'
      : error.message === 'scan' ? 'Scan failed. Check Git and read access to the scan roots.'
      : 'Radar is offline. Check that the local server is running.';
    $('problem').innerHTML = `<div class="warning-line">${icon('warning', 18)}
      <span>${message} ${data ? 'Showing the last successful scan.' : ''}</span>
      <button type="button" data-retry>Try again</button></div>`;
    if (!data) {
      $('groups').replaceChildren();
      $('updated').textContent = 'Scan failed';
    }
  } finally {
    $('refresh').disabled = false;
    $('groups').setAttribute('aria-busy', 'false');
    busy = false;
    timestamp();
  }
}

function changeFilter(value) {
  $('filter').value = value;
  collapsed.clear();
  renderGroups();
}

function reset() {
  $('query').value = '';
  changeFilter('all');
  $('query').focus();
}

$('refresh').addEventListener('click', refresh);
$('preferences').addEventListener('click', settings);
$('roots').addEventListener('click', settings);
$('close').addEventListener('click', () => $('panel').close());
$('panel').addEventListener('click', event => {
  if (event.target !== $('panel')) return;
  const rect = $('panel').getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $('panel').close();
});
$('panel').addEventListener('change', event => {
  if (event.target.id === 'auto') {
    auto = event.target.checked;
    lastAttempt = Date.now();
  }
});
$('query').addEventListener('input', () => {
  collapsed.clear();
  renderGroups();
});
$('filter').addEventListener('change', event => changeFilter(event.target.value));
$('fold').addEventListener('click', () => {
  const expand = currentGroups.every(repo => collapsed.has(repo.path));
  for (const repo of currentGroups) {
    if (expand) collapsed.delete(repo.path);
    else collapsed.add(repo.path);
  }
  renderGroups();
});

document.addEventListener('click', async event => {
  const target = event.target;
  if (target.closest('a')) return;
  const action = target.closest('button');
  if (action?.hasAttribute('data-clear')) return reset();
  if (action?.hasAttribute('data-retry')) return refresh();
  if (action?.hasAttribute('data-settings')) return settings({ currentTarget: action });
  if (action?.hasAttribute('data-tree')) return openDetails(action.dataset.tree);
  if (action?.dataset.filter) {
    const key = action.dataset.filter;
    if (key === 'all') $('query').value = '';
    changeFilter(key === $('filter').value ? 'all' : key);
  } else if (action?.dataset.copy && activeTree) {
    try {
      await navigator.clipboard.writeText(activeTree[action.dataset.copy]);
      action.innerHTML = icon('check', 16);
      setTimeout(() => { action.innerHTML = icon('copy', 16); }, 1400);
      announce('Copied');
    } catch {
      const range = document.createRange();
      range.selectNodeContents(action.previousElementSibling);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      action.title = 'Selection ready to copy';
      const hint = $('copy-hint');
      hint.hidden = false;
      hint.textContent = 'Selection ready. Press ⌘C or Ctrl+C to copy.';
    }
  } else if (action?.hasAttribute('data-repo')) {
    const repo = data.repositories[Number(action.dataset.repo)];
    const collapse = !collapsed.has(repo.path);
    if (collapse) collapsed.add(repo.path);
    else collapsed.delete(repo.path);
    action.setAttribute('aria-expanded', String(!collapse));
    $(action.getAttribute('aria-controls')).hidden = collapse;
    updateFold();
  } else if (target.closest('.row') && !window.getSelection()?.toString()) {
    openDetails(target.closest('.row').dataset.key);
  }
});

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || $('panel').open) return;
  if (event.target === $('query') && event.key === 'Escape') {
    event.preventDefault();
    $('query').value = '';
    renderGroups();
    $('query').blur();
    return;
  }
  if (event.target.matches('input, select, textarea, [contenteditable]')) return;
  if (event.key === '/') {
    event.preventDefault();
    $('query').focus();
  } else if (event.key.toLowerCase() === 'r') {
    event.preventDefault();
    refresh();
  }
});

setInterval(() => {
  if (document.hidden) return;
  timestamp();
  if (auto && !$('panel').open && Date.now() - lastAttempt >= 60000) refresh();
}, 2000);
renderControls();
renderMetrics();
refresh();
