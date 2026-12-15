// One fund: its value through time, what it holds, and what people say about it.
import { html, useEffect, useState } from '../../vendor/preact-htm.js';
import { AllocationBar, allocationSegments, ValueChart } from '../charts.js';
import { ago, clock, dateLong, dir, money, pct, plural, price, signedMoney } from '../format.js';
import { api, go, ranked, refreshLeague, toast, useAppState, userById } from '../store.js';
import { Avatar, Delta, FundBadge, Icon, Loading, Modal } from '../ui.js';
import { Backtest } from './backtest.js';

function Comments({ fund, comments, league, me, onChange }) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const post = async (e) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      await api('POST', `/api/funds/${fund.id}/comments`, { body });
      setBody('');
      await onChange();
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id) => {
    await api('DELETE', `/api/comments/${id}`).catch((err) => toast(err.message));
    onChange();
  };
  return html`<section class="card">
    <div class="card-head"><h2 class="h-card">The floor</h2><span class="faint" style="font-size:13px">${comments.length ? plural(comments.length, 'comment') : ''}</span></div>
    <div class="list">
      ${comments.length === 0 && html`<p class="muted" style="font-size:14px;padding:2px 0 12px">Nobody has said anything yet. Praise it or roast it.</p>`}
      ${comments.map((c) => {
        const u = userById(league, c.userId);
        return html`<div class="say" key=${c.id}>
          <div class="hd"><${Avatar} user=${u} size=${20} /><b>${u?.displayName || 'Someone'}</b><span>${ago(c.at)}</span>
            ${me && (c.userId === me.id || me.isAdmin) && html`<button type="button" class="icon-btn" style="margin-left:auto;width:24px;height:24px" aria-label="Delete comment" onClick=${() => remove(c.id)}>${Icon.x(10)}</button>`}
          </div>
          <p>${c.body}</p>
        </div>`;
      })}
    </div>
    ${!me && html`<p class="muted" style="font-size:14px;padding:4px 24px 22px"><a class="link" href="#/login">Sign in</a> to join the conversation.</p>`}
    ${me && html`<form onSubmit=${post} style="display:flex;gap:8px;padding:4px 24px 22px">
      <input class="input" style="height:40px" maxlength="280" placeholder="Say something" aria-label="Add a comment" value=${body} onInput=${(e) => setBody(e.target.value)} />
      <button class="btn" style="height:40px" disabled=${busy || !body.trim()}>Post</button>
    </form>`}
  </section>`;
}

export function FundPage({ ticker }) {
  const app = useAppState();
  const me = app.user;
  const league = app.league;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [, tick] = useState(0);

  const load = async () => {
    try {
      setData(await api('GET', `/api/funds/${encodeURIComponent(ticker)}`));
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };
  useEffect(() => {
    load();
    const poll = setInterval(() => !document.hidden && load(), 30_000);
    const second = setInterval(() => tick((n) => n + 1), 30_000);
    return () => (clearInterval(poll), clearInterval(second));
  }, [ticker]);

  if (error && !data) return html`<main class="page narrow"><div class="card empty"><strong>Fund not found</strong>${error} <a class="link" href="#/">Back to the league</a></div></main>`;
  if (!data || !league) return html`<main class="page"><${Loading} height=${520} /></main>`;

  const { fund, series, comments } = data;
  const owner = userById(league, fund.userId);
  // Rank within what the league page shows: skip the 2025 picks if they are hidden there.
  const board = ranked(app.showLegacy || fund.legacy ? league.funds : league.funds.filter((f) => !f.legacy));
  const rank = board.findIndex((f) => f.id === fund.id) + 1;
  const mine = fund.userId === me?.id;
  const canUndo = mine && Date.now() < fund.undoUntil;
  const still = series.every((p) => p.t === series[0].t);
  const segments = allocationSegments(fund.holdings, fund.value);
  const byRet = [...fund.holdings].sort((a, b) => b.ret - a.ret);
  const benchName = data.benchmark.name;

  const remove = async () => {
    try {
      await api('DELETE', `/api/funds/${fund.id}`);
      await refreshLeague();
      toast(`${fund.ticker} was removed.`);
      go('/');
    } catch (err) {
      toast(err.message);
      setConfirm(false);
    }
  };

  return html`<main class="page">
    <a class="link" href="#/" style="display:inline-flex;align-items:center;gap:4px;margin-bottom:18px;font-size:14px">${Icon.back(12)} League</a>

    ${canUndo &&
    html`<div class="banner">
      <span><b>${fund.ticker} is live.</b> You can undo this launch until ${clock(fund.undoUntil)}. After that it is permanent.</span>
      <button type="button" class="btn ghost" onClick=${() => setConfirm(true)}>Undo launch</button>
    </div>`}

    <div class="fund-head">
      <${FundBadge} fund=${fund} size=${64} />
      <div style="min-width:0">
        <h1>${fund.name}</h1>
        <div class="by">
          <a href=${`#/u/${owner?.username}`}>${owner?.displayName}</a> · Listed ${dateLong(fund.createdAt)}${rank ? html` · Ranked ${rank} of ${board.length}` : ''}
        </div>
      </div>
    </div>

    <section class="card">
      <div class="card-pad" style="padding-bottom:6px">
        <div class="hero-num num">${money(fund.value)}</div>
        <div class="hero-row">
          <span><${Delta} value=${fund.ret} chip /><span class="lbl">${signedMoney(fund.value - fund.startingCash)} all time</span></span>
          <span><${Delta} value=${fund.dayPct} /><span class="lbl">today</span></span>
          <span><b class=${`num ${dir(fund.alpha)}`}>${pct(fund.alpha)}</b><span class="lbl">vs ${benchName}</span></span>
        </div>
        <div class="legend" style="margin-top:20px">
          <span><i style=${`border-color:${fund.ret < -0.00005 ? 'var(--down-mark)' : fund.ret > 0.00005 ? 'var(--up-mark)' : 'var(--ink-3)'}`}></i>${fund.ticker}</span>
          <span><i class="dash" style="border-color:var(--bench)"></i>${benchName}, same ${money(fund.startingCash).replace('.00', '')} on the same day</span>
          <span><i style="border-top-style:dotted;border-color:var(--line-strong)"></i>Starting cash</span>
        </div>
      </div>
      <${ValueChart} series=${series} cash=${fund.startingCash} fundLabel=${fund.ticker} benchLabel=${benchName} daily=${data.resolution === 'daily'} />
      ${still && html`<div class="card-foot" style="padding-top:0">Listed while the market was closed. The line starts moving at the next open.</div>`}
    </section>

    <${Backtest} sig=${fund.ticker} label=${fund.ticker} cash=${fund.startingCash} load=${(range) => api('GET', `/api/funds/${encodeURIComponent(fund.ticker)}/backtest?range=${range}`)} />

    <div class="fund-grid">
      <section class="card">
        <div class="card-head"><h2 class="h-card">Holdings</h2><span class="faint" style="font-size:13px">${plural(fund.holdings.length, 'stock')}</span></div>
        <${AllocationBar} segments=${segments} />
        <div class="table-scroll">
          <table class="table">
            <thead><tr><th>Stock</th><th>Weight</th><th>Bought at</th><th>Price</th><th>Today</th><th>Return</th><th>Gain</th></tr></thead>
            <tbody>
              ${fund.holdings.map(
                (h, i) => html`<tr key=${h.symbol}>
                  <td><div class="stock"><span class="dotc" style=${`background:${i < 7 ? `var(--s${i + 1})` : 'var(--s-other)'}`}></span><b>${h.symbol}</b><span class="n">${h.name}</span>${!h.priced && html`<span class="tag" title="No live price right now. Showing the last price we saw.">last known</span>`}</div></td>
                  <td>${((h.value / fund.value) * 100).toFixed(1)}%</td>
                  <td class="muted">${price(h.entry)}</td>
                  <td>${price(h.price)}</td>
                  <td><${Delta} value=${h.dayPct} /></td>
                  <td><${Delta} value=${h.ret} /></td>
                  <td class=${dir(h.ret)}>${signedMoney(h.value - h.cost)}</td>
                </tr>`,
              )}
            </tbody>
          </table>
        </div>
      </section>

      <aside class="stack">
        ${fund.thesis &&
        html`<section class="card card-pad"><div class="eyebrow" style="margin-bottom:8px">The thesis</div><p style="font-size:16px;line-height:1.45;overflow-wrap:anywhere">${fund.thesis}</p></section>`}
        <section class="card card-pad">
          <div class="kv"><span>Manager</span><span><a class="link" href=${`#/u/${owner?.username}`}>${owner?.displayName}</a></span></div>
          <div class="kv"><span>Started with</span><span>${money(fund.startingCash)}</span></div>
          <div class="kv"><span>${benchName}, same days</span><span class=${dir(fund.benchRet)}>${pct(fund.benchRet)}</span></div>
          <div class="kv"><span>Best pick</span><span>${byRet[0].symbol} <span class=${dir(byRet[0].ret)}>${pct(byRet[0].ret)}</span></span></div>
          ${byRet.length > 1 && html`<div class="kv"><span>Worst pick</span><span>${byRet.at(-1).symbol} <span class=${dir(byRet.at(-1).ret)}>${pct(byRet.at(-1).ret)}</span></span></div>`}
          ${me?.isAdmin && !canUndo && html`<button type="button" class="btn danger block" style="margin-top:16px" onClick=${() => setConfirm(true)}>Remove fund</button>`}
        </section>
        <${Comments} fund=${fund} comments=${comments} league=${league} me=${me} onChange=${() => Promise.all([load(), refreshLeague()])} />
      </aside>
    </div>

    ${confirm &&
    html`<${Modal} onClose=${() => setConfirm(false)}>
      <h2>${canUndo ? 'Undo this launch?' : `Remove ${fund.ticker}?`}</h2>
      <p class="muted" style="margin-top:8px">${fund.name} and its history will be deleted for good. ${canUndo ? 'You can build a new fund right after.' : 'This cannot be undone.'}</p>
      <div class="actions"><button type="button" class="btn ghost" onClick=${() => setConfirm(false)}>Keep it</button><button type="button" class="btn danger" onClick=${remove}>${canUndo ? 'Undo launch' : 'Remove fund'}</button></div>
    <//>`}
  </main>`;
}
