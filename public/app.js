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
let panelOpener;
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
        <span class="metric-label">${icon(glyph, 16)}${key === 'all' ? 'All' : caption}</span><span class="value">${value}</span>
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
  return (tree.changed ? `<span class="modified-text">${tree.changed} changed${tree.filteredChanges ? '*' : ''}</span>` : '') +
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

function listenerNote(tree) {
  if (!data.config.servers) return 'Server detection is off.';
  if (tree.error || tree.prunable) return 'This checkout could not be checked for servers.';
  return 'No matching listeners detected.';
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


function quickCopy(key, field, label) {
  return `<button class="quick-copy" data-checkout="${key}" data-copy="${field}"
    aria-label="Copy ${label}" title="Copy ${label}" type="button">${icon('copy', 15)}</button>`;
}

function primaryFlags(tree) {
  return [
    tree.primary ? '<span class="primary">Primary</span>' : '',
    tree.locked ? `<span class="locked" title="Locked" aria-label="Locked">${icon('lock', 14)}</span>` : '',
    tree.pr ? prTag(tree.pr) : ''
  ].join('');
}

function branchButton(tree, key) {
  const value = branchName(tree) + (tree.detached && tree.head ? ' · ' + tree.head.slice(0, 7) : '');
  return `<button class="row-button" type="button" data-tree="${key}" aria-haspopup="dialog"
    aria-label="Details for ${e(value)} at ${e(tree.label)}" title="${e(value)}">${e(value)}</button>`;
}

function node(tree) {
  const state = tree.error || tree.conflicts ? 'problem' : matches(tree, 'modified') ? 'modified' : 'ready';
  return `<span class="node ${state}" aria-hidden="true"></span>`;
}

// When a workspace contains only one checkout, its most useful details
// fit on the page. Keep a filtered multi-checkout index stable as users type.
function renderSingle(tree, key) {
  const ports = tree.servers.map(server =>
    `<li class="listener"><span class="listener-name">${icon('activity', 18)}<bdi>${e(server.process)}</bdi>
      <small>PID ${server.pid}</small></span>${serverTag(server)}</li>`).join('');
  const fileSummary = [['staged', tree.staged], ['unstaged', tree.unstaged], ['untracked', tree.untracked]];
  const tracking = tree.upstream
    ? `<span class="remote">${e(tree.upstream)}</span>${sync(tree)}` : sync(tree);
  return `<li class="row single" data-key="${key}">
    <div class="single-top">
      ${node(tree)}
      <div class="branch-line">${branchButton(tree, key)}${primaryFlags(tree)}</div>
      <div class="changes">${changes(tree)}</div>
      <div class="address"><code class="path" title="${e(tree.path)}">${e(tree.label)}</code>
        ${quickCopy(key, 'path', 'worktree path')}</div>
    </div>
    <div class="sheet">
      <div class="checkout">
        ${tree.error ? `<p class="error-text">${e(tree.error)}</p>` : ''}
        <dl class="ledger">
          <div><dt>Commit</dt><dd>${tree.head
            ? `<code title="${e(tree.head)}">${e(tree.head.slice(0, 9))}</code>${quickCopy(key, 'head', 'commit hash')}`
            : (tree.error ? 'Unavailable' : 'No commits')}</dd></div>
          <div><dt>Upstream</dt><dd class="sync">${tracking}</dd></div>
          ${tree.error ? '' : `<div><dt>Files</dt><dd class="files">${fileSummary.map(([label, n]) =>
            `<span>${n} ${label}</span>`).join('')}</dd></div>`}
        </dl>
      </div>
      <div class="listeners">
        <h4>${ports ? count(tree.servers.length, 'local server') : 'Development servers'}</h4>
        ${ports ? `<ul>${ports}</ul>` : `<p>${listenerNote(tree)}</p>`}
      </div>
    </div>
    <button type="button" class="inspect" data-tree="${key}" aria-haspopup="dialog">
      Worktree details ${icon('right', 15)}
    </button>
  </li>`;
}

function renderRow(tree, groupIndex, solo) {
  const key = groupIndex + '-' + tree.treeIndex;
  if (solo) return renderSingle(tree, key);
  const ports = tree.servers.slice(0, 1).map(serverTag).join('') +
    (tree.servers.length > 1 ? `<span class="more">+${tree.servers.length - 1}</span>` : '');
  return `<li class="row data-grid" data-key="${key}">
    <div class="identity">
      ${node(tree)}
      <div class="branch-info">
        <div class="branch-line">${branchButton(tree, key)}${primaryFlags(tree)}</div>
        <div class="address"><span class="path" title="${e(tree.path)}">${e(tree.label)}</span>
          ${quickCopy(key, 'path', 'worktree path for ' + e(branchName(tree)))}</div>
      </div>
    </div>
    <div class="changes"><span class="sr-only">Changes </span>${changes(tree)}</div>
    <div class="sync" title="${e(tree.upstream || 'No upstream')}"><span class="sr-only">Upstream </span>${sync(tree)}</div>
    <div class="ports"><span class="sr-only">Servers </span>${ports || '<span class="blank">—</span>'}</div>
    <span class="open-row">${icon('right', 16)}</span>
  </li>`;
}

function renderGroup(repo, solo) {
  const expanded = !collapsed.has(repo.path);
  const index = repo.groupIndex;
  const body = 'trees-' + index;
  const duplicate = data.repositories.some(other => other !== data.repositories[index] && other.name === repo.name);
  return `<section class="group${solo ? ' solo' : ''}" aria-labelledby="repo-${index}">
    <div class="group-head data-grid">
      <h3 id="repo-${index}">
        <button class="repo-button" type="button" data-repo="${index}" aria-expanded="${expanded}" aria-controls="${body}" title="${e(repo.label)}">
          <span class="repo-mark">${icon('branch', 20)}</span>
          <span class="repo-name">${e(duplicate ? repo.label : repo.name)}</span>
          ${solo ? '' : `<span class="count">${repo.worktrees.length}</span>`}
          <span class="repo-caret">${icon('down', 15)}</span>
        </button>
      </h3>
      ${solo ? '' : '<span class="column">Changes</span><span class="column">Upstream</span><span class="column">Servers</span>'}
    </div>
    <ul id="${body}" ${expanded ? '' : 'hidden'}>${repo.worktrees.map(tree => renderRow(tree, index, solo)).join('')}</ul>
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
  $('metrics').hidden = total < 2;
  $('fold').hidden = data.repositories.length < 2;
  $('worktrees').classList.toggle('one', total === 1);
  $('results-meta').hidden = !filtered || !shown;
  $('results-meta').innerHTML = `Showing ${shown} of ${total} worktrees <button type="button" data-clear>Clear filters</button>`;
  $('groups').innerHTML = currentGroups.length ? currentGroups.map(repo => renderGroup(repo, total === 1)).join('') : emptyState(total > 0);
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
  panelOpener = opener;
  opener?.focus({ preventScroll: true });
  $('panel-title').textContent = title;
  $('panel-body').innerHTML = html;
  $('panel').showModal();
  $('panel').scrollTop = 0;
  $('close').focus();
}

function openDetails(key, opener) {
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
        : `<p>${listenerNote(tree)}</p>`}
    </section>`, opener ?? document.querySelector(`[data-tree="${key}"]`));
}


const shortcutGuide = `<section class="info-section keys">
  <dl>
    <div><dt>Search worktrees</dt><dd><kbd>/</kbd></dd></div>
    <div><dt>Next or previous worktree</dt><dd><kbd>J</kbd> <kbd>K</kbd></dd></div>
    <div><dt>Inspect focused worktree</dt><dd><kbd>Enter</kbd></dd></div>
    <div><dt>Refresh</dt><dd><kbd>R</kbd></dd></div>
    <div><dt>Clear search or close panel</dt><dd><kbd>Esc</kbd></dd></div>
    <div><dt>Keyboard shortcuts</dt><dd><kbd>?</kbd></dd></div>
  </dl>
</section>`;

function shortcuts() {
  if (!data || $('panel').open) return;
  activeTree = undefined;
  const opener = document.activeElement === document.body ? $('shortcuts') : document.activeElement;
  openPanel('Keyboard shortcuts', shortcutGuide, opener);
}

function stepTree(dir) {
  const list = [...document.querySelectorAll('.group > ul:not([hidden]) .row-button')];
  if (!list.length) return;
  const row = document.activeElement.closest('.row');
  const index = list.indexOf(row?.querySelector('.row-button'));
  const next = index === -1 ? (dir > 0 ? 0 : list.length - 1) : (index + dir + list.length) % list.length;
  list[next].focus({ preventScroll: true });
  list[next].closest('.row').scrollIntoView({ block: 'nearest' });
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
    <h3 class="key-title">Keyboard shortcuts</h3>${shortcutGuide}`, event?.currentTarget);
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

// Capture focus at response time. A slow scan must never interrupt a search
// or a dialog the user has opened since it started.
function rememberFocus() {
  const button = $('panel').open ? panelOpener : document.activeElement;
  if (!button || !data) return;
  const path = button.closest('.row')?.querySelector('.path')?.title;
  const repo = data.repositories[button.dataset.repo]?.path;
  const metric = button.dataset.filter;
  if (!path && !repo && !metric) return;
  return () => {
    let target;
    if (path) {
      const row = [...document.querySelectorAll('.row')].find(row => row.querySelector('.path').title === path);
      if (button.dataset.copy) target = row?.querySelector(`[data-copy="${button.dataset.copy}"]`);
      if (button.matches('.inspect')) target = row?.querySelector('.inspect');
      if (button.matches('a.port, a.pr')) target = [...row?.querySelectorAll('a') ?? []].find(link => link.href === button.href);
      target ??= row?.querySelector('.row-button');
    } else if (repo) {
      target = [...document.querySelectorAll('.repo-button')].find(el => data.repositories[el.dataset.repo]?.path === repo);
    } else {
      target = $('metrics').querySelector(`[data-filter="${metric}"]`);
    }
    if (!target || target.disabled || target.closest('[hidden]')) target = $('query');
    if ($('panel').open) panelOpener = target;
    else target.focus({ preventScroll: true });
  };
}

async function refresh() {
  if (busy) return;
  busy = true;
  lastAttempt = Date.now();
  $('refresh').disabled = true;
  $('updated').textContent = 'Scanning…';
  $('groups').setAttribute('aria-busy', 'true');
  announce('Scanning worktrees');
  try {
    const response = await fetch('/api/snapshot', {
      headers: { 'X-Radar-Request': '1' },
      cache: 'no-store', signal: AbortSignal.timeout(90000)
    });
    if (!response.ok) throw new Error('scan');
    const next = await response.json();
    if (!Array.isArray(next.repositories) || !next.config) throw new Error('scan');
    const restore = rememberFocus();
    data = next;
    stale = false;
    $('problem').hidden = true;
    $('preferences').disabled = false;
    $('roots').disabled = false;
    $('shortcuts').disabled = false;
    const { demo, roots } = data.config;
    $('mode').hidden = false;
    $('mode').textContent = demo ? 'Demo data' : 'Local only';
    if (data.config.prs) $('mode').textContent = 'Local + GitHub';
    $('mode').classList.toggle('demo', demo);
    $('roots').children[1].textContent = roots.length === 1 ? roots[0] : count(roots.length, 'scan root');
    $('roots').setAttribute('aria-label', 'View scan roots · ' + roots.join(' · '));
    $('roots').title = 'View scan roots · ' + roots.join(' · ');
    $('summary').textContent = count(data.repositories.length, 'repository', 'repositories') +
      ' · ' + count(summarize(data.repositories).all, 'worktree') +
      (demo ? ' · Sample data' : ' · Scanned in ' + (data.durationMs / 1000).toFixed(2) + 's');
    renderMetrics();
    renderControls();
    renderWarnings();
    renderGroups();
    restore?.();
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

$('shortcuts').addEventListener('click', shortcuts);
$('refresh').addEventListener('click', refresh);
$('preferences').addEventListener('click', settings);
$('roots').addEventListener('click', settings);
$('close').addEventListener('click', () => $('panel').close());
$('panel').addEventListener('close', () => {
  if ($('panel').open) return;
  // A refresh can replace the original button while the dialog is open.
  // WebKit may still report the hidden close button during this event.
  if (document.activeElement === document.body || $('panel').contains(document.activeElement)) {
    panelOpener?.focus({ preventScroll: true });
  }
  panelOpener = undefined;
});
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
  let action = target.closest('button');
  if (action?.hasAttribute('data-clear')) return reset();
  if (action?.hasAttribute('data-retry')) return refresh();
  if (action?.hasAttribute('data-settings')) return settings({ currentTarget: action });
  if (action?.hasAttribute('data-tree')) return openDetails(action.dataset.tree, action);
  if (action?.dataset.filter) {
    const key = action.dataset.filter;
    if (key === 'all') $('query').value = '';
    changeFilter(key === $('filter').value ? 'all' : key);
  } else if (action?.dataset.copy) {
    const key = action.dataset.checkout;
    const [group, index] = key ? key.split('-').map(Number) : [];
    const tree = key ? data.repositories[group]?.worktrees[index] : activeTree;
    if (!tree || !['path', 'head'].includes(action.dataset.copy)) return;
    action.dataset.originalTitle ??= action.title;
    const size = key ? 15 : 16;
    try {
      await navigator.clipboard.writeText(tree[action.dataset.copy]);
      action.innerHTML = icon('check', size);
      action.title = 'Copied';
      clearTimeout(action.feedbackTimer);
      action.feedbackTimer = setTimeout(() => {
        action.innerHTML = icon('copy', size);
        action.title = action.dataset.originalTitle;
      }, 1400);
      announce('Copied');
    } catch {
      if (!action.isConnected || (key ? $('panel').open : !$('panel').open)) return;
      if (key) {
        openDetails(key, action);
        action = $('panel').querySelector('[data-copy="' + action.dataset.copy + '"]');
      }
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
  } else if (target.closest('.row:not(.single)') && !window.getSelection()?.toString()) {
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
  } else if (event.key === '?' && !event.repeat) {
    event.preventDefault();
    shortcuts();
  } else if (event.key === 'j' || event.key === 'k') {
    event.preventDefault();
    stepTree(event.key === 'j' ? 1 : -1);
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
