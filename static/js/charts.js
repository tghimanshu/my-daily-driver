// The two chart forms the dashboard uses: a calendar heatmap (one sequential
// hue, light to dark) and a single-series bar strip. Both carry a tooltip on
// every mark and a text label, so nothing is read from color alone.

import { h, withTip, isoDate, addDays, parseIso, fmtDay } from './lib.js';

// values: Map of iso date -> { ratio 0..1, label } ; absent = no note that day.
export function heatmap(values, { weeks = 26, end = isoDate(), selected = null, onPick = null } = {}) {
  const endDate = parseIso(end);
  // Columns are weeks starting Monday, ending with the week that holds `end`.
  const offset = (endDate.getDay() + 6) % 7;
  const start = addDays(end, -offset - (weeks - 1) * 7);
  const grid = h('div', { class: 'heatmap', role: 'grid', 'aria-label': 'Daily consistency' });
  const months = h('div', { class: 'heat-months', 'aria-hidden': 'true' });
  let lastMonth = -1;
  for (let w = 0; w < weeks; w += 1) {
    const monday = parseIso(addDays(start, w * 7));
    const label = monday.getMonth() !== lastMonth ? monday.toLocaleDateString([], { month: 'short' }) : '';
    lastMonth = monday.getMonth();
    months.append(h('span', {}, w === 0 && monday.getDate() > 21 ? '' : label));
    for (let d = 0; d < 7; d += 1) {
      const iso = addDays(start, w * 7 + d);
      const entry = values.get(iso);
      const future = iso > end;
      let cls = 'cell';
      let level = 0;
      if (future) cls += ' future';
      else if (!entry) cls += ' none';
      else level = entry.ratio <= 0 ? 0 : entry.ratio < 0.34 ? 1 : entry.ratio < 0.67 ? 2 : entry.ratio < 1 ? 3 : 4;
      if (iso === selected) cls += ' selected';
      const cell = h(onPick ? 'button' : 'span', { class: cls, type: onPick ? 'button' : null, dataset: { level: String(level), date: iso } });
      if (!future) {
        withTip(cell, fmtDay(iso, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + (entry ? entry.label : 'no note'));
        if (onPick) cell.addEventListener('click', () => onPick(iso));
      } else {
        cell.tabIndex = -1;
      }
      grid.append(cell);
    }
  }
  const legend = h('div', { class: 'heat-legend' },
    h('span', {}, 'None'),
    ...[0, 1, 2, 3, 4].map((l) => h('i', { style: { background: `var(--heat-${l})` } })),
    h('span', {}, 'All habits'));
  return h('div', {}, h('div', { class: 'heatmap-wrap' }, months, grid), legend);
}

export function journalValues(entries) {
  const values = new Map();
  for (const entry of entries) {
    const total = entry.habits_total || 0;
    values.set(entry.date, {
      ratio: total ? entry.habits_done / total : 0,
      label: total ? entry.habits_done + '/' + total + ' habits' : 'note written',
    });
  }
  return values;
}

// points: [{ label, value, highlight }]
export function barStrip(points, { max = null, ariaLabel = '' } = {}) {
  const peak = Math.max(max || 0, 1, ...points.map((p) => p.value));
  const bars = h('div', { class: 'bars', role: 'img', 'aria-label': ariaLabel });
  for (const point of points) {
    const bar = h('div', { class: 'bar' + (point.value ? '' : ' zero') + (point.highlight ? ' today' : ''), tabindex: '0' },
      h('span', { style: { height: Math.round((point.value / peak) * 100) + '%' } }));
    withTip(bar, point.label);
    bars.append(bar);
  }
  return bars;
}
