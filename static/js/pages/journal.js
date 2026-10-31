// Journal: every daily note, a year of consistency, and any day open for
// writing. The entry editor is the same one Today uses.

import { h, api, isoDate, addDays, fmtDay, plural, iconButton, noteHref, reportError, fill } from '../lib.js';
import { store } from '../store.js';
import { heatmap, journalValues } from '../charts.js';
import { sectionsEditor, habitsList, startNote, vaultSetup } from './daily.js';

let instance = null;

function writingStreak(entries, today) {
  const dates = new Set(entries.map((e) => e.date));
  let cursor = dates.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (dates.has(cursor)) { n += 1; cursor = addDays(cursor, -1); }
  return n;
}

export default {
  update(rest) {
    if (!instance) return false;
    instance.select(rest[0] || isoDate());
    return true;
  },

  render(view, rest) {
    const today = isoDate();
    let selected = rest[0] && /^\d{4}-\d{2}-\d{2}$/.test(rest[0]) ? rest[0] : today;
    let journal = null;
    let flush = () => {};

    const summary = h('p', { class: 'sub' }, 'Loading…');
    const heatCard = h('section', { class: 'card' });
    const list = h('nav', { class: 'entry-list', 'aria-label': 'Entries' });
    const entryCard = h('section', { class: 'card' });

    view.append(
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Journal'), summary)),
      heatCard,
      h('div', { class: 'journal-layout' }, h('div', { class: 'card', style: { padding: '6px' } }, list), entryCard));

    if (!store.vault || !store.vault.configured) {
      fill(view, vaultSetup(store.vault));
      return;
    }

    function paintOverview() {
      const entries = journal.entries;
      const streak = writingStreak(entries, today);
      summary.textContent = plural(entries.length, 'entry') + ' in ' + store.vault.daily_dir + '/ · ' +
        (streak ? 'written ' + plural(streak, 'day') + ' in a row' : 'no current writing streak');
      fill(heatCard, 
        h('div', { class: 'card-head' }, h('h2', {}, 'The last year'), h('span', { class: 'meta' }, 'Shade is how many habits were ticked that day')),
        heatmap(journalValues(entries), { weeks: 53, end: today, selected, onPick: (iso) => { location.hash = '#/journal/' + iso; } }));
      fill(list, ...entries.map((entry) => h('a', {
        class: 'entry', href: '#/journal/' + entry.date, 'aria-current': entry.date === selected ? 'true' : 'false',
      },
      h('div', { class: 'd' }, fmtDay(entry.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
        h('span', {}, entry.habits_total ? entry.habits_done + '/' + entry.habits_total : '')),
      entry.remember ? h('p', { class: 'x' }, entry.remember) : h('p', { class: 'x' }, plural(entry.words, 'word')))));
      const current = list.querySelector('[aria-current="true"]');
      if (current) current.scrollIntoView({ block: 'nearest' });
    }

    async function paintEntry() {
      flush();
      flush = () => {};
      const day = selected;
      const nav = h('div', { class: 'day-nav' },
        iconButton('chevronLeft', 'Previous day', () => { location.hash = '#/journal/' + addDays(day, -1); }),
        iconButton('chevronRight', 'Next day', () => { location.hash = '#/journal/' + addDays(day, 1); }, { disabled: day >= today }),
        day !== today ? h('a', { class: 'btn ghost small', href: '#/journal/' + today }, 'Today') : null);
      const head = (daily) => h('div', { class: 'card-head' },
        h('h2', {}, fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })),
        h('span', { class: 'spacer' }),
        daily && daily.exists ? h('a', { class: 'btn ghost small', href: noteHref(daily.path) }, 'Open as note') : null,
        nav);
      fill(entryCard, head(null), h('span', { class: 'skeleton' }), h('span', { class: 'skeleton', style: { width: '60%' } }));
      try {
        const [daily, board] = await Promise.all([
          api('/api/daily/' + day),
          api('/api/habits?days=14&date=' + day),
        ]);
        if (day !== selected) return;
        if (!daily.exists) {
          fill(entryCard, head(daily), startNote(day, async () => { await reload(); }, { label: 'Create this note' }));
          return;
        }
        const editor = sectionsEditor(daily);
        flush = editor.flush;
        fill(entryCard, head(daily), editor.el,
          h('div', { class: 'journal-section' }, h('h3', {}, 'Habits'), habitsList(daily, board, { onChange: () => reloadList() })));
      } catch (error) {
        fill(entryCard, head(null), h('p', { class: 'muted' }, error.message));
      }
    }

    async function reloadList() {
      try {
        journal = await api('/api/journal');
        paintOverview();
      } catch (error) { reportError(error); }
    }

    async function reload() {
      await reloadList();
      await paintEntry();
    }

    instance = {
      select(day) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day === selected) return;
        selected = day;
        if (journal) paintOverview();
        paintEntry();
      },
    };

    reload();
    const onUnload = () => flush();
    window.addEventListener('beforeunload', onUnload);
    return () => {
      flush();
      instance = null;
      window.removeEventListener('beforeunload', onUnload);
    };
  },
};
