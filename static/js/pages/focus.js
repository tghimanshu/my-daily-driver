// The pomodoro. The server owns the timer; this module keeps one copy of its
// state for every page (the sidebar chip, Today, this page), ticks the display
// from the due time the server gave, and rings when a round ends.

import { h, api, CSRF, plural, addDays, fmtDay, withTip, reportError, fill } from '../lib.js';

const RING_RADIUS = 52;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const POLL_MS = 30000;

function clockText(seconds) {
  const left = Math.max(0, Math.round(seconds));
  return Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
}

export const focusEngine = {
  state: null,
  dueAt: 0,
  skewMs: 0,
  busy: false,
  rang: false,
  audio: null,
  subscribers: new Set(),
  clockText,

  subscribe(fn) {
    this.subscribers.add(fn);
    if (this.state) fn(this.state, this.remaining());
    return () => this.subscribers.delete(fn);
  },

  notify() {
    const left = this.remaining();
    this.subscribers.forEach((fn) => { try { fn(this.state, left); } catch (e) { console.error(e); } });
  },

  remaining() {
    const s = this.state;
    if (!s) return 0;
    if (!s.running) return s.remaining;
    return Math.max(0, Math.round((this.dueAt - (Date.now() + this.skewMs)) / 1000));
  },

  apply(state) {
    if (!state) return;
    if (this.state && this.state.mode !== state.mode) this.rang = false;
    this.state = state;
    this.dueAt = Date.now() + state.remaining * 1000;
    this.skewMs = state.remaining_at * 1000 - Date.now();
    this.notify();
  },

  async load() {
    try { this.apply(await api('/api/pomodoro')); } catch (error) { console.error(error); }
  },

  async act(action, extra = {}) {
    if (this.busy) return null;
    this.busy = true;
    this.notify();
    try {
      const response = await fetch('/api/pomodoro', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ action, csrf_token: CSRF, ...extra }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'HTTP ' + response.status);
      if (action === 'start') this.rang = false;
      this.busy = false;
      this.apply(data);
      return data;
    } catch (error) {
      this.busy = false;
      this.notify();
      reportError(error);
      return null;
    }
  },

  toggle() { return this.act(this.state && this.state.running ? 'pause' : 'start'); },

  tick() {
    if (!this.state) return;
    this.notify();
    if (this.state.running && this.remaining() <= 0 && !this.rang) {
      this.rang = true;
      this.chime();
      // The server moves to the next mode on the read after a round ends.
      this.load();
    }
  },

  chime() {
    // Two short notes made here rather than shipped as a file, so a timer that
    // says time is up does not depend on a second request to make noise.
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this.audio = this.audio || new Ctx();
      if (this.audio.state === 'suspended') this.audio.resume();
      [0, 0.24].forEach((offset) => {
        const at = this.audio.currentTime + offset;
        const tone = this.audio.createOscillator();
        const gain = this.audio.createGain();
        tone.type = 'sine';
        tone.frequency.value = 660;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.16, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
        tone.connect(gain).connect(this.audio.destination);
        tone.start(at);
        tone.stop(at + 0.22);
      });
    } catch (error) {
      console.warn('pomodoro chime unavailable', error);
    }
  },

  start() {
    this.load();
    setInterval(() => this.tick(), 1000);
    setInterval(() => this.load(), POLL_MS);
  },
};

export function statusLine(state, left) {
  if (!state) return 'Loading your timer…';
  if (state.notice) return state.notice;
  if (state.running) return state.label + ' · ' + clockText(left) + ' left';
  if (state.remaining < state.total) return 'Paused at ' + clockText(state.remaining) + ' of ' + state.label.toLowerCase();
  const s = state.settings;
  return state.is_break
    ? 'Break ready · ' + clockText(state.remaining)
    : s.work_minutes + ' min focus, ' + s.short_break_minutes + ' min break · goal ' + s.daily_goal;
}

export function toggleLabel(state) {
  if (!state) return 'Start';
  if (focusEngine.busy) return 'Working…';
  if (state.running) return 'Pause';
  return state.remaining < state.total ? 'Resume' : 'Start';
}

export function ring(size = 'big') {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('aria-hidden', 'true');
  const track = document.createElementNS(svgNS, 'circle');
  const value = document.createElementNS(svgNS, 'circle');
  for (const c of [track, value]) { c.setAttribute('cx', 60); c.setAttribute('cy', 60); c.setAttribute('r', RING_RADIUS); }
  track.setAttribute('class', 'track');
  value.setAttribute('class', 'value');
  value.setAttribute('stroke-dasharray', RING_LENGTH.toFixed(2));
  svg.append(track, value);
  const time = h('div', { class: 't', role: 'timer' }, '--:--');
  const phase = h('div', { class: 'p' }, 'Focus');
  const el = h('div', { class: 'ring ' + size }, svg, h('div', { class: 'readout' }, time, phase));
  return {
    el,
    paint(state, left) {
      if (!state) return;
      // Empties as the round runs down, so the remaining time reads as an area.
      const spent = Math.min(1, Math.max(0, 1 - left / (state.total || 1)));
      value.setAttribute('stroke-dashoffset', (RING_LENGTH * (1 - spent)).toFixed(2));
      el.classList.toggle('break', Boolean(state.is_break));
      time.textContent = clockText(left);
      phase.textContent = state.label;
    },
  };
}

function weekBars(state) {
  const byDate = {};
  (state.history || []).forEach((d) => { byDate[d.date] = d.rounds || 0; });
  byDate[state.date] = state.rounds_today;
  // Scaled to the goal rather than the best day, so a good week reads as one.
  const peak = Math.max(Number(state.daily_goal) || 0, 1, ...Object.values(byDate));
  const bars = h('div', { class: 'bars', role: 'img', 'aria-label': 'Focus rounds over the last 7 days' });
  let total = 0;
  for (let back = 6; back >= 0; back -= 1) {
    const day = addDays(state.date, -back);
    const rounds = byDate[day] || 0;
    total += rounds;
    const bar = h('div', { class: 'bar' + (rounds ? '' : ' zero') + (back === 0 ? ' today' : ''), tabindex: '0' },
      h('span', { style: { height: Math.round((rounds / peak) * 100) + '%' } }));
    withTip(bar, fmtDay(day) + ': ' + plural(rounds, 'round'));
    bars.append(bar);
  }
  return { bars, total };
}

let keyHandler = null;

export default {
  render(view) {
    const r = ring();
    const toggle = h('button', { class: 'btn primary', type: 'button', onclick: () => focusEngine.toggle() }, 'Start');
    const reset = h('button', { class: 'btn', type: 'button', onclick: () => focusEngine.act('reset') }, 'Reset');
    const skip = h('button', { class: 'btn ghost', type: 'button', onclick: () => focusEngine.act('skip') }, 'Skip');
    const note = h('p', { class: 'focus-note', 'aria-live': 'polite' });
    const rounds = h('b', {}, '0');
    const minutes = h('b', {}, '0m');
    const goal = h('b', {}, '–');
    const weekBox = h('div', {});
    const weekTotal = h('span', {});

    let clearArmed = null;
    const clear = h('button', { class: 'btn ghost small', type: 'button' }, 'Clear today');
    clear.addEventListener('click', () => {
      // Two clicks rather than a modal: a day's count is worth one extra press.
      if (clearArmed) {
        clearTimeout(clearArmed); clearArmed = null; clear.textContent = 'Clear today';
        focusEngine.act('clear_today');
        return;
      }
      clear.textContent = 'Click again to clear';
      clearArmed = setTimeout(() => { clearArmed = null; clear.textContent = 'Clear today'; }, 4000);
    });

    const fields = [
      ['work_minutes', 'Focus (min)', 1, 180],
      ['short_break_minutes', 'Short break (min)', 0, 60],
      ['long_break_minutes', 'Long break (min)', 0, 90],
      ['rounds', 'Rounds per long break', 1, 12],
      ['daily_goal', 'Daily goal (rounds)', 0, 24],
    ];
    const saved = h('span', { class: 'muted', 'aria-live': 'polite' });
    const form = h('form', {},
      h('div', { class: 'fields' }, fields.map(([name, label, min, max]) => h('div', {},
        h('label', { class: 'field-label', for: 'pf-' + name }, label),
        h('input', { class: 'input', id: 'pf-' + name, name, type: 'number', min, max, step: 1 })))),
      h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center', marginTop: '14px' } },
        h('button', { class: 'btn', type: 'submit' }, 'Save'), saved));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const values = {};
      fields.forEach(([name]) => { values[name] = form.elements[name].value; });
      if (await focusEngine.act('settings', values)) saved.textContent = 'Saved. A round in progress restarts at the new length.';
    });

    view.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Focus'), h('p', { class: 'sub' }, 'The timer lives on the server, so it survives reloads, closed tabs and a sleeping laptop.')),
        h('div', { class: 'page-actions' }, clear)),
      h('div', { class: 'grid two' },
        h('section', { class: 'card' },
          h('div', { class: 'focus-main' }, r.el,
            h('div', { class: 'focus-side' },
              h('div', { class: 'focus-actions' }, toggle, reset, skip),
              note,
              h('div', { class: 'legend' },
                h('span', {}, 'Rounds today ', rounds),
                h('span', {}, 'Focused ', minutes),
                h('span', {}, 'Goal ', goal))))),
        h('div', { class: 'stack' },
          h('section', { class: 'card' },
            h('div', { class: 'card-head' }, h('h2', {}, 'This week'), h('span', { class: 'spacer' }), weekTotal),
            weekBox),
          h('details', { class: 'card' }, h('summary', {}, 'Customize the cycle'), form))),
    );

    let lastDate = null;
    let lastRounds = null;
    const off = focusEngine.subscribe((state, left) => {
      if (!state) return;
      r.paint(state, left);
      toggle.textContent = toggleLabel(state);
      [toggle, reset, skip, clear].forEach((b) => { b.disabled = focusEngine.busy; });
      note.textContent = statusLine(state, left);
      rounds.textContent = state.rounds_today;
      minutes.textContent = state.focused_minutes_today + 'm';
      goal.textContent = Number(state.daily_goal) > 0 ? state.rounds_today + ' / ' + state.daily_goal : 'off';
      if (state.date !== lastDate || state.rounds_today !== lastRounds) {
        lastDate = state.date; lastRounds = state.rounds_today;
        const { bars, total } = weekBars(state);
        fill(weekBox, bars, h('div', { class: 'axis-row' }, h('span', {}, fmtDay(addDays(state.date, -6))), h('span', {}, 'Today')));
        weekTotal.textContent = plural(total, 'round');
      }
      // Never overwrite a field being typed into; a poll lands every 30s.
      if (!form.contains(document.activeElement)) {
        fields.forEach(([name]) => { form.elements[name].value = state.settings[name]; });
      }
    });

    keyHandler = (event) => {
      if (event.key === ' ' && !event.target.closest('input, textarea, button, select, a') && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        focusEngine.toggle();
      }
    };
    document.addEventListener('keydown', keyHandler);
    return () => { off(); document.removeEventListener('keydown', keyHandler); };
  },
};

