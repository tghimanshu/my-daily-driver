// Coding: GitHub activity and LeetCode progress.

import { h, fmtDay, plural, reportError, iconButton, fill } from '../lib.js';
import { store, on, loadDashboard } from '../store.js';
import { barStrip } from '../charts.js';

function initials(name) {
  const clean = String(name || '').replace(/[^a-zA-Z0-9 ]/g, ' ').trim();
  return clean ? clean.split(/\s+/).slice(0, 2).map((p) => p[0].toUpperCase()).join('') : '·';
}

function avatar(url, name) {
  const box = h('div', { class: 'avatar', 'aria-hidden': 'true' }, initials(name));
  if (url) {
    const img = h('img', { alt: '', referrerpolicy: 'no-referrer' });
    img.addEventListener('load', () => fill(box, img));
    img.src = url;
  }
  return box;
}

const stat = (k, v) => h('div', { class: 'stat' }, h('p', { class: 'k' }, k), h('p', { class: 'v' }, v));

function disconnected(name, reason, href) {
  return h('div', { class: 'empty' }, h('h3', {}, name + ' is not connected'), h('p', {}, reason || 'Connect it to see your activity here.'),
    h('a', { class: 'btn primary', href }, 'Connect ' + name));
}

function githubCard(gh) {
  const card = h('section', { class: 'card' });
  if (!gh || !gh.connected) {
    card.append(h('div', { class: 'card-head' }, h('h2', {}, 'GitHub')), disconnected('GitHub', gh && gh.reason, '/auth/github'));
    return card;
  }
  const days = gh.days || [];
  card.append(
    h('div', { class: 'card-head' }, avatar(gh.avatar, gh.name || gh.username),
      h('div', {}, h('h2', {}, gh.name || gh.username), h('span', { class: 'meta' }, 'GitHub · @' + gh.username)),
      h('span', { class: 'spacer' }), gh.url ? h('a', { class: 'btn ghost small', href: gh.url, target: '_blank', rel: 'noopener' }, 'Profile') : null),
    h('div', { class: 'stats' },
      stat('Today', gh.today_commit_count),
      stat('Streak', plural(gh.current_streak || 0, 'day')),
      stat('30d activity', gh.activity_count),
      stat('Best streak', plural(gh.longest_streak || 0, 'day')),
      stat('Public repos', gh.public_repos),
      stat('Top repo', gh.top_repo || '–')),
    h('div', { class: 'block-title' }, h('span', {}, 'Public activity, last 30 days'), h('span', {}, plural(gh.today_commit_count || 0, 'event') + ' today')),
    days.length
      ? barStrip(days.map((d, i) => ({ value: d.count || 0, highlight: i === days.length - 1, label: fmtDay(d.date) + ': ' + plural(d.count || 0, 'event') })), { ariaLabel: 'GitHub events per day' })
      : h('p', { class: 'muted' }, 'No activity data.'),
    days.length ? h('div', { class: 'axis-row' }, h('span', {}, fmtDay(days[0].date)), h('span', {}, 'Today')) : null);
  return card;
}

function leetcodeCard(lc) {
  const card = h('section', { class: 'card' });
  if (!lc || !lc.connected) {
    card.append(h('div', { class: 'card-head' }, h('h2', {}, 'LeetCode')), disconnected('LeetCode', lc && lc.reason, '/auth/leetcode'));
    return card;
  }
  const easy = Number(lc.easy) || 0;
  const medium = Number(lc.medium) || 0;
  const hard = Number(lc.hard) || 0;
  const total = easy + medium + hard;
  const w = (n) => (total ? (n / total) * 100 : 0) + '%';
  card.append(
    h('div', { class: 'card-head' }, avatar(lc.avatar, lc.name || lc.username),
      h('div', {}, h('h2', {}, lc.name || lc.username), h('span', { class: 'meta' }, 'LeetCode · ' + lc.username)),
      h('span', { class: 'spacer' }), lc.username ? h('a', { class: 'btn ghost small', href: 'https://leetcode.com/u/' + encodeURIComponent(lc.username) + '/', target: '_blank', rel: 'noopener' }, 'Profile') : null),
    h('div', { class: 'stats' },
      stat('Solved today', lc.today_solved_count),
      stat('Streak', plural(lc.current_streak || 0, 'day')),
      stat('Acceptance', Number(lc.acceptance_rate || 0).toFixed(1) + '%'),
      stat('Total solved', total),
      stat('Ranking', lc.ranking ? '#' + Number(lc.ranking).toLocaleString() : '–'),
      stat('Hard', hard)),
    h('div', { class: 'block-title' }, h('span', {}, 'Solved by difficulty'), h('span', {}, plural(total, 'problem'))),
    // Difficulty is ordered, so it takes ordered steps of one hue, with the
    // labels and counts beside it carrying the reading.
    h('div', { class: 'stacked', role: 'img', 'aria-label': `Easy ${easy}, medium ${medium}, hard ${hard}` },
      h('span', { class: 's1', style: { width: w(easy) } }), h('span', { class: 's2', style: { width: w(medium) } }), h('span', { class: 's3', style: { width: w(hard) } })),
    h('div', { class: 'key' },
      h('span', {}, h('i', { style: { background: 'var(--heat-2)' } }), 'Easy ', h('b', {}, easy)),
      h('span', {}, h('i', { style: { background: 'var(--heat-3)' } }), 'Medium ', h('b', {}, medium)),
      h('span', {}, h('i', { style: { background: 'var(--heat-4)' } }), 'Hard ', h('b', {}, hard))));
  return card;
}

export default {
  render(view) {
    const grid = h('div', { class: 'grid two' });
    const sub = h('p', { class: 'sub' }, 'Loading GitHub and LeetCode…');
    const refresh = iconButton('refresh', 'Refresh', () => { sub.textContent = 'Refreshing…'; loadDashboard(true).catch(reportError); });
    view.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Coding'), sub), h('div', { class: 'page-actions' }, refresh)), grid);

    function paint() {
      const d = store.dashboard;
      if (!d) return;
      sub.textContent = d.daily_summary ? d.daily_summary.summary : '';
      fill(grid, githubCard(d.github), leetcodeCard(d.leetcode));
    }
    grid.append(h('section', { class: 'card' }, h('span', { class: 'skeleton' }), h('span', { class: 'skeleton' })),
      h('section', { class: 'card' }, h('span', { class: 'skeleton' }), h('span', { class: 'skeleton' })));
    paint();
    const off = on((key) => { if (key === 'dashboard') paint(); });
    loadDashboard().catch((error) => { sub.textContent = error.message; });
    return off;
  },
};
