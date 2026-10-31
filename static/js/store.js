// Data more than one page reads, fetched once and shared. Pages subscribe with
// on() and repaint when a key they care about changes.

import { api, setNoteIndex } from './lib.js';

export const store = {
  vault: null,
  notes: null,
  dashboard: null,
  sites: null,
};

const listeners = new Set();
export function on(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit(key) { listeners.forEach((fn) => { try { fn(key); } catch (e) { console.error(e); } }); }

export async function loadVault() {
  try {
    store.vault = await api('/api/vault');
  } catch (error) {
    store.vault = { configured: false, error: error.message };
  }
  emit('vault');
  return store.vault;
}

let notesAt = 0;
export async function loadNotes(force = false) {
  if (!force && store.notes && Date.now() - notesAt < 30000) return store.notes;
  if (!store.vault || !store.vault.configured) return [];
  const data = await api('/api/notes');
  store.notes = data.notes;
  notesAt = Date.now();
  setNoteIndex(store.notes);
  emit('notes');
  return store.notes;
}

let dashboardPromise = null;
let dashboardAt = 0;
// GitHub and LeetCode are slow network calls, so every page shares one
// payload and nothing waits on it to draw the vault data.
export function loadDashboard(force = false) {
  if (!force && store.dashboard && Date.now() - dashboardAt < 60000) return Promise.resolve(store.dashboard);
  if (dashboardPromise) return dashboardPromise;
  dashboardPromise = api('/api/dashboard')
    .then((data) => { store.dashboard = data; dashboardAt = Date.now(); emit('dashboard'); return data; })
    .finally(() => { dashboardPromise = null; });
  return dashboardPromise;
}

let sitesAt = 0;
export async function loadSites(force = false) {
  if (!force && store.sites && Date.now() - sitesAt < 60000) return store.sites;
  store.sites = await api('/api/sites' + (force ? '?refresh=1' : ''));
  sitesAt = Date.now();
  emit('sites');
  return store.sites;
}
