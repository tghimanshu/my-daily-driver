// Today: the journal entry, habits, the Now list, focus and the outside signals
// on one screen. Vault data draws first; GitHub and LeetCode fill in when the
// slower network calls come back.

import { h, api, post, icon, isoDate, fmtDay, greeting, plural, renderMarkdown, reportError, toast, setNavCount, fill } from '../lib.js';
import { store, on, loadDashboard, loadSites } from '../store.js';
import { sectionsEditor, habitsList, startNote, vaultSetup } from './daily.js';
import { focusEngine, ring, statusLine, toggleLabel } from './focus.js';
import { heatmap, journalValues } from '../charts.js';

const NOW_LIMIT = 5;

function tile({ k, v, unit, note, href, ratio }) {
  const value = h('p', { class: 'v' }, v, unit ? h('small', {}, unit) : null);
  const meter = ratio === undefined ? null
    : h('div', { class: 'meter-line', 'aria-hidden': 'true' }, h('span', { style: { width: Math.round(Math.min(1, ratio) * 100) + '%' } }));
  return h(href ? 'a' : 'div', { class: 'tile', href }, h('p', { class: 'k' }, k), value, h('p', { class: 'n' }, note || ''), meter);
}

export default {
  render(view) {
    const day = isoDate();
    const disposers = [];
    let flushEditor = () => {};

    const clockTime = h('span', {});
    const clockSecs = h('span', { class: 'secs' });
    const tickClock = () => {
      const now = new Date();
      clockTime.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      clockSecs.textContent = String(now.getSeconds()).padStart(2, '0');
    };
    tickClock();
    const clockTimer = setInterval(tickClock, 1000);

    const tiles = h('div', { class: 'tiles' });
    const journalCard = h('section', { class: 'card' });
    const consistency = h('section', { class: 'card' });
    const habitsCard = h('section', { class: 'card' });
    const nowCard = h('section', { class: 'card' });
    const focusCard = h('section', { class: 'card' });

    view.append(
      h('div', { class: 'page-head' },
        h('div', {},
          h('h1', {}, greeting() + (window.DD_PROFILE && window.DD_PROFILE.greet ? ', ' + window.DD_PROFILE.name.split(' ')[0] : '')),
          h('p', { class: 'sub' }, fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))),
        h('div', { class: 'clock', 'aria-hidden': 'true' }, h('div', { class: 'time' }, clockTime, clockSecs))),
      tiles,
      h('div', { class: 'grid today' },
        h('div', { class: 'stack' }, journalCard, consistency),
        h('div', { class: 'stack' }, habitsCard, nowCard, focusCard)));

    // ---------- tiles ----------
    const signal = { today: null, dashboard: store.dashboard, sites: store.sites, focus: focusEngine.state };
    function paintTiles() {
      const t = signal.today;
      const d = signal.dashboard;
      const s = signal.sites;
      const f = signal.focus;
      const habits = t && t.daily.exists ? t.daily.habits : [];
      const habitsDone = habits.filter((x) => x.done).length;
      const nowOpen = t && t.now ? t.now.tasks.filter((x) => !x.done).length : 0;
      const gh = d && d.github;
      const lc = d && d.leetcode;
      const goal = f ? Number(f.daily_goal) || 0 : 0;
      fill(tiles, 
        tile({
          k: 'Habits', v: t ? habitsDone : '–', unit: t ? '/ ' + (habits.length || (t.habits.habits || []).length) : '',
          note: !t ? 'Loading…' : !t.daily.exists ? 'No note yet today' : habitsDone === habits.length && habits.length ? 'All done today' : plural(habits.length - habitsDone, 'habit') + ' to go',
          href: '#/habits', ratio: habits.length ? habitsDone / habits.length : 0,
        }),
        tile({
          k: 'Now', v: t ? nowOpen : '–', unit: '/ ' + NOW_LIMIT,
          note: t ? (t.inbox ? plural(t.inbox, 'item') + ' in inbox' : 'Inbox empty') : 'Loading…',
          href: '#/tasks', ratio: nowOpen / NOW_LIMIT,
        }),
        tile({
          k: 'Focus', v: f ? f.rounds_today : '–', unit: goal ? '/ ' + goal : 'rounds',
          note: f ? f.focused_minutes_today + ' min focused' : 'Loading…', href: '#/focus', ratio: goal && f ? f.rounds_today / goal : undefined,
        }),
        tile({
          k: 'Commits', v: gh ? (gh.connected ? gh.today_commit_count : '–') : '…',
          note: !gh ? 'Checking GitHub' : gh.connected ? (gh.current_streak ? plural(gh.current_streak, 'day') + ' streak' : 'No streak yet') : 'GitHub not connected',
          href: '#/coding',
        }),
        tile({
          k: 'Solved', v: lc ? (lc.connected ? lc.today_solved_count : '–') : '…',
          note: !lc ? 'Checking LeetCode' : lc.connected ? lc.total_solved + ' solved in total' : 'LeetCode not connected',
          href: '#/coding',
        }),
        tile({
          k: 'Servers', v: s ? (s.configured ? s.up : '–') : '…', unit: s && s.configured ? '/ ' + s.configured : '',
          note: !s ? 'Checking' : !s.configured ? 'None configured' : s.down ? s.down + ' down: ' + s.sites.filter((x) => !x.up).map((x) => x.name).join(', ') : 'All up',
          href: '#/servers',
        }),
      );
    }
    paintTiles();
    disposers.push(on((key) => {
      if (key === 'dashboard') { signal.dashboard = store.dashboard; paintTiles(); }
      if (key === 'sites') { signal.sites = store.sites; paintTiles(); }
    }));
    loadDashboard().catch(() => {});
    loadSites().catch(() => {});

    // ---------- focus ----------
    const miniRing = ring('small');
    miniRing.el.style.width = '120px';
    miniRing.el.style.height = '120px';
    miniRing.el.querySelector('.t').style.fontSize = '1.7rem';
    const focusToggle = h('button', { class: 'btn primary small', type: 'button', onclick: () => focusEngine.toggle() }, 'Start');
    const focusNote = h('p', { class: 'muted', style: { margin: '8px 0 0', fontSize: '0.86rem' } });
    focusCard.append(
      h('div', { class: 'card-head' }, h('h2', {}, 'Focus'), h('span', { class: 'spacer' }), h('a', { class: 'btn ghost small', href: '#/focus' }, 'Open')),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '18px' } }, miniRing.el,
        h('div', {}, focusToggle, focusNote)));
    let lastRounds = null;
    disposers.push(focusEngine.subscribe((state, left) => {
      miniRing.paint(state, left);
      focusToggle.textContent = toggleLabel(state);
      focusToggle.disabled = focusEngine.busy;
      focusNote.textContent = statusLine(state, left);
      if (state && state.rounds_today !== lastRounds) {
        lastRounds = state.rounds_today;
        signal.focus = state;
        paintTiles();
      }
    }));

    // ---------- vault ----------
    function paintNow(now, inbox) {
      const open = now ? now.tasks.filter((t) => !t.done) : [];
      const list = h('ul', { class: 'checklist' });
      for (const task of open) {
        const check = h('input', { type: 'checkbox', class: 'check', 'aria-label': 'Done: ' + task.text });
        check.addEventListener('change', async () => {
          try {
            await post('/api/tasks', { action: 'toggle', source: 'tasks', line: task.line, raw: task.raw, done: check.checked });
            load();
          } catch (error) { check.checked = !check.checked; reportError(error); }
        });
        list.append(h('li', { class: 'check-row' }, check, h('span', { class: 'body' }, renderMarkdown(task.text, { inline: true }))));
      }
      const input = h('input', { class: 'input', placeholder: now ? 'Add to Now…' : 'tasks.md has no Now heading', disabled: !now, 'aria-label': 'Add a task to Now' });
      const form = h('form', { class: 'quick-add' }, input);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.disabled = true;
        try {
          await post('/api/tasks', { action: 'add', source: 'tasks', list: now.title, text });
          input.value = '';
          await load();
        } catch (error) { reportError(error); }
        input.disabled = false;
        input.focus();
      });
      const over = open.length > NOW_LIMIT;
      fill(nowCard, 
        h('div', { class: 'card-head' },
          h('h2', {}, 'Now'),
          h('span', { class: over ? 'chip warn' : 'chip' }, open.length + ' / ' + NOW_LIMIT),
          h('span', { class: 'spacer' }),
          inbox ? h('a', { class: 'chip', href: '#/tasks' }, icon('inbox'), inbox + ' in inbox') : null,
          h('a', { class: 'btn ghost small', href: '#/tasks' }, 'All tasks')),
        open.length ? list : h('p', { class: 'muted', style: { margin: 0 } }, 'Nothing in Now. Pull something up from Next, or add it here.'),
        form);
      setNavCount('tasks', open.length);
    }

    function paintJournal(daily) {
      flushEditor();
      if (!daily.exists) {
        fill(journalCard, 
          h('div', { class: 'card-head' }, h('h2', {}, 'Journal')),
          startNote(day, () => load()));
        flushEditor = () => {};
        return;
      }
      const editor = sectionsEditor(daily, { onConflict: () => toast('That section changed in another window. Reload to see it.', 'error') });
      flushEditor = editor.flush;
      fill(journalCard, 
        h('div', { class: 'card-head' },
          h('h2', {}, 'Journal'), h('span', { class: 'meta' }, daily.path),
          h('span', { class: 'spacer' }),
          h('a', { class: 'btn ghost small', href: '#/journal/' + day }, 'Open entry')),
        editor.el);
    }

    function paintHabits(today) {
      const list = habitsList(today.daily, today.habits, {
        onChange: () => {
          // A tick changes the streak and the tile; re-read rather than guess.
          refreshHabits();
        },
      });
      fill(habitsCard, 
        h('div', { class: 'card-head' }, h('h2', {}, 'Habits'), h('span', { class: 'spacer' }), h('a', { class: 'btn ghost small', href: '#/habits' }, 'Board')),
        list,
        today.daily.exists ? null : h('p', { class: 'muted', style: { margin: '8px 0 0', fontSize: '0.84rem' } }, "Start today's note to tick these off."));
    }

    async function refreshHabits() {
      try {
        const today = await api('/api/today?date=' + day);
        signal.today = today;
        paintHabits(today);
        paintTiles();
      } catch (error) { reportError(error); }
    }

    async function paintConsistency() {
      try {
        const journal = await api('/api/journal');
        fill(consistency, 
          h('div', { class: 'card-head' }, h('h2', {}, 'Consistency'), h('span', { class: 'meta' }, 'Habits ticked per daily note'),
            h('span', { class: 'spacer' }), h('a', { class: 'btn ghost small', href: '#/journal' }, 'Journal')),
          heatmap(journalValues(journal.entries), { weeks: 22, end: day, onPick: (iso) => { location.hash = '#/journal/' + iso; } }));
      } catch (error) {
        fill(consistency, h('p', { class: 'muted' }, error.message));
      }
    }

    async function load() {
      if (!store.vault || !store.vault.configured) {
        fill(journalCard, vaultSetup(store.vault));
        journalCard.className = '';
        [consistency, habitsCard, nowCard].forEach((c) => { c.hidden = true; });
        return;
      }
      try {
        const today = await api('/api/today?date=' + day);
        signal.today = today;
        paintTiles();
        paintJournal(today.daily);
        paintHabits(today);
        paintNow(today.now, today.inbox);
      } catch (error) {
        reportError(error);
      }
    }

    [journalCard, habitsCard, nowCard].forEach((card) => card.append(h('span', { class: 'skeleton' }), h('span', { class: 'skeleton', style: { width: '70%' } })));
    load();
    paintConsistency();

    // Refreshed while open, so ticks made in Obsidian show up, but never while
    // something is being typed here.
    const poll = setInterval(() => {
      if (document.hidden || view.contains(document.activeElement) && document.activeElement.matches('textarea, input')) return;
      if (day !== isoDate()) { location.reload(); return; }
      refreshHabits();
    }, 60000);

    const onUnload = () => flushEditor();
    window.addEventListener('beforeunload', onUnload);
    return () => {
      flushEditor();
      clearInterval(clockTimer);
      clearInterval(poll);
      window.removeEventListener('beforeunload', onUnload);
      disposers.forEach((d) => d());
    };
  },
};
