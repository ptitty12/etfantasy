import { Component, html, render, useEffect, useRef, useState } from '../vendor/preact-htm.js';
import { money } from './format.js';
import { api, currentSeason, dismissSeasonNote, getTheme, go, loadConfig, safeDecode, seasonNoteDismissed, setTheme, setUser, startLeaguePolling, stopLeaguePolling, upcomingSeason, useAppState, useRoute } from './store.js';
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

/** If a page breaks, say so and offer a way out instead of leaving a blank screen. */
class Guard extends Component {
  constructor() {
    super();
    this.state = { broken: false };
  }
  componentDidCatch(error) {
    console.error(error);
    this.setState({ broken: true });
  }
  render({ children }, { broken }) {
    if (!broken) return children;
    return html`<main class="page narrow"><div class="card empty" style="padding:56px 24px">
      <strong>This page hit a snag</strong>
      <p style="margin:4px auto 20px;max-width:40ch">Something went wrong showing it. Your funds are fine. Reloading usually sorts it out.</p>
      <button type="button" class="btn" onClick=${() => location.reload()}>Reload</button>
      <a class="btn ghost" href="#/" style="margin-left:8px" onClick=${() => this.setState({ broken: false })}>Back to the league</a>
    </div></main>`;
  }
}

const TITLES = { '/': 'The League', '/new': 'New fund', '/rules': 'How it works', '/settings': 'Settings', '/login': 'Sign in', '/signup': 'Join the league', '/forgot': 'Reset your password' };
function titleFor(path) {
  const page = path.startsWith('/f/') ? safeDecode(path.slice(3)).toUpperCase() : path.startsWith('/u/') ? `@${safeDecode(path.slice(3))}` : path.startsWith('/reset/') ? 'Reset your password' : TITLES[path];
  return page ? `${page} · ETFantasy` : 'ETFantasy';
}

/** One line for every visitor until the season starts: what happens to funds on day one. */
function SeasonRibbon({ cash, pending }) {
  const live = currentSeason();
  // For the first days of the season: say that it has begun and what happened to the funds.
  if (live) {
    const key = `${live.year}-live`;
    if (!live.fresh || seasonNoteDismissed(key)) return null;
    return html`<aside class="ribbon" aria-label=${`${live.year} season`}>
      <p><b>The ${live.year} season is under way.</b> ${pending ? `Funds launched before ${live.day} are being restarted at ${cash}.` : `Every fund launched before ${live.day} restarted at ${cash}, priced at the ${live.eve} close.`} <a href="#/rules">How it works</a></p>
      <button type="button" aria-label="Dismiss" onClick=${() => dismissSeasonNote(key)}>${Icon.x(10)}</button>
    </aside>`;
  }
  const season = upcomingSeason();
  if (!season || seasonNoteDismissed(season.year)) return null;
  return html`<aside class="ribbon" aria-label=${`${season.year} season`}>
    <p><b>The ${season.year} season starts ${season.day}.</b> All current and new funds begin it at ${cash} with a ${season.day} cost basis. <a href="#/rules">How it works</a></p>
    <button type="button" aria-label="Dismiss" onClick=${() => dismissSeasonNote(season.year)}>${Icon.x(10)}</button>
  </aside>`;
}

function Footer() {
  return html`<footer class="foot">ETFantasy is a game played with pretend money. Prices can lag by a few minutes. Nothing here is investment advice.</footer>`;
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
  useEffect(() => {
    document.title = titleFor(path);
  }, [path]);

  if (bootError) return html`<div class="auth"><div class="auth-in empty"><strong>ETFantasy is not responding</strong>${bootError}</div></div>`;
  if (!app.config) return null;

  // Watching is open to everyone. These pages need an account.
  const signInPage = ['/login', '/signup', '/forgot'].includes(path) || path.startsWith('/reset/');
  const needsAccount = path === '/new' || path === '/settings';
  if (path.startsWith('/reset/') || (!app.user && (signInPage || needsAccount))) {
    return html`<${Guard}><${AuthScreen} path=${path} config=${app.config} /><//><${Toasts} toasts=${app.toasts} />`;
  }

  let view;
  if (path === '/' || signInPage) view = html`<${Dashboard} />`;
  else if (path === '/new') view = html`<${Builder} />`;
  else if (path.startsWith('/f/')) view = html`<${FundPage} key=${path} ticker=${safeDecode(path.slice(3))} />`;
  else if (path.startsWith('/u/')) view = html`<${ManagerPage} key=${path} username=${safeDecode(path.slice(3))} />`;
  else if (path === '/settings') view = html`<${SettingsPage} />`;
  else if (path === '/rules') view = html`<${RulesPage} />`;
  else view = html`<main class="page narrow"><div class="card empty"><strong>Nothing here</strong>That page does not exist. <a class="link" href="#/">Back to the league</a></div></main>`;

  return html`<${Nav} user=${app.user} path=${path} /><${SeasonRibbon} cash=${money(app.config.startingCash).replace('.00', '')} pending=${app.league?.seasonPending > 0} /><${Guard} key=${path}>${view}<//><${Footer} /><${Toasts} toasts=${app.toasts} />`;
}

render(html`<${App} />`, document.getElementById('app'));
