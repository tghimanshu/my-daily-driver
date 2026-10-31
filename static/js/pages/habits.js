// Habits: the streak board the vault's habits page draws with Dataview, built
// from the same checkboxes in the daily notes.

import { h, api, isoDate, fmtDay, parseIso, plural, withTip, reportError, fill } from '../lib.js';
import { store } from '../store.js';
import { barStrip } from '../charts.js';
import { vaultSetup } from './daily.js';

let windowDays = 30;

function pct(x) { return Math.round(x * 100) + '%'; }

export default {
  render(view) {
    const today = isoDate();
    const summary = h('p', { class: 'sub' }, 'Loading…');
    const range = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Window' });
    const tiles = h('div', { class: 'tiles', style: { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' } });
    const boardCard = h('section', { class: 'card' });
    const totalsCard = h('section', { class: 'card', style: { marginTop: '16px' } });

    view.append(
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Habits'), summary), h('div', { class: 'page-actions' }, range)),
      tiles, boardCard, totalsCard);

    if (!store.vault || !store.vault.configured) {
      fill(view, vaultSetup(store.vault));
      return;
    }

    function paintRange() {
      fill(range, ...[14, 30, 90].map((n) => h('button', {
        type: 'button', 'aria-pressed': n === windowDays ? 'true' : 'false',
        onclick: () => { windowDays = n; paintRange(); load(); },
      }, n + ' days')));
    }
    paintRange();

    function paint(board) {
      const habits = board.habits;
      const days = board.days;
      const noteDays = new Set(board.notes);
      summary.textContent = plural(habits.length, 'habit') + ' from ' + store.vault.daily_template + ' · ' +
        noteDays.size + ' of the last ' + days.length + ' days have a note';

      const todayIndex = days.length - 1;
      const doneToday = habits.filter((x) => x.cells[todayIndex]).length;
      const best = habits.reduce((a, b) => (b.streak > (a ? a.streak : -1) ? b : a), null);
      const ticks = (from) => habits.reduce((sum, x) => sum + x.cells.slice(from).filter(Boolean).length, 0);
      const written = (from) => days.slice(from).filter((d) => noteDays.has(d)).length * habits.length;
      const week = written(-7) ? ticks(-7) / written(-7) : 0;
      const all = written(0) ? ticks(0) / written(0) : 0;
      const t = (k, v, n) => h('div', { class: 'tile' }, h('p', { class: 'k' }, k), h('p', { class: 'v' }, v), h('p', { class: 'n' }, n));
      fill(tiles, 
        t('Today', doneToday + ' / ' + habits.length, noteDays.has(today) ? (doneToday === habits.length ? 'Clean sweep' : 'Keep going') : 'No note yet today'),
        t('Best streak', best ? best.streak + 'd' : '–', best ? best.key + ' ' + best.label : ''),
        t('Last 7 days', pct(week), 'of habits on days with a note'),
        t(days.length + ' days', pct(all), 'completion over the window'));

      // The board: one row a habit, one column a day.
      const head = h('tr', {},
        h('th', { class: 'name', scope: 'col' }, 'Habit'),
        h('th', { scope: 'col' }, 'Streak'),
        h('th', { scope: 'col' }, '7d'),
        h('th', { scope: 'col' }, 'Rate'),
        days.map((d) => {
          const date = parseIso(d);
          const weekend = date.getDay() === 0 || date.getDay() === 6;
          return h('th', { class: 'day-col' + (weekend ? ' weekend' : ''), scope: 'col', title: fmtDay(d) },
            days.length > 31 ? (date.getDate() === 1 || d === days[0] ? date.toLocaleDateString([], { month: 'short' }) : '') : String(date.getDate()));
        }));
      const rows = habits.map((habit) => h('tr', {},
        h('td', { class: 'name' }, habit.key + ' ' + habit.label),
        h('td', { class: 'num' }, habit.streak ? habit.streak + 'd' : '–'),
        h('td', { class: 'num' }, habit.last7 + '/7'),
        h('td', { class: 'num' }, pct(habit.rate)),
        habit.cells.map((cell, i) => {
          const sq = h('div', { class: 'sq' + (cell === null ? ' none' : cell ? ' on' : '') + (i === todayIndex ? ' today' : ''), tabindex: '-1' });
          withTip(sq, fmtDay(days[i]) + ' · ' + (cell === null ? 'no note' : cell ? 'done' : 'missed'));
          return h('td', {}, sq);
        })));
      fill(boardCard, 
        h('div', { class: 'card-head' }, h('h2', {}, 'Streak board'), h('span', { class: 'spacer' }),
          h('span', { class: 'key' },
            h('span', {}, h('i', { style: { background: 'var(--heat-3)' } }), 'done'),
            h('span', {}, h('i', { style: { background: 'var(--heat-0)' } }), 'missed'),
            h('span', {}, h('i', { style: { boxShadow: 'inset 0 0 0 1px var(--border-strong)' } }), 'no note'))),
        habits.length
          ? h('div', { class: 'board-wrap' }, h('table', { class: 'board' }, h('thead', {}, head), h('tbody', {}, rows)))
          : h('p', { class: 'muted' }, 'No habits in the daily template yet. Add lines like "- [ ] 🏃 Run" under its Habits heading.'),
        h('p', { class: 'muted', style: { margin: '12px 0 0', fontSize: '0.82rem' } },
          'A streak counts from yesterday until today is ticked, so it never reads zero first thing in the morning. Emoji are the join key: renaming one in the template starts that habit fresh.'));

      const points = days.map((d, i) => {
        const n = habits.filter((x) => x.cells[i]).length;
        return { value: n, highlight: i === todayIndex, label: fmtDay(d) + ': ' + (noteDays.has(d) ? n + '/' + habits.length + ' habits' : 'no note') };
      });
      fill(totalsCard, 
        h('div', { class: 'card-head' }, h('h2', {}, 'Habits ticked per day')),
        barStrip(points, { max: habits.length, ariaLabel: 'Habits ticked each day' }),
        h('div', { class: 'axis-row' }, h('span', {}, fmtDay(days[0])), h('span', {}, 'Today')));
    }

    async function load() {
      try {
        paint(await api('/api/habits?days=' + windowDays + '&date=' + today));
      } catch (error) { reportError(error); }
    }
    load();
  },
};
