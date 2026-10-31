// Shared helpers. Everything user-written reaches the page through h() (text
// nodes) or through renderMarkdown() (sanitized), never through raw innerHTML.

export const CSRF = window.POMODORO_CSRF;

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data || {};
  }
}

export async function api(path, options = {}) {
  const init = { headers: { Accept: 'application/json' }, ...options };
  if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
    init.headers = { ...init.headers, 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF };
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    throw new ApiError('Could not reach the server.', 0);
  }
  if (response.status === 401) {
    window.location.href = '/login?next=' + encodeURIComponent(location.pathname + location.hash);
    throw new ApiError('Signed out.', 401);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error || 'HTTP ' + response.status, response.status, data);
  return data;
}

export const post = (path, body) => api(path, { method: 'POST', body });
export const put = (path, body) => api(path, { method: 'PUT', body });

/* ---------- DOM ---------- */

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'html') el.innerHTML = value;
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, value);
  }
  append(el, children);
  return el;
}

// replaceChildren() for h() children: skips null/false the way h() does,
// where the DOM method would print them as text.
export function fill(el, ...children) {
  el.textContent = '';
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

const ICONS = {
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  tasks: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M3.5 6l1.5 1.5L7.5 5M3.5 12l1.5 1.5 2.5-2.5M3.5 18l1.5 1.5 2.5-2.5"/>',
  journal: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6"/>',
  habits: '<path d="M12 21c4.5-2.5 7-6 7-10a7 7 0 0 0-7-7c0 3-3 4-3 7a3 3 0 0 0 6 0"/><path d="M12 21c-4.5-2.5-7-6-7-10"/>',
  notes: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  focus: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/>',
  coding: '<path d="M8 8l-5 4 5 4M16 8l5 4-5 4M14 4l-4 16"/>',
  servers: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  move: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  chevronLeft: '<path d="M15 6l-6 6 6 6"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-4M4 4v4h4M4 13a8 8 0 0 0 14.9 4M20 20v-4h-4"/>',
  inbox: '<path d="M3 13l3-8h12l3 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 13h5l1 3h6l1-3h5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  zap: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
};

export function icon(name, cls = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

export function iconButton(name, label, onclick, extra = {}) {
  return h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onclick, ...extra }, icon(name));
}

export function setNavCount(id, count) {
  const badge = document.querySelector(`.nav-link[data-id="${id}"] .count`);
  if (!badge) return;
  badge.hidden = !count;
  badge.textContent = count || '';
}

/* ---------- feedback ---------- */

export function toast(message, kind = '') {
  const box = document.getElementById('toasts');
  const el = h('div', { class: 'toast ' + kind, role: kind === 'error' ? 'alert' : 'status' }, message);
  box.append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 2600);
}

export function reportError(error) {
  console.error(error);
  toast(error.message || String(error), 'error');
}

let tipEl = null;
// Above the target by default; 'right' is for the collapsed sidebar, where
// there is nothing but page to the right of each icon.
export function showTip(target, text, side = 'top') {
  if (!tipEl) {
    tipEl = h('div', { class: 'tooltip', role: 'tooltip' });
    document.body.append(tipEl);
  }
  const rect = target.getBoundingClientRect();
  tipEl.textContent = text;
  tipEl.hidden = false;
  tipEl.classList.toggle('right', side === 'right');
  if (side === 'right') {
    tipEl.style.left = rect.right + 'px';
    tipEl.style.top = rect.top + rect.height / 2 + 'px';
  } else {
    tipEl.style.left = Math.min(window.innerWidth - 80, Math.max(80, rect.left + rect.width / 2)) + 'px';
    tipEl.style.top = rect.top + 'px';
  }
}
export function hideTip() { if (tipEl) tipEl.hidden = true; }

export function withTip(el, text) {
  el.addEventListener('mouseenter', () => showTip(el, text));
  el.addEventListener('mouseleave', hideTip);
  el.addEventListener('focus', () => showTip(el, text));
  el.addEventListener('blur', hideTip);
  el.setAttribute('aria-label', text);
  return el;
}

// Closes on outside click, Escape, or picking an item. Items are [label, fn] or
// a string heading.
export function openMenu(anchor, items) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const item of items) {
    if (typeof item === 'string') {
      menu.append(h('div', { class: 'menu-label' }, item));
      continue;
    }
    const [label, fn] = item;
    menu.append(h('button', { type: 'button', role: 'menuitem', onclick: () => { close(); fn(); } }, label));
  }
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  menu.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)) + 'px';
  const below = rect.bottom + 4;
  menu.style.top = (below + menu.offsetHeight > window.innerHeight ? rect.top - menu.offsetHeight - 4 : below) + 'px';
  const first = menu.querySelector('button');
  if (first) first.focus();

  function onDoc(event) { if (!menu.contains(event.target)) close(); }
  function onKey(event) {
    if (event.key === 'Escape') { close(); anchor.focus(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const buttons = [...menu.querySelectorAll('button')];
      const at = buttons.indexOf(document.activeElement);
      const next = buttons[(at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
      next.focus();
    }
  }
  function close() {
    menu.remove();
    document.removeEventListener('mousedown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
  }
  setTimeout(() => {
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', onKey, true);
  });
  return close;
}

/* ---------- time ---------- */

export function isoDate(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
export function parseIso(iso) { return new Date(iso + 'T00:00:00'); }
export function addDays(iso, n) { const d = parseIso(iso); d.setDate(d.getDate() + n); return isoDate(d); }
export function fmtDay(iso, opts = { weekday: 'short', month: 'short', day: 'numeric' }) {
  return parseIso(iso).toLocaleDateString([], opts);
}
export function ago(seconds) {
  if (!seconds) return 'never';
  const s = Math.round(Date.now() / 1000 - seconds);
  if (s < 10) return 'just now';
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
}
export function greeting() {
  const hour = new Date().getHours();
  return hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}
export function plural(n, word) {
  if (n === 1) return n + ' ' + word;
  return n + ' ' + (/[^aeiou]y$/.test(word) ? word.slice(0, -1) + 'ies' : word + 's');
}

export function debounce(fn, ms) {
  let timer = null;
  const wrapped = (...args) => { clearTimeout(timer); timer = setTimeout(() => { timer = null; fn(...args); }, ms); };
  wrapped.flush = (...args) => { if (timer) { clearTimeout(timer); timer = null; fn(...args); } };
  wrapped.pending = () => timer !== null;
  return wrapped;
}

export function autosize(textarea) {
  const fit = () => { textarea.style.height = 'auto'; textarea.style.height = textarea.scrollHeight + 2 + 'px'; };
  textarea.addEventListener('input', fit);
  requestAnimationFrame(fit);
  return textarea;
}

/* ---------- vault links & markdown ---------- */

// Obsidian resolves [[name]] by file name anywhere in the vault, or by path.
let linkIndex = { byPath: new Map(), byName: new Map() };

export function setNoteIndex(notes) {
  const byPath = new Map();
  const byName = new Map();
  // Shortest path first, so a name shared by two notes resolves the way
  // Obsidian's "shortest path" setting would.
  [...notes].sort((a, b) => a.path.length - b.path.length).forEach((note) => {
    byPath.set(note.path.replace(/\.md$/i, '').toLowerCase(), note.path);
    const name = note.title.toLowerCase();
    if (!byName.has(name)) byName.set(name, note.path);
  });
  linkIndex = { byPath, byName };
}

export function resolveLink(target) {
  const key = target.trim().replace(/\.md$/i, '').toLowerCase();
  return linkIndex.byPath.get(key) || linkIndex.byName.get(key.split('/').pop()) || null;
}

export function noteHref(path) {
  return '#/notes/' + path.split('/').map(encodeURIComponent).join('/');
}

function wikilinksToMarkdown(text) {
  return text.replace(/!?\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, target, heading, alias) => {
    const label = (alias || target + (heading || '')).replace(/[[\]]/g, '');
    const path = resolveLink(target);
    return path ? `[${label}](${noteHref(path)} "wikilink")` : `[${label}](#missing "wikilink-missing")`;
  });
}

export function stripFrontmatter(text) {
  const match = /^---\r?\n[\s\S]*?\r?\n(---|\.\.\.)\s*(\r?\n|$)/.exec(text);
  return match ? { body: text.slice(match[0].length), offset: match[0].split('\n').length - 1 } : { body: text, offset: 0 };
}

// Source line numbers of each checkbox, in document order, so a click on the
// nth rendered checkbox can name the line it came from.
export function taskLines(text) {
  const lines = text.split('\n');
  const found = [];
  let fence = false;
  const start = stripFrontmatter(text).offset;
  for (let i = start; i < lines.length; i += 1) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fence = !fence; continue; }
    if (!fence && /^\s*(?:[-*+]|\d+[.)]) \[[ xX/-]\]/.test(lines[i])) found.push({ line: i, raw: lines[i] });
  }
  return found;
}

let markedReady = false;
function setupMarked() {
  if (markedReady || !window.marked) return;
  markedReady = true;
  window.marked.use({
    gfm: true,
    breaks: true,
    renderer: {
      code(code, lang) {
        const language = (lang || '').trim().split(/\s+/)[0];
        if (/^dataview(js)?$|^tasks$|^query$/.test(language)) {
          return `<div class="embed-note">A live <b>${language}</b> block. It renders inside Obsidian.</div>`;
        }
        const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `<pre><code>${escaped}</code></pre>`;
      },
    },
  });
}

export function renderMarkdown(text, { inline = false } = {}) {
  setupMarked();
  const source = wikilinksToMarkdown(inline ? text : stripFrontmatter(text).body);
  const html = window.marked
    ? (inline ? window.marked.parseInline(source) : window.marked.parse(source))
    : source.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const clean = window.DOMPurify ? window.DOMPurify.sanitize(html) : '';
  const box = document.createElement(inline ? 'span' : 'div');
  box.innerHTML = clean;
  box.querySelectorAll('a').forEach((a) => {
    const title = a.getAttribute('title');
    if (title === 'wikilink') { a.className = 'wikilink'; a.removeAttribute('title'); }
    else if (title === 'wikilink-missing') {
      a.className = 'wikilink missing'; a.removeAttribute('title'); a.removeAttribute('href');
      a.title = 'No note with this name yet';
    } else if (/^https?:/i.test(a.getAttribute('href') || '')) {
      a.target = '_blank'; a.rel = 'noopener noreferrer';
    }
  });
  return box;
}

// Renders a note body with working checkboxes. onToggle(line, raw, done)
// writes the change; the box re-renders from whatever the server returns.
export function renderNote(text, onToggle) {
  const box = renderMarkdown(text);
  box.classList.add('md');
  const sources = taskLines(text);
  box.querySelectorAll('input[type="checkbox"]').forEach((input, index) => {
    const li = input.closest('li');
    const source = sources[index];
    input.removeAttribute('disabled');
    input.className = 'check';
    if (li) {
      li.classList.add('task');
      if (input.checked) li.classList.add('done');
      const text = h('span', { class: 'task-text' });
      while (input.nextSibling) text.append(input.nextSibling);
      li.append(text);
    }
    if (!source || !onToggle) { input.disabled = true; return; }
    input.setAttribute('aria-label', source.raw.replace(/^\s*[-*+] \[.\]\s*/, '') || 'task');
    input.addEventListener('change', () => onToggle(source.line, source.raw, input.checked));
  });
  return box;
}
