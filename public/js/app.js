import { html, render, useEffect, useRef, useState } from '../vendor/preact-htm.js';
import { api, getTheme, go, loadConfig, setTheme, setUser, startLeaguePolling, stopLeaguePolling, useAppState, useRoute } from './store.js';
import { Avatar, Icon, Logo } from './ui.js';
import { AuthScreen } from './views/auth.js';
import { Builder } from './views/builder.js';
import { Dashboard } from './views/dashboard.js';
import { FundPage } from './views/fund.js';
import { ManagerPage, RulesPage, SettingsPage } from './views/pages.js';

function UserMenu({ user }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => !ref.current?.contains(e.target) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const theme = getTheme();
  const nextTheme = { auto: 'light', light: 'dark', dark: 'auto' }[theme];
  const signOut = async () => {
    await api('POST', '/api/auth/logout').catch(() => {});
    setUser(null);
    go('/');
  };
  return html`<div class="menu-wrap" ref=${ref}>
    <button type="button" aria-label="Account menu" aria-expanded=${open} onClick=${() => setOpen(!open)}><${Avatar} user=${user} size=${32} /></button>
    ${open &&
    html`<div class="menu" onClick=${() => setOpen(false)}>
      <div class="me"><b>${user.displayName}</b><span>@${user.username}${user.isAdmin ? ' · Commissioner' : ''}</span></div>
      <hr />
      <a href=${`#/u/${user.username}`}>My funds</a>
      <a href="#/settings">Settings</a>
      <a href="#/rules">How it works</a>
      <button type="button" onClick=${(e) => (e.stopPropagation(), setTheme(nextTheme))}>Appearance: ${{ auto: 'Auto', light: 'Light', dark: 'Dark' }[theme]}</button>
      <hr />
      <button type="button" onClick=${signOut}>Sign out</button>
    </div>`}
  </div>`;
}

/** Phones get the main destinations at thumb height. Hidden on wider screens. */
function TabBar({ user, path }) {
  const tabs = [
    ['#/', 'League', Icon.league, path === '/' || path.startsWith('/f/') || (path.startsWith('/u/') && path !== `/u/${user?.username}`)],
    user && [`#/u/${user.username}`, 'My funds', Icon.person, path === `/u/${user.username}`],
    ['#/new', 'New fund', Icon.newFund, path === '/new'],
    ['#/rules', 'Rules', Icon.rules, path === '/rules'],
  ].filter(Boolean);
  return html`<nav class="tabbar" aria-label="Main">
    ${tabs.map(([href, label, icon, on]) => html`<a class=${on ? 'tab on' : 'tab'} href=${href} aria-current=${on ? 'page' : undefined} key=${href}>${icon(24)}<span>${label}</span></a>`)}
  </nav>`;
}

function Nav({ user, path }) {
  const on = (test) => (test ? 'nav-link on' : 'nav-link');
  if (!user) {
    return html`<header class="nav">
      <div class="nav-in">
        <a class="brand" href="#/" aria-label="ETFantasy home"><${Logo} /><span>ETFantasy</span></a>
        <nav class="nav-links">
          <a class=${on(path === '/' || path.startsWith('/f/') || path.startsWith('/u/'))} href="#/">League</a>
          <a class=${on(path === '/rules')} href="#/rules">Rules</a>
        </nav>
        <div class="nav-right">
          <a class="btn ghost" href="#/login">Sign in</a>
          <a class="btn blue new-btn" href="#/new">${Icon.plus(12)}<span class="new-label">New fund</span></a>
        </div>
      </div>
    </header>
    <${TabBar} user=${user} path=${path} />`;
  }
  return html`<header class="nav">
    <div class="nav-in">
      <a class="brand" href="#/" aria-label="ETFantasy home"><${Logo} /><span>ETFantasy</span></a>
      <nav class="nav-links">
        <a class=${on(path === '/' || path.startsWith('/f/'))} href="#/">League</a>
        <a class=${on(path === `/u/${user.username}`)} href=${`#/u/${user.username}`}>My funds</a>
        <a class=${on(path === '/rules')} href="#/rules">Rules</a>
      </nav>
      <div class="nav-right">
        <a class="btn blue new-btn" href="#/new">${Icon.plus(12)}<span class="new-label">New fund</span></a>
        <${UserMenu} user=${user} />
      </div>
    </div>
  </header>
  <${TabBar} user=${user} path=${path} />`;
}

function Toasts({ toasts }) {
  return html`<div class="toasts" aria-live="polite">${toasts.map((t) => html`<div class="toast" key=${t.id}>${t.message}</div>`)}</div>`;
}

function App() {
  const app = useAppState();
  const path = useRoute();
  const [bootError, setBootError] = useState(null);

  useEffect(() => {
    loadConfig().catch((err) => setBootError(err.message));
  }, []);
  useEffect(() => {
    startLeaguePolling();
    return stopLeaguePolling;
  }, [app.user?.id]);

  if (bootError) return html`<div class="auth"><div class="auth-in empty"><strong>ETFantasy is not responding</strong>${bootError}</div></div>`;
  if (!app.config) return null;

  // Watching is open to everyone. These pages need an account.
  const signInPage = ['/login', '/signup', '/forgot'].includes(path) || path.startsWith('/reset/');
  const needsAccount = path === '/new' || path === '/settings';
  if (path.startsWith('/reset/') || (!app.user && (signInPage || needsAccount))) {
    return html`<${AuthScreen} path=${path} config=${app.config} /><${Toasts} toasts=${app.toasts} />`;
  }

  let view;
  if (path === '/' || signInPage) view = html`<${Dashboard} />`;
  else if (path === '/new') view = html`<${Builder} />`;
  else if (path.startsWith('/f/')) view = html`<${FundPage} key=${path} ticker=${decodeURIComponent(path.slice(3))} />`;
  else if (path.startsWith('/u/')) view = html`<${ManagerPage} key=${path} username=${decodeURIComponent(path.slice(3))} />`;
  else if (path === '/settings') view = html`<${SettingsPage} />`;
  else if (path === '/rules') view = html`<${RulesPage} />`;
  else view = html`<main class="page narrow"><div class="card empty"><strong>Nothing here</strong>That page does not exist. <a class="link" href="#/">Back to the league</a></div></main>`;

  return html`<${Nav} user=${app.user} path=${path} />${view}<${Toasts} toasts=${app.toasts} />`;
}

render(html`<${App} />`, document.getElementById('app'));
