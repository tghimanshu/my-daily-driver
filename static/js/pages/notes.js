// Notes: the whole vault, browsable, searchable and editable. A note renders
// the way Obsidian shows it (wikilinks, checkboxes that tick), and the editor
// writes the file back only when the version on disk is the one it opened.

import { h, api, post, put, ago, debounce, noteHref, renderNote, reportError, toast, plural, fill } from '../lib.js';
import { store, loadNotes } from '../store.js';
import { vaultSetup } from './daily.js';

const openFolders = new Set();
let instance = null;

function folderTree(notes) {
  const root = { folders: new Map(), notes: [] };
  for (const note of notes) {
    let node = root;
    if (note.folder) {
      for (const part of note.folder.split('/')) {
        if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), notes: [] });
        node = node.folders.get(part);
      }
    }
    node.notes.push(note);
  }
  return root;
}

function countNotes(node) {
  let n = node.notes.length;
  node.folders.forEach((child) => { n += countNotes(child); });
  return n;
}

function cleanTitle(title) {
  return title.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim();
}

export default {
  update(rest) {
    if (!instance) return false;
    instance.open(rest.join('/'));
    return true;
  },

  render(view, rest) {
    if (!store.vault || !store.vault.configured) {
      view.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Notes'))), vaultSetup(store.vault));
      return;
    }

    let current = null;      // the note being shown: { path, content, version, ... }
    let mode = 'preview';
    let flushSave = () => {};
    let filter = '';
    let textResults = [];

    const search = h('input', { class: 'input', type: 'search', placeholder: 'Filter notes…', 'aria-label': 'Filter notes' });
    const tree = h('nav', { class: 'tree', 'aria-label': 'Vault' });
    const main = h('section', { class: 'card note-view' });
    view.append(h('div', { class: 'notes-layout' },
      h('aside', { class: 'card notes-side' },
        h('div', { style: { display: 'flex', gap: '8px' } }, search, h('a', { class: 'btn', href: '#/notes/new', title: 'New note' }, '+ New')),
        tree),
      main));

    // ---------- tree ----------

    function link(note, detail) {
      return h('a', {
        href: noteHref(note.path), class: detail ? 'result' : '',
        'aria-current': current && current.path === note.path ? 'page' : null, title: note.path,
      }, note.title, detail ? h('small', {}, detail) : null);
    }

    function paintTree() {
      const notes = store.notes || [];
      if (filter) {
        const q = filter.toLowerCase();
        const byTitle = notes.filter((n) => n.path.toLowerCase().includes(q)).slice(0, 60);
        const seen = new Set(byTitle.map((n) => n.path));
        const extra = textResults.filter((r) => !seen.has(r.path));
        fill(tree, 
          ...byTitle.map((n) => link(n, n.folder)),
          extra.length ? h('div', { class: 'nav-section', style: { margin: '10px 6px 4px' } }, 'In note text') : null,
          ...extra.map((r) => link(r, r.snippet)),
          !byTitle.length && !extra.length ? h('p', { class: 'muted', style: { padding: '0 6px' } }, 'No notes match.') : null);
        return;
      }
      const build = (node, prefix) => {
        const out = [];
        [...node.folders.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).forEach((name) => {
          const child = node.folders.get(name);
          const path = prefix ? prefix + '/' + name : name;
          const details = h('details', { open: openFolders.has(path) },
            h('summary', {}, name, h('span', { class: 'muted', style: { marginLeft: 'auto', fontWeight: 400, fontSize: '0.76rem' } }, countNotes(child))),
            h('div', { class: 'children' }, build(child, path)));
          details.addEventListener('toggle', () => { if (details.open) openFolders.add(path); else openFolders.delete(path); });
          out.push(details);
        });
        node.notes.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })).forEach((n) => out.push(link(n)));
        return out;
      };
      fill(tree, ...build(folderTree(notes), ''));
    }

    const searchText = debounce(async (q) => {
      if (q.length < 3) { textResults = []; paintTree(); return; }
      try {
        const data = await api('/api/notes/search?q=' + encodeURIComponent(q));
        if (q === filter) { textResults = data.results.slice(0, 20); paintTree(); }
      } catch (error) { /* title filtering still works */ }
    }, 250);
    search.addEventListener('input', () => {
      filter = search.value.trim();
      textResults = [];
      paintTree();
      searchText(filter);
    });
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { const first = tree.querySelector('a'); if (first) location.hash = first.getAttribute('href'); }
      if (event.key === 'Escape') { search.value = ''; filter = ''; paintTree(); }
    });

    function revealInTree(path) {
      const parts = path.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i += 1) openFolders.add(parts.slice(0, i).join('/'));
    }

    // ---------- overview ----------

    function paintOverview() {
      current = null;
      const notes = [...(store.notes || [])].sort((a, b) => b.modified - a.modified);
      const daily = store.vault.daily_dir + '/';
      const recent = notes.filter((n) => !n.path.startsWith(daily)).slice(0, 12);
      const folders = folderTree(notes).folders;
      fill(main, 
        h('div', { class: 'page-head', style: { marginBottom: '14px' } },
          h('div', {}, h('h1', {}, 'Notes'), h('p', { class: 'sub' }, plural(notes.length, 'note') + ' in ' + store.vault.name)),
          h('a', { class: 'btn primary', href: '#/notes/new' }, 'New note')),
        h('h3', { class: 'block-title' }, 'Recently edited'),
        h('div', { class: 'checklist' }, recent.map((n) => h('a', { class: 'check-row', href: noteHref(n.path), style: { color: 'inherit' } },
          h('span', { class: 'body' }, n.title, ' ', h('span', { class: 'muted', style: { fontSize: '0.8rem' } }, n.folder)),
          h('span', { class: 'side' }, ago(n.modified))))),
        h('h3', { class: 'block-title' }, 'Folders'),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } }, [...folders.keys()].sort().map((name) =>
          h('button', {
            class: 'btn small', type: 'button',
            onclick: () => { openFolders.add(name); paintTree(); const el = [...tree.querySelectorAll('summary')].find((s) => s.firstChild.textContent === name); if (el) el.scrollIntoView({ block: 'start' }); },
          }, name, h('span', { class: 'muted' }, String(countNotes(folders.get(name))))))));
    }

    // ---------- new note ----------

    function paintNew() {
      current = null;
      const folders = [...new Set((store.notes || []).map((n) => n.folder))].filter(Boolean).sort();
      const inbox = store.vault.inbox_file.split('/').slice(0, -1).join('/');
      const title = h('input', { class: 'input', id: 'nn-title', required: true, placeholder: 'What is it about?' });
      const folder = h('select', { class: 'input', id: 'nn-folder' },
        h('option', { value: '' }, '(vault root)'),
        folders.map((f) => h('option', { value: f, selected: f === inbox }, f)));
      const template = h('select', { class: 'input', id: 'nn-template' },
        h('option', { value: '' }, 'Blank'),
        (store.vault.templates || []).filter((t) => t !== store.vault.daily_template)
          .map((t) => h('option', { value: t }, t.split('/').pop().replace(/\.md$/, ''))));
      const form = h('form', { style: { maxWidth: '520px' } },
        h('label', { class: 'field-label', for: 'nn-title' }, 'Title'), title,
        h('label', { class: 'field-label', for: 'nn-folder' }, 'Folder'), folder,
        h('label', { class: 'field-label', for: 'nn-template' }, 'Template'), template,
        h('div', { class: 'modal-foot', style: { justifyContent: 'flex-start' } },
          h('button', { class: 'btn primary', type: 'submit' }, 'Create note'),
          h('a', { class: 'btn ghost', href: '#/notes' }, 'Cancel')));
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const name = cleanTitle(title.value);
        if (!name) return;
        const path = (folder.value ? folder.value + '/' : '') + name + '.md';
        try {
          await post('/api/note', { path, template: template.value || null });
          await loadNotes(true);
          mode = 'edit';
          location.hash = noteHref(path);
        } catch (error) { reportError(error); }
      });
      fill(main, h('h1', { style: { margin: '0 0 6px', fontSize: '1.5rem' } }, 'New note'),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Written straight into the vault, so Obsidian sees it immediately.'), form);
      title.focus();
    }

    // ---------- a note ----------

    function paintNote() {
      const note = current;
      const crumbs = note.path.split('/').slice(0, -1);
      const saveState = h('span', { class: 'save-state' });
      const toggle = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Mode' },
        ...['preview', 'edit'].map((m) => h('button', {
          type: 'button', 'aria-pressed': mode === m ? 'true' : 'false', onclick: () => setMode(m),
        }, m === 'preview' ? 'Read' : 'Edit')));
      const obsidian = 'obsidian://open?vault=' + encodeURIComponent(store.vault.name) + '&file=' + encodeURIComponent(note.path.replace(/\.md$/, ''));

      const body = h('div', {});
      if (mode === 'preview') {
        body.append(renderNote(note.content, toggleTask));
      } else {
        const editor = h('textarea', { class: 'editor', spellcheck: 'true', 'aria-label': 'Markdown source of ' + note.title });
        editor.value = note.content;
        const preview = h('div', { class: 'preview-pane' }, renderNote(note.content));
        const refreshPreview = debounce(() => fill(preview, renderNote(editor.value)), 250);
        const save = debounce(() => doSave(editor.value), 1500);
        async function doSave(content) {
          if (content === note.content) { saveState.textContent = 'Saved'; return; }
          saveState.textContent = 'Saving…';
          saveState.classList.remove('error');
          try {
            const result = await put('/api/note', { path: note.path, content, version: note.version });
            note.content = content;
            note.version = result.version;
            saveState.textContent = 'Saved';
          } catch (error) {
            saveState.classList.add('error');
            saveState.textContent = error.status === 409 ? 'Changed elsewhere, not saved' : error.message;
            if (error.status === 409) toast(error.message, 'error');
          }
        }
        flushSave = () => save.flush(editor.value);
        editor.addEventListener('input', () => { saveState.textContent = 'Editing…'; save(editor.value); refreshPreview(); });
        editor.addEventListener('keydown', (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            if (save.pending()) save.flush(editor.value);
            else doSave(editor.value);
          }
          if (event.key === 'Escape') setMode('preview');
          if (event.key === 'Tab' && !event.shiftKey) {
            event.preventDefault();
            editor.setRangeText('  ', editor.selectionStart, editor.selectionEnd, 'end');
            editor.dispatchEvent(new Event('input'));
          }
        });
        body.append(h('div', { class: 'editor-split' }, editor, preview));
        requestAnimationFrame(() => editor.focus());
      }

      fill(main, 
        h('div', { class: 'note-crumbs' }, crumbs.length ? crumbs.join(' / ') : store.vault.name, h('span', {}, '·'), 'edited ' + ago(note.modified)),
        h('div', { class: 'note-toolbar' }, toggle, saveState, h('span', { class: 'spacer' }),
          h('a', { class: 'btn ghost small', href: obsidian, title: 'Works where Obsidian is installed' }, 'Open in Obsidian')),
        note.tags.length ? h('div', { class: 'tags' }, note.tags.map((t) => h('span', { class: 'chip' }, '#' + t))) : null,
        body,
        note.backlinks.length ? h('div', { class: 'backlinks' }, h('h3', {}, plural(note.backlinks.length, 'note') + ' link here'),
          h('ul', {}, note.backlinks.map((b) => h('li', {}, h('a', { href: noteHref(b.path) }, b.title))))) : null);
    }

    async function toggleTask(line, raw, done) {
      try {
        await post('/api/note/toggle', { path: current.path, line, raw, done });
        await loadNote(current.path, { quiet: true });
      } catch (error) {
        reportError(error);
        loadNote(current.path, { quiet: true });
      }
    }

    function setMode(next) {
      if (mode === next) return;
      flushSave();
      flushSave = () => {};
      mode = next;
      if (current) paintNote();
    }

    async function loadNote(path, { quiet = false } = {}) {
      if (!quiet) fill(main, h('span', { class: 'skeleton', style: { width: '40%', height: '26px' } }), h('span', { class: 'skeleton' }), h('span', { class: 'skeleton', style: { width: '80%' } }));
      try {
        const note = await api('/api/note?path=' + encodeURIComponent(path));
        current = note;
        document.title = note.title + ' · Daily Driver';
        paintNote();
        paintTree();
      } catch (error) {
        current = null;
        fill(main, h('div', { class: 'empty' }, h('h3', {}, 'Could not open this note'), h('p', {}, error.message),
          h('a', { class: 'btn', href: '#/notes' }, 'All notes')));
      }
    }

    function open(path) {
      flushSave();
      flushSave = () => {};
      if (!path) { mode = 'preview'; paintOverview(); paintTree(); return; }
      if (path === 'new') { paintNew(); return; }
      if (current && current.path === path) return;
      if (!/\.md$/i.test(path)) path += '.md';
      revealInTree(path);
      if (mode === 'edit' && current) mode = 'preview';
      loadNote(path);
    }

    const keys = (event) => {
      if (event.target.closest('input, textarea, select') || document.querySelector('dialog[open]')) return;
      if (event.key === 'e' && current && mode === 'preview' && !event.metaKey && !event.ctrlKey) { event.preventDefault(); setMode('edit'); }
    };
    document.addEventListener('keydown', keys);
    const onUnload = () => flushSave();
    window.addEventListener('beforeunload', onUnload);

    instance = { open };
    loadNotes().then(() => { paintTree(); open(rest.join('/')); }).catch(reportError);

    return () => {
      flushSave();
      instance = null;
      document.removeEventListener('keydown', keys);
      window.removeEventListener('beforeunload', onUnload);
    };
  },
};

