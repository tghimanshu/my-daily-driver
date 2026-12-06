// Servers: uptime of the self-hosted sites in SELF_HOSTED_SITES, each linked
// (via its open link when it has one) so this page doubles as the homelab start page. Status is a
// reserved color and always comes with an icon and words.

import { h, plural, reportError, fill } from '../lib.js';
import { store, on, loadSites } from '../store.js';

const SLOW_MS = 1500;

function statusIcon(kind) {
  const path = kind === 'up' ? 'M5 12.5l4.5 4.5L19 7.5' : kind === 'slow' ? 'M12 7v6M12 17h.01' : 'M7 7l10 10M17 7L7 17';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.innerHTML = `<path d="${path}"/>`;
  return h('span', { class: 'status-icon ' + kind, 'aria-hidden': 'true' }, svg);
}

export default {
  render(view) {
    const sub = h('p', { class: 'sub' }, 'Checking…');
    const button = h('button', { class: 'btn', type: 'button' }, 'Check now');
    const card = h('section', { class: 'card' });
    view.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Servers'), sub), h('div', { class: 'page-actions' }, button)), card);

    function paint() {
      const data = store.sites;
      if (!data) return;
      if (!data.configured) {
        sub.textContent = 'Nothing monitored yet';
        fill(card, h('div', { class: 'empty' }, h('h3', {}, 'No sites configured'),
          h('p', {}, 'Add them to .env as ', h('code', {}, 'SELF_HOSTED_SITES=blog=https://blog.example.com,immich=http://10.0.0.4:2283'),
            ', then restart. Append ', h('code', {}, '|keyword'), ' to require a string in the response body.')));
        return;
      }
      sub.textContent = data.down
        ? plural(data.down, 'service') + ' down of ' + data.configured
        : 'All ' + plural(data.configured, 'service') + ' operational';
      fill(card, h('div', { class: 'site-list', role: 'list' }, data.sites.map((site) => {
        const slow = site.up && site.latency_ms != null && site.latency_ms > SLOW_MS;
        const kind = !site.up ? 'down' : slow ? 'slow' : 'up';
        return h('div', { class: 'site ' + (site.up ? 'up' : 'down'), role: 'listitem' },
          statusIcon(kind),
          h('span', { class: 'name' }, site.name || site.url),
          h('a', { class: 'target', href: site.link || site.url, target: '_blank', rel: 'noopener' }, (site.link || site.url).replace(/^https?:\/\//, '')),
          h('span', { class: 'detail' }, site.up ? (slow ? 'Slow response' : 'Operational') : (site.detail || 'Unreachable')),
          h('span', { class: 'latency' }, site.latency_ms == null ? '–' : site.latency_ms + ' ms'));
      })));
    }

    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = 'Checking…';
      try { await loadSites(true); } catch (error) { reportError(error); }
      button.disabled = false;
      button.textContent = 'Check now';
    });

    card.append(h('span', { class: 'skeleton' }), h('span', { class: 'skeleton' }));
    paint();
    const off = on((key) => { if (key === 'sites') paint(); });
    loadSites().catch((error) => { sub.textContent = error.message; });
    const poll = setInterval(() => { if (!document.hidden) loadSites().catch(() => {}); }, 60000);
    return () => { off(); clearInterval(poll); };
  },
};
