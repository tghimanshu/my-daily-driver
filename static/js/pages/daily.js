// The daily note, as Today and Journal both show it: each heading of the
// template as a writing area that saves itself, and the habit checkboxes.

import { h, api, post, autosize, debounce, withTip, fmtDay, reportError, plural } from '../lib.js';

const COMMENT = /<!--([\s\S]*?)-->/g;

function displayTitle(title) {
  return title.replace(/^\d+[.)]\s*/, '');
}

function editable(section) {
  return section.level >= 2 && !/habit|routine|related/i.test(section.title);
}

// Placeholder comments in the template ("One sentence. Not bullets.") become
// the writing area's placeholder rather than text to delete first.
function prepare(body) {
  const hints = [];
  const text = body.replace(COMMENT, (_, hint) => { hints.push(hint.trim()); return ''; });
  return {
    text: text.split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').trim(),
    hint: hints.join(' · '),
  };
}

export async function loadDaily(day) {
  return api('/api/daily/' + day);
}

export function startNote(day, onCreated, { label = "Start today's note" } = {}) {
  const button = h('button', { class: 'btn primary', type: 'button' }, label);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      onCreated(await post('/api/daily/' + day, {}));
    } catch (error) {
      button.disabled = false;
      reportError(error);
    }
  });
  return h('div', { class: 'empty' },
    h('h3', {}, 'No note for ' + fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric' }) + ' yet'),
    h('p', {}, 'It is made from your daily template, the same file Obsidian uses, with the date filled in.'),
    button);
}

// Returns { el, flush } so a page can save pending edits before it goes away.
export function sectionsEditor(daily, { onConflict } = {}) {
  const savers = [];
  const el = h('div', {});
  const sections = (daily.sections || []).filter(editable);
  if (!sections.length) {
    el.append(h('p', { class: 'muted' }, 'This note has no headings to write under. Open it in Notes to edit it directly.'));
  }
  for (const section of sections) {
    const { text, hint } = prepare(section.body);
    let base = section.body;
    let saving = Promise.resolve();
    const state = h('span', { class: 'save-state' });
    const area = autosize(h('textarea', {
      class: 'write', rows: 2, placeholder: hint || 'Write here…', 'aria-label': displayTitle(section.title),
    }));
    area.value = text;

    const save = debounce(() => {
      const body = area.value;
      saving = saving.then(async () => {
        state.textContent = 'Saving…';
        state.classList.remove('error');
        try {
          const result = await post('/api/daily/' + daily.date + '/section', { title: section.title, body, base });
          base = result.body;
          state.textContent = 'Saved';
          setTimeout(() => { if (state.textContent === 'Saved') state.textContent = ''; }, 1800);
        } catch (error) {
          state.classList.add('error');
          state.textContent = error.status === 409 ? 'Changed elsewhere. Copy your text and reload.' : error.message;
          if (error.status === 409 && onConflict) onConflict(error);
        }
      });
    }, 900);
    area.addEventListener('input', () => { state.textContent = 'Editing…'; save(); });
    area.addEventListener('blur', () => save.flush());
    savers.push(save);

    el.append(h('div', { class: 'journal-section' },
      h('h3', {}, displayTitle(section.title), state), area));
  }
  return { el, flush: () => savers.forEach((s) => s.flush()) };
}

export function habitDots(cells, count = 7) {
  const box = h('span', { class: 'dots', 'aria-hidden': 'true' });
  (cells || []).slice(-count).forEach((cell) => {
    box.append(h('i', { class: cell === null ? 'none' : cell ? 'on' : '' }));
  });
  return box;
}

// board is the habit board for the same window, for streaks; optional.
export function habitsList(daily, board, { onChange } = {}) {
  const byKey = new Map(((board && board.habits) || []).map((hb) => [hb.key, hb]));
  const list = h('ul', { class: 'checklist' });
  const habits = daily.exists ? daily.habits : ((board && board.habits) || []).map((hb) => ({ ...hb, done: false }));
  if (!habits.length) {
    return h('p', { class: 'muted' }, 'No habits found. Add "- [ ] 🏃 Run" lines under a Habits heading in your daily template.');
  }
  for (const habit of habits) {
    const stats = byKey.get(habit.key);
    const check = h('input', { type: 'checkbox', class: 'check', 'aria-label': habit.label || habit.key, disabled: !daily.exists });
    check.checked = Boolean(habit.done);
    const row = h('li', { class: 'check-row' + (habit.done ? ' done' : '') },
      check,
      h('span', { class: 'habit-emoji', 'aria-hidden': 'true' }, habit.key),
      h('span', { class: 'body' }, habit.label || habit.text),
      stats ? h('span', { class: 'side' },
        habitDots(stats.cells),
        withTip(h('span', { class: 'streak', tabindex: '0' }, stats.streak ? stats.streak + 'd' : '–'),
          stats.streak ? plural(stats.streak, 'day') + ' in a row' : 'No current streak')) : null);
    check.addEventListener('change', async () => {
      const done = check.checked;
      row.classList.toggle('done', done);
      try {
        const result = await post('/api/note/toggle', { path: daily.path, line: habit.line, raw: habit.raw, done });
        habit.line = result.line;
        habit.raw = result.raw;
        habit.done = done;
        if (onChange) onChange(habit);
      } catch (error) {
        check.checked = !done;
        row.classList.toggle('done', !done);
        reportError(error);
      }
    });
    list.append(row);
  }
  return list;
}

export function vaultSetup(vault) {
  return h('div', { class: 'card setup' },
    h('h2', { style: { marginTop: 0 } }, 'Connect your notes'),
    h('p', {}, 'Tasks, habits, the journal and notes all live in your Obsidian vault. Point the dashboard at it and restart:'),
    h('pre', {}, 'NOTES_DIR=~/personal/notes'),
    h('p', {}, 'On a server, let it clone and sync the vault with git instead:'),
    h('pre', {}, 'NOTES_DIR=/data/notes\nNOTES_REPO=git@github.com:you/notes.git\nNOTES_SSH_KEY=/run/secrets/notes_deploy_key'),
    vault && vault.error ? h('p', { class: 'muted' }, vault.error) : null);
}
