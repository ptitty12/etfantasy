// App state: who is signed in, the league snapshot, and the calls that change them.
import { useEffect, useState } from '../vendor/preact-htm.js';

const saved = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

export const state = { config: null, user: null, league: null, leagueError: null, toasts: [], showLegacy: saved('etf-legacy') !== 'hide' };
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());

/** Re-render the calling component whenever app state changes. */
export function useAppState() {
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((n) => n + 1);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
  return state;
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.user && !path.startsWith('/api/auth/')) setUser(null);
    const err = new Error(data.error || 'Something went wrong. Try again.');
    err.status = res.status;
    throw err;
  }
  return data;
}

export function setUser(user) {
  state.user = user;
  emit();
}

export async function loadConfig() {
  state.config = await api('GET', '/api/config');
  state.user = state.config.user;
  emit();
}

let leagueTimer = null;
export async function refreshLeague() {
  try {
    state.league = await api('GET', '/api/league');
    state.leagueError = null;
  } catch (err) {
    state.leagueError = err.message;
  }
  emit();
}

/** Keep the league fresh while the tab is visible: every 20s in market hours, every minute otherwise. */
export function startLeaguePolling() {
  stopLeaguePolling();
  const tick = async () => {
    if (!document.hidden) await refreshLeague();
    leagueTimer = setTimeout(tick, state.league?.market?.open ? 20_000 : 60_000);
  };
  tick();
  document.addEventListener('visibilitychange', onVisible);
}
export function stopLeaguePolling() {
  clearTimeout(leagueTimer);
  document.removeEventListener('visibilitychange', onVisible);
}
function onVisible() {
  if (!document.hidden && state.league && Date.now() - state.league.asOf > 20_000) refreshLeague();
}

export function toast(message) {
  const item = { id: Math.random(), message };
  state.toasts = [...state.toasts, item];
  emit();
  setTimeout(() => {
    state.toasts = state.toasts.filter((t) => t !== item);
    emit();
  }, 3600);
}

/** Show or hide the funds carried over from the 2025 game. Remembered on this device. */
export function setShowLegacy(show) {
  state.showLegacy = show;
  try {
    localStorage.setItem('etf-legacy', show ? 'show' : 'hide');
  } catch {}
  emit();
}

// --- Theme ---
export function getTheme() {
  try {
    return localStorage.getItem('etf-theme') || 'auto';
  } catch {
    return 'auto';
  }
}
export function setTheme(theme) {
  try {
    if (theme === 'auto') localStorage.removeItem('etf-theme');
    else localStorage.setItem('etf-theme', theme);
  } catch {}
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  emit();
}

// --- Routing (hash based, so the app works from any static host) ---
export const go = (path) => {
  location.hash = path;
};
export function useRoute() {
  const read = () => (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const [path, setPath] = useState(read());
  useEffect(() => {
    const fn = () => {
      setPath(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', fn);
    return () => window.removeEventListener('hashchange', fn);
  }, []);
  return path;
}

// --- Derived league helpers ---
export const userById = (league, id) => league?.users.find((u) => u.id === id);

/** Funds ranked by a metric, best first. */
export function ranked(funds, metric = 'ret') {
  return [...funds].sort((a, b) => b[metric] - a[metric] || a.createdAt - b.createdAt);
}
