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
let leagueLoadedAt = 0; // by this device's clock
let pollRun = 0;
export async function refreshLeague() {
  try {
    state.league = await api('GET', '/api/league');
    state.leagueError = null;
    leagueLoadedAt = Date.now();
  } catch (err) {
    state.leagueError = err.message;
  }
  emit();
}

/** Keep the league fresh while the tab is visible: every 20s in market hours, every minute otherwise. */
export function startLeaguePolling() {
  stopLeaguePolling();
  const run = pollRun;
  const tick = async () => {
    if (!document.hidden) await refreshLeague();
    if (run !== pollRun) return; // stopped, or restarted, while that was loading
    // Nothing to show yet: try again soon rather than leaving an error on screen for a minute.
    leagueTimer = setTimeout(tick, !state.league ? 5_000 : state.league.market?.open ? 20_000 : 60_000);
  };
  tick();
  document.addEventListener('visibilitychange', onVisible);
}
export function stopLeaguePolling() {
  pollRun++;
  clearTimeout(leagueTimer);
  document.removeEventListener('visibilitychange', onVisible);
}
function onVisible() {
  if (!document.hidden && Date.now() - leagueLoadedAt > 20_000) refreshLeague();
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

// --- The season ahead ---
/** Before the season starts: { year, day: 'January 1' }. Once it has started: null, and every notice about it goes away. */
export function upcomingSeason() {
  const season = state.config?.season;
  if (!season?.startsAt || Date.now() >= season.startsAt) return null;
  return { year: season.year, day: new Date(season.startsAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'America/New_York' }) };
}
const seasonDay = (ms, opts) => new Date(ms).toLocaleDateString('en-US', { ...opts, timeZone: 'America/New_York' });
/**
 * Once the season has begun: { year, day: 'January 1', eve: 'December 31', fresh }, where
 * fresh means it began within the last ten days. Before that: null.
 */
export function currentSeason() {
  const season = state.config?.season;
  if (!season?.startsAt || Date.now() < season.startsAt) return null;
  return {
    year: season.year,
    startsAt: season.startsAt,
    day: seasonDay(season.startsAt, { month: 'long', day: 'numeric' }),
    eve: seasonDay(season.startsAt - 3600_000, { month: 'long', day: 'numeric' }),
    fresh: Date.now() - season.startsAt < 10 * 86400_000,
  };
}
/** Hide the site-wide season notice on this device. */
export function dismissSeasonNote(year) {
  try {
    localStorage.setItem('etf-season-note', String(year));
  } catch {}
  emit();
}
export const seasonNoteDismissed = (year) => saved('etf-season-note') === String(year);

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
// Each history entry gets a number, and we remember how far down it was scrolled. A new
// page starts at the top; going Back returns you to where you were on the old one.
const scrolls = new Map();
let entry = 0;
function enterPage() {
  const known = history.state?.etfEntry;
  entry = known ?? Date.now() + Math.random();
  try {
    if (known == null) history.replaceState({ ...history.state, etfEntry: entry }, '');
  } catch {}
  return known != null; // true when we have been on this entry before
}

export function useRoute() {
  const read = () => (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const [path, setPath] = useState(read());
  useEffect(() => {
    try {
      history.scrollRestoration = 'manual';
    } catch {}
    enterPage();
    const onScroll = () => scrolls.set(entry, window.scrollY);
    const fn = () => {
      const back = enterPage();
      const y = (back && scrolls.get(entry)) || 0;
      setPath(read());
      window.scrollTo(0, 0);
      // Once the page has drawn, so there is something to scroll to.
      if (y) {
        let done = false;
        const restore = () => {
          if (done) return;
          done = true;
          window.scrollTo(0, y);
        };
        requestAnimationFrame(() => requestAnimationFrame(restore));
        setTimeout(restore, 150); // in case frames are not being drawn right now
      }
    };
    window.addEventListener('hashchange', fn);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('hashchange', fn);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
  return path;
}

/** decodeURIComponent that hands back the raw text when the address is mangled, instead of throwing. */
export function safeDecode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

// --- Derived league helpers ---
export const userById = (league, id) => league?.users.find((u) => u.id === id);

/** Funds ranked by a metric, best first. */
export function ranked(funds, metric = 'ret') {
  return [...funds].sort((a, b) => b[metric] - a[metric] || a.createdAt - b.createdAt);
}
