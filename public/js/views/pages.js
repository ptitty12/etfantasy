// Smaller pages: a manager's profile, account settings, and the rules.
import { html, useState } from '../../vendor/preact-htm.js';
import { Sparkline } from '../charts.js';
import { age, dateLong, dir, money, pct, plural } from '../format.js';
import { api, getTheme, ranked, refreshLeague, setTheme, setUser, toast, upcomingSeason, useAppState } from '../store.js';
import { Avatar, Delta, FundBadge, LeagueDown, Loading, Modal, Seg } from '../ui.js';

// ---------------------------------------------------------------------------
// Manager profile
// ---------------------------------------------------------------------------
export function ManagerPage({ username }) {
  const app = useAppState();
  const league = app.league;
  if (!league) return html`<main class="page">${app.leagueError ? html`<${LeagueDown} message=${app.leagueError} onRetry=${refreshLeague} />` : html`<${Loading} height=${360} />`}</main>`;
  const person = league.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (!person) return html`<main class="page narrow"><div class="card empty"><strong>No such manager</strong><a class="link" href="#/">Back to the league</a></div></main>`;

  const funds = ranked(league.funds.filter((f) => f.userId === person.id));
  // Rank within what the league page shows: skip the 2025 picks if they are hidden there.
  const board = ranked(app.showLegacy || funds.some((f) => f.legacy) ? league.funds : league.funds.filter((f) => !f.legacy));
  const isMe = person.id === app.user?.id;
  const avg = funds.length ? funds.reduce((s, f) => s + f.ret, 0) / funds.length : null;
  const total = funds.reduce((s, f) => s + f.value, 0);
  const invested = funds.reduce((s, f) => s + f.startingCash, 0);

  return html`<main class="page">
    <div class="fund-head">
      <${Avatar} user=${person} size=${64} />
      <div>
        <h1>${person.displayName}</h1>
        <div class="by">@${person.username}${person.isAdmin ? ' · Commissioner' : ''} · ${person.claimed ? `Joined ${dateLong(person.joinedAt)}` : 'Carried over from the 2025 game'}</div>
      </div>
    </div>

    ${funds.length === 0
      ? html`<div class="card empty" style="padding:56px 24px">
          <strong>${isMe ? 'You have not launched a fund yet' : `${person.displayName} has not launched a fund yet`}</strong>
          ${isMe && html`<p style="margin:6px 0 18px">It takes about two minutes.</p><a class="btn blue lg" href="#/new">Build your first fund</a>`}
        </div>`
      : html`
          <div class="tiles three">
            <div class="card tile"><div class="label">Total value</div><div class="value num">${money(total)}</div><div class="note">from ${money(invested).replace('.00', '')} across ${plural(funds.length, 'fund')}</div></div>
            <div class="card tile"><div class="label">Average return</div><div class=${`value num ${dir(avg)}`}>${pct(avg)}</div><div class="note">across their funds</div></div>
            <div class="card tile"><div class="label">Best fund</div><div class="value num">${funds[0].ticker} <span class=${dir(funds[0].ret)}>${pct(funds[0].ret)}</span></div><div class="note">ranked ${board.findIndex((f) => f.id === funds[0].id) + 1} of ${board.length}</div></div>
          </div>
          <section class="card">
            <div class="card-head"><h2 class="h-card">Funds</h2>${isMe && funds.filter((f) => !f.legacy).length < league.maxFunds && html`<a class="btn ghost" href="#/new">New fund</a>`}</div>
            <div class="board">
              <div class="board-head"><span></span><span>Fund</span><span></span><span>Value</span><span>Today</span><span>All time</span></div>
              ${funds.map(
                (f) => html`<a class="board-row" href=${`#/f/${f.ticker}`} key=${f.id}>
                  <span class="rank">${board.findIndex((x) => x.id === f.id) + 1}</span>
                  <span class="who"><${FundBadge} fund=${f} /><span class="t"><div class="n">${f.name}</div><div class="m">${plural(f.holdings.length, 'stock')} · ${age(f.createdAt)}</div></span></span>
                  <${Sparkline} values=${f.spark} base=${f.startingCash} />
                  <span class="val">${money(f.value)}</span>
                  <span><${Delta} value=${f.dayPct} /></span>
                  <span><${Delta} value=${f.ret} chip /></span>
                </a>`,
              )}
            </div>
            <div class="card-foot">The number on the left is each fund's league rank.</div>
          </section>
        `}
  </main>`;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
function Section({ title, note, children }) {
  return html`<section class="card card-pad"><h2 class="h-card">${title}</h2>${note && html`<p class="muted" style="font-size:14px;margin-top:4px">${note}</p>`}<div class="form" style="margin-top:16px">${children}</div></section>`;
}

export function SettingsPage() {
  const app = useAppState();
  const { user, config, league } = app;
  const [profile, setProfile] = useState({ displayName: user.displayName, color: user.color });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [codePw, setCodePw] = useState('');
  const [shown, setShown] = useState(null); // { title, body, value }
  const [busy, setBusy] = useState('');

  const run = async (key, fn) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy('');
    }
  };
  const saveProfile = (e) => (e.preventDefault(), run('profile', async () => {
    const out = await api('POST', '/api/account/profile', profile);
    setUser(out.user);
    await refreshLeague();
    toast('Profile saved.');
  }));
  const savePassword = (e) => (e.preventDefault(), run('pw', async () => {
    await api('POST', '/api/account/password', pw);
    setPw({ currentPassword: '', newPassword: '' });
    toast('Password changed.');
  }));
  const newCode = (e) => (e.preventDefault(), run('code', async () => {
    const out = await api('POST', '/api/account/recovery-code', { password: codePw });
    setCodePw('');
    setShown({ title: 'Your new recovery code', body: 'The old code no longer works. Save this one somewhere safe; it is shown only once.', value: out.recoveryCode });
  }));
  const resetLink = (member) => run(`link-${member.id}`, async () => {
    const out = await api('POST', '/api/admin/reset-link', { userId: member.id });
    setShown({ title: `Reset link for ${member.displayName}`, body: `Send this to ${member.displayName}. It works once and expires in ${out.hours} hours.`, value: `${location.origin}/#/reset/${out.token}` });
  });
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied.');
    } catch {
      toast('Select it and copy by hand.');
    }
  };

  return html`<main class="page narrow">
    <div class="page-head"><h1 class="h-page">Settings</h1></div>
    <div class="stack">
      <${Section} title="Profile">
        <form class="form" onSubmit=${saveProfile}>
          <label class="field"><span>Display name</span><input class="input" maxlength="30" required value=${profile.displayName} onInput=${(e) => setProfile({ ...profile, displayName: e.target.value })} /></label>
          <div class="field"><span>Color</span><div class="swatches">${config.avatarColors.map((c) => html`<button type="button" class=${`swatch ${c === profile.color ? 'on' : ''}`} style=${`background:${c}`} aria-label=${`Color ${c}`} aria-pressed=${c === profile.color} onClick=${() => setProfile({ ...profile, color: c })}></button>`)}</div></div>
          <div><button class="btn" disabled=${busy === 'profile'}>Save profile</button></div>
        </form>
      <//>

      <${Section} title="Appearance">
        <div><${Seg} label="Appearance" value=${getTheme()} onChange=${setTheme} options=${[['auto', 'Match device'], ['light', 'Light'], ['dark', 'Dark']]} /></div>
      <//>

      <${Section} title="Password">
        <form class="form" onSubmit=${savePassword}>
          <label class="field"><span>Current password</span><input class="input" type="password" autocomplete="current-password" required value=${pw.currentPassword} onInput=${(e) => setPw({ ...pw, currentPassword: e.target.value })} /></label>
          <label class="field"><span>New password</span><input class="input" type="password" autocomplete="new-password" required minlength="6" value=${pw.newPassword} onInput=${(e) => setPw({ ...pw, newPassword: e.target.value })} /></label>
          <div><button class="btn" disabled=${busy === 'pw'}>Change password</button></div>
        </form>
      <//>

      <${Section} title="Recovery code" note="The code that gets you back in if you forget your password. Lost it? Make a new one here while you are signed in.">
        <form class="form" onSubmit=${newCode}>
          <label class="field"><span>Confirm your password</span><input class="input" type="password" autocomplete="current-password" required value=${codePw} onInput=${(e) => setCodePw(e.target.value)} /></label>
          <div><button class="btn ghost" disabled=${busy === 'code'}>Make a new recovery code</button></div>
        </form>
      <//>

      ${user.isAdmin &&
      html`<${Section} title="Commissioner" note="When someone is locked out, send them a one-time link to choose a new password. You can also remove any fund from its page.">
        <div>
          ${(league?.users || []).filter((m) => m.claimed).map(
            (m) => html`<div class="list-row" key=${m.id}>
              <${Avatar} user=${m} size=${30} />
              <span class="t"><div class="n">${m.displayName}</div><div class="m">@${m.username}</div></span>
              <button type="button" class="btn ghost" disabled=${busy === `link-${m.id}`} onClick=${() => resetLink(m)}>Reset link</button>
            </div>`,
          )}
        </div>
      <//>`}
    </div>

    ${shown &&
    html`<${Modal} onClose=${() => setShown(null)}>
      <h2>${shown.title}</h2>
      <p class="muted" style="margin:8px 0 16px">${shown.body}</p>
      <div class="code-box" style=${shown.value.length > 30 ? 'font-size:13px;letter-spacing:0' : ''}>${shown.value}</div>
      <div class="actions"><button type="button" class="btn ghost" onClick=${() => copy(shown.value)}>Copy</button><button type="button" class="btn blue" onClick=${() => setShown(null)}>Done</button></div>
    <//>`}
  </main>`;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------
export function RulesPage() {
  const { config, league } = useAppState();
  const cash = money(config.startingCash).replace('.00', '');
  const undo = Math.round((league?.undoWindowMs ?? 1_800_000) / 60_000);
  const season = upcomingSeason();
  const steps = [
    ['Build a basket', `Every fund starts with ${cash}. Split it across up to ${config.maxHoldings} stocks or funds from the ${config.symbolCount.toLocaleString()} listed on US exchanges, in any proportions.`],
    ['Launch it', 'The moment you launch, every stock is bought at its current price. That is day one. If the market is closed, you get the last traded price.'],
    ['No take-backs', `You have ${undo} minutes to undo a launch. After that the fund is locked for good: no trades, no edits, no deleting a loser.`],
    ['Climb the board', `Funds are ranked by return since launch. Because funds start on different days, each one is also measured against the S&P 500 over the same days.`],
    ['Run a few', `Each manager can run up to ${plural(config.maxFunds, 'fund')}. Go serious with one and ridiculous with another.`],
  ];
  return html`<main class="page narrow">
    <div class="page-head"><div><h1 class="h-page">How it works</h1><p class="sub">Five rules. That is the whole game.</p></div></div>
    ${season && html`<div class="banner"><span><b>The ${season.year} season starts ${season.day}.</b> All current and new funds begin it at ${cash} with a ${season.day} cost basis: same picks, same weights, priced fresh that day. Anything before then is a warm-up.</span></div>`}
    <section class="card"><div class="steps">${steps.map(([t, d]) => html`<div class="step"><div><b>${t}</b><span>${d}</span></div></div>`)}</div></section>
    <p class="faint" style="font-size:13px;margin-top:18px;padding:0 4px">Prices come from a free market data feed and can lag by a few minutes. Dividends are not counted. This is a game with pretend money, not investment advice.</p>
  </main>`;
}
