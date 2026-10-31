// The shell: routing, the sidebar, the command palette and keyboard shortcuts.
// Each page is a module with render(view, params) that may return a cleanup.

import { api, h, icon, post, toast, reportError, noteHref, debounce, ago, plural, fill, showTip, hideTip, openMenu } from './lib.js';
import { store, on, loadVault, loadNotes } from './store.js';
import { focusEngine } from './pages/focus.js';
import today from './pages/today.js';
import tasks from './pages/tasks.js';
import journal from './pages/journal.js';
import habits from './pages/habits.js';
import notes from './pages/notes.js';
import focus from './pages/focus.js';
import coding from './pages/coding.js';
import servers from './pages/servers.js';

const PAGES = [
  { id: 'today', label: 'Today', icon: 'today', key: 't', page: today },
  { id: 'tasks', label: 'Tasks', icon: 'tasks', key: 'k', page: tasks },
  { id: 'journal', label: 'Journal', icon: 'journal', key: 'j', page: journal },
  { id: 'habits', label: 'Habits', icon: 'habits', key: 'h', page: habits },
  { id: 'notes', label: 'Notes', icon: 'notes', key: 'n', page: notes },
  { section: 'Signals' },
  { id: 'focus', label: 'Focus', icon: 'focus', key: 'f', page: focus },
  { id: 'coding', label: 'Coding', icon: 'coding', key: 'c', page: coding },
  { id: 'servers', label: 'Servers', icon: 'servers', key: 's', page: servers },
];
const ROUTES = PAGES.filter((p) => p.id);

const view = document.getElementById('view');
const app = document.getElementById('app');
let cleanup = null;
let currentId = null;

/* ---------- routing ---------- */

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [id, ...rest] = raw.split('/');
  return { id: ROUTES.some((r) => r.id === id) ? id : 'today', rest: rest.map(decodeURIComponent) };
}

export function navigate(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

function route() {
  const { id, rest } = parseHash();
  const entry = ROUTES.find((r) => r.id === id);
  // Pages that understand sub-paths (a note, a journal day) handle them
  // without a full re-render when the page itself has not changed.
  if (id === currentId && entry.page.update && entry.page.update(rest) !== false) {
    paintNav(id);
    return;
  }
  if (typeof cleanup === 'function') cleanup();
  cleanup = null;
  currentId = id;
  view.textContent = '';
  view.scrollTop = 0;
  window.scrollTo(0, 0);
  document.title = entry.label + ' · Daily Driver';
  document.getElementById('mobile-title').textContent = entry.label;
  paintNav(id);
  closeMenu();
  try {
    cleanup = entry.page.render(view, rest);
  } catch (error) {
    reportError(error);
  }
}

/* ---------- sidebar ---------- */

const nav = document.getElementById('nav');
function buildNav() {
  nav.textContent = '';
  for (const item of PAGES) {
    if (item.section) { nav.append(h('div', { class: 'nav-section' }, item.section)); continue; }
    nav.append(h('a', { class: 'nav-link', href: '#/' + item.id, dataset: { id: item.id, tip: item.label } },
      icon(item.icon), h('span', { class: 'nav-label' }, item.label),
      h('span', { class: 'count', hidden: true }),
      h('span', { class: 'hint' }, 'g ' + item.key)));
  }
}

function paintNav(id) {
  nav.querySelectorAll('.nav-link').forEach((link) => {
    if (link.dataset.id === id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function paintSync() {
  const box = document.getElementById('sync-status');
  const text = box.querySelector('.sync-text');
  const vault = store.vault;
  box.className = 'sync';
  if (!vault || !vault.configured) {
    text.textContent = 'No vault connected';
    box.title = 'Set NOTES_DIR to your Obsidian vault';
    return;
  }
  const sync = vault.sync || {};
  if (!sync.enabled) {
    box.classList.add('ok');
    text.textContent = vault.name + ' · local';
    box.title = 'Reading ' + vault.name + ' straight from disk. Git sync is off.';
  } else if (sync.error) {
    box.classList.add('error');
    text.textContent = vault.name + ' · sync failed';
    box.title = sync.error;
  } else if (sync.pending) {
    box.classList.add('pending');
    text.textContent = vault.name + ' · ' + plural(sync.pending, 'change') + ' to push';
    box.title = 'Committed and pushed once edits go quiet';
  } else {
    box.classList.add('ok');
    text.textContent = vault.name + ' · synced ' + ago(sync.last_pull_at);
    box.title = 'Last pull ' + ago(sync.last_pull_at) + ', last push ' + ago(sync.last_push_at) + '. Click to sync now.';
  }
}

document.getElementById('sync-status').addEventListener('click', syncNow);
async function syncNow() {
  if (!store.vault || !store.vault.sync || !store.vault.sync.enabled) return;
  try {
    toast('Syncing notes…');
    store.vault.sync = await post('/api/vault/sync', {});
    paintSync();
    toast(store.vault.sync.error ? store.vault.sync.error : 'Notes are in sync.', store.vault.sync.error ? 'error' : '');
    if (!store.vault.sync.error) route();
  } catch (error) { reportError(error); }
}

/* ---------- collapsible sidebar ---------- */

// Collapsed, the sidebar is an icon rail. The choice is remembered per browser
// and applied before first paint by the inline script in index.html.
const root = document.documentElement;
const sidebar = document.getElementById('sidebar');
const sidebarToggle = document.getElementById('sidebar-toggle');
const wideScreen = matchMedia('(min-width: 861px)');

function sidebarCollapsed() { return root.dataset.sidebar === 'collapsed'; }
function paintSidebarToggle() {
  const collapsed = sidebarCollapsed();
  sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
  sidebarToggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
  sidebarToggle.title = (collapsed ? 'Expand' : 'Collapse') + ' sidebar ([)';
}
export function toggleSidebar() {
  if (sidebarCollapsed()) delete root.dataset.sidebar;
  else root.dataset.sidebar = 'collapsed';
  try { localStorage.setItem('dd-sidebar', sidebarCollapsed() ? 'collapsed' : 'open'); } catch (error) { /* per-tab only */ }
  hideTip();
  paintSidebarToggle();
}
sidebarToggle.addEventListener('click', toggleSidebar);

// With the labels gone, each icon names itself on hover and focus.
function railTip(event) {
  const target = event.target.closest('[data-tip]');
  if (!target || !sidebar.contains(target) || !sidebarCollapsed() || !wideScreen.matches) return;
  showTip(target, target.dataset.tip, 'right');
}
sidebar.addEventListener('mouseover', railTip);
sidebar.addEventListener('focusin', railTip);
sidebar.addEventListener('mouseout', (event) => {
  const target = event.target.closest('[data-tip]');
  if (target && !target.contains(event.relatedTarget)) hideTip();
});
sidebar.addEventListener('focusout', hideTip);

/* ---------- profile ---------- */

const me = window.DD_PROFILE || {};
const everyone = window.DD_PROFILES || [];

function avatar(profile) {
  return h('span', { class: 'persona', style: '--avatar: ' + profile.color, 'aria-hidden': 'true' }, profile.emoji || profile.initial);
}
function switchTo(profile) { location.assign('/logout?profile=' + encodeURIComponent(profile.id)); }
function signOut() { location.assign('/logout'); }

document.getElementById('profile-btn').addEventListener('click', (event) => {
  hideTip();
  const items = ['Signed in as ' + me.name];
  for (const other of everyone) {
    if (other.id !== me.id) items.push([h('span', { class: 'menu-row' }, avatar(other), 'Switch to ' + other.name), () => switchTo(other)]);
  }
  items.push([h('span', { class: 'menu-row' }, icon('logout'), everyone.length > 1 ? 'Sign out' : 'Sign out and disconnect accounts'), signOut]);
  openMenu(event.currentTarget, items);
});

/* ---------- starter notes ---------- */

// A new person's notes repo can start out empty. Rather than every page
// failing on a missing tasks.md, offer to lay down the few files it reads.
const banner = document.getElementById('vault-banner');
const bannerKey = 'dd-starter-dismissed-' + (me.id || 'default');
function paintBanner() {
  const vault = store.vault;
  const missing = vault && vault.configured ? vault.missing || [] : [];
  let dismissed = false;
  try { dismissed = localStorage.getItem(bannerKey) === missing.join(','); } catch (error) { /* show it */ }
  banner.hidden = !missing.length || dismissed;
  if (banner.hidden) return;
  document.getElementById('vault-banner-text').textContent = missing.length >= 3
    ? 'This notes vault is empty. Start it with a task list, an inbox and a daily template?'
    : 'Your vault has no ' + missing.join(' or ') + ' yet. Create a starter one?';
}
document.getElementById('vault-banner-action').addEventListener('click', async () => {
  try {
    const result = await post('/api/vault/scaffold', {});
    toast('Created ' + plural(result.created.length, 'starter file') + '.');
    await loadVault();
    route();
  } catch (error) { reportError(error); }
});
banner.append(h('button', {
  class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss', title: 'Not now',
  onclick: () => {
    try { localStorage.setItem(bannerKey, (store.vault.missing || []).join(',')); } catch (error) { /* per-tab only */ }
    banner.hidden = true;
  },
}, icon('x')));

function closeMenu() {
  app.classList.remove('menu-open');
  document.getElementById('scrim').hidden = true;
}
document.getElementById('menu-toggle').addEventListener('click', () => {
  app.classList.add('menu-open');
  document.getElementById('scrim').hidden = false;
});
document.getElementById('scrim').addEventListener('click', closeMenu);

/* ---------- theme ---------- */

function currentTheme() {
  return document.documentElement.dataset.theme ||
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
function paintThemeButton() {
  const button = document.getElementById('theme-toggle');
  fill(button, icon(currentTheme() === 'dark' ? 'sun' : 'moon'));
}
export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('dd-theme', next); } catch (error) { /* per-tab only */ }
  paintThemeButton();
}
document.getElementById('theme-toggle').addEventListener('click', toggleTheme);

/* ---------- focus chip ---------- */

const chip = document.getElementById('focus-chip');
chip.addEventListener('click', () => navigate('#/focus'));
focusEngine.subscribe((state, left) => {
  const running = state && state.running;
  chip.hidden = !running;
  if (!running) return;
  chip.classList.toggle('break', Boolean(state.is_break));
  document.getElementById('focus-chip-label').textContent = state.label;
  document.getElementById('focus-chip-time').textContent = focusEngine.clockText(left);
});

/* ---------- command palette ---------- */

const palette = document.getElementById('palette');
const paletteInput = document.getElementById('palette-input');
const paletteList = document.getElementById('palette-list');
let paletteItems = [];
let paletteIndex = 0;
let searchResults = [];

function actions() {
  const list = ROUTES.map((r) => ({
    group: 'Go to', label: r.label, detail: 'g ' + r.key, icon: r.icon, run: () => navigate('#/' + r.id),
  }));
  list.push(
    { group: 'Actions', label: 'New note', icon: 'plus', run: () => navigate('#/notes/new') },
    { group: 'Actions', label: "Open today's journal", icon: 'journal', run: () => navigate('#/journal') },
    { group: 'Actions', label: focusEngine.state && focusEngine.state.running ? 'Pause focus timer' : 'Start focus timer', icon: 'focus', run: () => focusEngine.toggle() },
    { group: 'Actions', label: 'Toggle light / dark theme', icon: 'moon', detail: 't', run: toggleTheme },
    { group: 'Actions', label: sidebarCollapsed() ? 'Expand sidebar' : 'Collapse sidebar', icon: 'sidebar', detail: '[', run: toggleSidebar },
    { group: 'Actions', label: 'Keyboard shortcuts', icon: 'more', detail: '?', run: openHelp },
  );
  if (store.vault && store.vault.sync && store.vault.sync.enabled) {
    list.push({ group: 'Actions', label: 'Sync notes with git now', icon: 'refresh', run: syncNow });
  }
  for (const other of everyone) {
    if (other.id !== me.id) list.push({ group: 'Profiles', label: 'Switch to ' + other.name, icon: 'logout', run: () => switchTo(other) });
  }
  list.push({ group: 'Profiles', label: everyone.length > 1 ? 'Sign out' : 'Sign out and disconnect accounts', icon: 'logout', run: signOut });
  return list;
}

// Subsequence match: every typed character in order, rewarding runs and
// word starts, so "dsa ro" finds "dsa-roadmap".
function fuzzy(query, text) {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 1;
  const at = t.indexOf(q);
  if (at >= 0) return 100 - Math.min(at, 50) + (at === 0 ? 50 : 0);
  let score = 0;
  let ti = 0;
  let run = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return 0;
    run = found === ti ? run + 1 : 0;
    score += 1 + run * 2 + (found === 0 || /[\s/_-]/.test(t[found - 1]) ? 3 : 0);
    ti = found + 1;
  }
  return score;
}

function buildItems() {
  const raw = paletteInput.value;
  const query = raw.trim();
  if (raw.startsWith('>') || raw.startsWith('+')) {
    const text = raw.slice(1).trim();
    const toInbox = raw.startsWith('+');
    if (!store.vault || !store.vault.configured) return [{ group: 'Tasks', label: 'Connect a notes vault first', icon: 'x', run: () => navigate('#/today') }];
    return [{
      group: toInbox ? 'Capture' : 'Add task',
      label: text ? (toInbox ? 'Capture “' + text + '” to the inbox' : 'Add “' + text + '” to Now') : (toInbox ? 'Type something to drop in the inbox' : 'Type a task to add to Now'),
      icon: toInbox ? 'inbox' : 'plus',
      run: text ? () => addTask(text, toInbox) : null,
    }];
  }
  const scored = [];
  for (const action of actions()) {
    const score = fuzzy(query, action.label);
    if (score > 0) scored.push({ ...action, score: score + (query ? 0 : 1000) });
  }
  const items = scored.sort((a, b) => b.score - a.score).slice(0, query ? 6 : 20);
  if (query && store.notes) {
    const matches = [];
    for (const note of store.notes) {
      const score = Math.max(fuzzy(query, note.title) * 1.5, fuzzy(query, note.path));
      if (score > 0) matches.push({ note, score });
    }
    matches.sort((a, b) => b.score - a.score || b.note.modified - a.note.modified);
    const seen = new Set();
    for (const { note } of matches.slice(0, 8)) {
      seen.add(note.path);
      items.push({ group: 'Notes', label: note.title, detail: note.folder, icon: 'file', run: () => navigate(noteHref(note.path)) });
    }
    for (const result of searchResults) {
      if (seen.has(result.path)) continue;
      items.push({ group: 'In note text', label: result.title, detail: result.snippet, icon: 'file', run: () => navigate(noteHref(result.path)) });
    }
  }
  if (query && store.vault && store.vault.configured) {
    items.push({ group: 'Add', label: 'Add “' + query + '” to Now', icon: 'plus', run: () => addTask(query, false) });
    items.push({ group: 'Add', label: 'Capture “' + query + '” to the inbox', icon: 'inbox', run: () => addTask(query, true) });
  }
  return items;
}

async function addTask(text, toInbox) {
  try {
    if (toInbox) {
      await post('/api/tasks', { action: 'capture', text });
    } else {
      const data = await api('/api/tasks');
      const now = data.lists.find((l) => /^now\b/i.test(l.title));
      if (!now) throw new Error('tasks.md has no "Now" heading to add to.');
      await post('/api/tasks', { action: 'add', source: 'tasks', list: now.title, text });
    }
    toast(toInbox ? 'Captured to the inbox.' : 'Added to Now.');
    route();
  } catch (error) { reportError(error); }
}

function paintPalette() {
  paletteItems = buildItems();
  paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1));
  paletteList.textContent = '';
  let group = null;
  paletteItems.forEach((item, index) => {
    if (item.group !== group) {
      group = item.group;
      paletteList.append(h('div', { class: 'palette-group' }, group));
    }
    paletteList.append(h('div', {
      class: 'palette-item', role: 'option', id: 'pi-' + index,
      'aria-selected': index === paletteIndex ? 'true' : 'false',
      onmousemove: () => { if (paletteIndex !== index) { paletteIndex = index; highlight(); } },
      onclick: () => runItem(index),
    }, icon(item.icon || 'file'), h('span', { class: 'label' }, item.label), item.detail ? h('span', { class: 'detail' }, item.detail) : null));
  });
  if (!paletteItems.length) paletteList.append(h('div', { class: 'palette-group' }, 'Nothing matches'));
  paletteInput.setAttribute('aria-activedescendant', 'pi-' + paletteIndex);
}

function highlight() {
  paletteList.querySelectorAll('.palette-item').forEach((el) => {
    const on = el.id === 'pi-' + paletteIndex;
    el.setAttribute('aria-selected', on ? 'true' : 'false');
    if (on) el.scrollIntoView({ block: 'nearest' });
  });
}

function runItem(index) {
  const item = paletteItems[index];
  if (!item || !item.run) return;
  palette.close();
  item.run();
}

const searchText = debounce(async (query) => {
  if (query.length < 3 || !store.vault || !store.vault.configured) { searchResults = []; return; }
  try {
    const data = await api('/api/notes/search?q=' + encodeURIComponent(query));
    if (paletteInput.value.trim() !== query) return;
    searchResults = data.results.slice(0, 8);
    paintPalette();
  } catch (error) { searchResults = []; }
}, 220);

paletteInput.addEventListener('input', () => {
  paletteIndex = 0;
  searchResults = [];
  paintPalette();
  const raw = paletteInput.value;
  if (!raw.startsWith('>') && !raw.startsWith('+')) searchText(raw.trim());
});
paletteInput.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!paletteItems.length) return;
    paletteIndex = (paletteIndex + (event.key === 'ArrowDown' ? 1 : -1) + paletteItems.length) % paletteItems.length;
    highlight();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    runItem(paletteIndex);
  }
});
palette.addEventListener('click', (event) => { if (event.target === palette) palette.close(); });

export function openPalette(prefill = '') {
  if (palette.open) return;
  paletteInput.value = prefill;
  paletteIndex = 0;
  searchResults = [];
  paintPalette();
  palette.showModal();
  paletteInput.focus();
  loadNotes().then(() => { if (palette.open) paintPalette(); }).catch(() => {});
}
document.getElementById('open-palette').addEventListener('click', () => openPalette());
document.getElementById('mobile-search').addEventListener('click', () => openPalette());

/* ---------- help ---------- */

const help = document.getElementById('help');
const SHORTCUTS = [
  [['⌘', 'K'], 'Command palette'],
  [['/'], 'Search notes'],
  [['n'], 'New task in Now'],
  [['i'], 'Capture to inbox'],
  [['t'], 'Toggle theme'],
  [['['], 'Collapse / expand sidebar'],
  [['?'], 'This list'],
  ...ROUTES.map((r) => [['g', r.key], 'Go to ' + r.label]),
  [['⌘', 'S'], 'Save the note being edited'],
  [['e'], 'Edit the open note'],
  [['Space'], 'Start / pause on Focus'],
];
function openHelp() {
  const grid = document.getElementById('shortcut-grid');
  fill(grid, ...SHORTCUTS.map(([keys, label]) =>
    h('div', {}, h('span', {}, label), h('span', {}, keys.map((k) => h('kbd', {}, k))))));
  help.showModal();
}
document.getElementById('help-toggle').addEventListener('click', openHelp);
help.addEventListener('click', (event) => {
  if (event.target === help || event.target.closest('[data-close]')) help.close();
});

/* ---------- keyboard ---------- */

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
document.getElementById('palette-kbd').textContent = isMac ? '⌘K' : 'Ctrl K';
let pendingG = 0;

function typing(target) {
  return target.closest('input, textarea, select, [contenteditable="true"]');
}

document.addEventListener('keydown', (event) => {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  if (mod && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (palette.open) palette.close(); else openPalette();
    return;
  }
  if (event.defaultPrevented || mod || event.altKey || typing(event.target) || document.querySelector('dialog[open]')) return;

  if (pendingG && Date.now() - pendingG < 1200) {
    pendingG = 0;
    const target = ROUTES.find((r) => r.key === event.key.toLowerCase());
    if (target) { event.preventDefault(); navigate('#/' + target.id); }
    return;
  }
  switch (event.key) {
    case 'g': pendingG = Date.now(); break;
    case '/': event.preventDefault(); openPalette(); break;
    case 'n': event.preventDefault(); openPalette('> '); break;
    case 'i': event.preventDefault(); openPalette('+ '); break;
    case 't': toggleTheme(); break;
    case '[': if (wideScreen.matches) toggleSidebar(); break;
    case '?': openHelp(); break;
    default: return;
  }
});

/* ---------- boot ---------- */

buildNav();
paintThemeButton();
paintSidebarToggle();
on((key) => { if (key === 'vault') { paintSync(); paintBanner(); } });
window.addEventListener('hashchange', route);
loadVault().then(() => {
  route();
  loadNotes().catch(() => {});
});
// The sync line names how long ago the last pull was, so it is redrawn as
// that ages, and the status itself is re-read now and then.
setInterval(paintSync, 15000);
setInterval(loadVault, 60000);
focusEngine.start();
