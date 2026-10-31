// Tasks: tasks.md's Now / Next / Later as a board, with the inbox beside them.
// Every card is one line of a markdown file, and every action edits that line.

import { h, api, post, icon, iconButton, openMenu, renderMarkdown, reportError, toast, plural, setNavCount, fill } from '../lib.js';
import { store } from '../store.js';
import { vaultSetup } from './daily.js';

const NOW_LIMIT = 5;

export default {
  render(view) {
    let data = null;
    let dragging = null;
    const shownDone = new Set();
    const board = h('div', { class: 'kanban' });
    const others = h('div', { class: 'lists-grid' });
    const summary = h('p', { class: 'sub' }, 'Loading…');

    view.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Tasks'), summary),
        h('div', { class: 'page-actions' },
          h('span', { class: 'muted', style: { fontSize: '0.82rem' } }, 'Drag cards between lists · ', h('kbd', {}, 'n'), ' new task · ', h('kbd', {}, 'i'), ' capture'))),
      board,
      others);

    if (!store.vault || !store.vault.configured) {
      board.replaceWith(vaultSetup(store.vault));
      summary.textContent = '';
      return;
    }

    async function act(body, message) {
      try {
        data = await post('/api/tasks', body);
        paint();
        if (message) toast(message);
      } catch (error) {
        reportError(error);
        if (error.status === 409) load();
      }
    }

    function destinations(task, list) {
      return [...data.inbox, ...data.lists]
        .filter((target) => target.id !== list.id)
        .map((target) => [target.source === 'inbox' ? 'Inbox' : target.title, () => act({
          action: 'move', source: list.source, line: task.line, raw: task.raw, target_source: target.source, list: target.title,
        })]);
    }

    function card(task, list) {
      const check = h('input', { type: 'checkbox', class: 'check', 'aria-label': 'Done: ' + task.text });
      check.checked = task.done;
      check.addEventListener('change', () => act({ action: 'toggle', source: list.source, line: task.line, raw: task.raw, done: check.checked }));
      const body = h('div', { class: 'body' }, renderMarkdown(task.text, { inline: true }));

      const edit = () => {
        const input = h('input', { class: 'edit-input', value: task.text, 'aria-label': 'Edit task' });
        fill(body, input);
        input.focus();
        input.select();
        let done = false;
        const finish = (save) => {
          if (done) return;
          done = true;
          const text = input.value.trim();
          if (save && text && text !== task.text) act({ action: 'edit', source: list.source, line: task.line, raw: task.raw, text });
          else fill(body, renderMarkdown(task.text, { inline: true }));
        };
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') finish(true);
          if (event.key === 'Escape') finish(false);
        });
        input.addEventListener('blur', () => finish(true));
      };

      const more = iconButton('more', 'Task actions', () => openMenu(more, [
        ['Edit', edit],
        'Move to',
        ...destinations(task, list),
        'Remove',
        ['Delete…', () => {
          if (confirm('Delete "' + task.text + '" from ' + list.file + '?')) {
            act({ action: 'delete', source: list.source, line: task.line, raw: task.raw }, 'Task deleted.');
          }
        }],
      ]));

      const el = h('div', { class: 'task-card' + (task.done ? ' done' : ''), draggable: 'true' },
        check, body, h('div', { class: 'actions' }, iconButton('edit', 'Edit task', edit), more));
      body.addEventListener('dblclick', edit);
      el.addEventListener('dragstart', (event) => {
        dragging = { task, list };
        el.classList.add('dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', task.text);
      });
      el.addEventListener('dragend', () => { el.classList.remove('dragging'); dragging = null; });
      return el;
    }

    function dropZone(el, list) {
      el.addEventListener('dragover', (event) => {
        if (!dragging || dragging.list.id === list.id) return;
        event.preventDefault();
        el.classList.add('drop');
      });
      el.addEventListener('dragleave', (event) => { if (!el.contains(event.relatedTarget)) el.classList.remove('drop'); });
      el.addEventListener('drop', (event) => {
        event.preventDefault();
        el.classList.remove('drop');
        if (!dragging || dragging.list.id === list.id) return;
        const { task, list: from } = dragging;
        act({ action: 'move', source: from.source, line: task.line, raw: task.raw, target_source: list.source, list: list.title });
      });
    }

    function column(list, { title, note, limit, capture = false } = {}) {
      const open = list.tasks.filter((t) => !t.done);
      const done = list.tasks.filter((t) => t.done);
      const input = h('input', { class: 'input', placeholder: capture ? 'Capture anything…' : 'Add a task…', 'aria-label': 'Add to ' + (title || list.title) });
      const form = h('form', { class: 'quick-add', style: { marginTop: 0 } }, input);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.value = '';
        act(capture ? { action: 'capture', text } : { action: 'add', source: list.source, list: list.title, text })
          .then(() => { const again = board.querySelector(`[aria-label="${CSS.escape('Add to ' + (title || list.title))}"]`); if (again) again.focus(); });
      });
      const over = limit && open.length > limit;
      const col = h('section', { class: 'column', 'aria-label': title || list.title },
        h('div', { class: 'column-head' },
          capture ? icon('inbox') : null,
          h('h2', {}, title || list.title),
          h('span', { class: over ? 'chip warn' : 'count' }, limit ? open.length + ' / ' + limit : open.length),
          h('span', { class: 'spacer' })),
        note ? h('p', { class: 'column-note' }, note) : null,
        form,
        open.map((t) => card(t, list)));
      if (done.length) {
        const showing = shownDone.has(list.id);
        col.append(h('button', {
          class: 'done-toggle', type: 'button',
          onclick: () => { if (showing) shownDone.delete(list.id); else shownDone.add(list.id); paint(); },
        }, (showing ? 'Hide ' : 'Show ') + plural(done.length, 'done task')));
        if (showing) done.forEach((t) => col.append(card(t, list)));
      }
      dropZone(col, list);
      return col;
    }

    function paint() {
      const inbox = data.inbox[0];
      const buckets = data.lists.filter((l) => /^(now|next|later)\b/i.test(l.title));
      const rest = data.lists.filter((l) => !buckets.includes(l));
      const columns = [];
      if (inbox) columns.push(column(inbox, { title: 'Inbox', note: 'Capture now, sort later.', capture: true }));
      for (const list of buckets) {
        const isNow = /^now\b/i.test(list.title);
        columns.push(column(list, { title: list.title.replace(/\s*\(.*\)\s*$/, ''), limit: isNow ? NOW_LIMIT : null }));
      }
      board.style.gridTemplateColumns = `repeat(${Math.max(columns.length, 1)}, minmax(230px, 1fr))`;
      fill(board, ...columns);

      fill(others, ...rest.map((list) => {
        const open = list.tasks.filter((t) => !t.done).length;
        const details = h('details', { class: 'card' },
          h('summary', {}, list.title, h('span', { class: 'count muted', style: { fontWeight: 500 } }, open + ' open · ' + (list.tasks.length - open) + ' done')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, list.tasks.map((t) => card(t, list))));
        dropZone(details, list);
        return details;
      }));

      const nowList = buckets.find((l) => /^now\b/i.test(l.title));
      const nowOpen = nowList ? nowList.tasks.filter((t) => !t.done).length : 0;
      const inboxCount = inbox ? inbox.tasks.filter((t) => !t.done).length : 0;
      summary.textContent = plural(nowOpen, 'task') + ' in Now · ' + plural(inboxCount, 'item') + ' in the inbox · from ' + data.tasks_file;
      setNavCount('tasks', nowOpen);
    }

    async function load() {
      try {
        data = await api('/api/tasks');
        paint();
      } catch (error) { reportError(error); }
    }
    load();

    const poll = setInterval(() => {
      if (!document.hidden && !dragging && !view.contains(document.activeElement)) load();
    }, 60000);
    return () => clearInterval(poll);
  },
};
