// One fund: its value through time, what it holds, and what people say about it.
import { html, useEffect, useRef, useState } from '../../vendor/preact-htm.js';
import { AllocationBar, allocationSegments, ValueChart } from '../charts.js';
import { ago, clock, dateLong, dir, money, pct, plural, price, signedMoney } from '../format.js';
import { api, currentSeason, go, ranked, refreshLeague, toast, upcomingSeason, useAppState, userById } from '../store.js';
import { Avatar, Delta, FundBadge, Icon, LeagueDown, Loading, Modal } from '../ui.js';
import { Rolling, Tick } from '../motion.js';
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
  const removing = useRef(new Set());
  const remove = async (id) => {
    if (removing.current.has(id)) return; // a double tap is one delete
    removing.current.add(id);
    await api('DELETE', `/api/comments/${id}`).catch((err) => toast(err.message));
    await onChange();
    removing.current.delete(id);
  };
  return html`<section class="card">
    <div class="card-head"><h2 class="h-card">The floor</h2><span class="faint" style="font-size:13px">${comments.length ? plural(comments.length, 'comment') : ''}</span></div>
    <div class="list">
      ${comments.length === 0 && html`<p class="muted" style="font-size:14px;padding:2px 0 12px">Nobody has said anything yet. Praise it or roast it.</p>`}
      ${comments.map((c) => {
        const u = userById(league, c.userId);
        return html`<div class="say" key=${c.id}>
          <div class="hd"><${Avatar} user=${u} size=${20} /><b>${u?.displayName || 'Someone'}</b><span>${ago(c.at)}</span>
            ${me && (c.userId === me.id || me.isAdmin) && html`<button type="button" class="icon-btn xs" style="margin-left:auto" aria-label="Delete comment" onClick=${() => remove(c.id)}>${Icon.x(10)}</button>`}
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
  const [removing, setRemoving] = useState(false);
  const removeSent = useRef(false); // set at once, so two taps in the same instant are still one delete
  const [, tick] = useState(0);

  const load = async () => {
    try {
      setData(await api('GET', `/api/funds/${encodeURIComponent(ticker)}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  };
  useEffect(() => {
    load();
    const poll = setInterval(() => !document.hidden && load(), 30_000);
    const second = setInterval(() => tick((n) => n + 1), 30_000);
    return () => (clearInterval(poll), clearInterval(second));
  }, [ticker]);

  if (error && !data) {
    const gone = error.status === 404;
    return html`<main class="page narrow"><div class="card empty" style="padding:56px 24px">
      <strong>${gone ? 'Fund not found' : 'Could not load this fund'}</strong>
      <p style="margin:4px 0 18px">${gone ? `There is no fund with the ticker ${ticker.toUpperCase().slice(0, 12)}. It may have been removed.` : error.message}</p>
      ${!gone && html`<button type="button" class="btn" onClick=${load} style="margin-right:8px">Try again</button>`}
      <a class="btn ghost" href="#/">Back to the league</a>
    </div></main>`;
  }
  if (!league && app.leagueError) return html`<main class="page narrow"><${LeagueDown} message=${app.leagueError} onRetry=${refreshLeague} /></main>`;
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
  const season = upcomingSeason();
  const live = currentSeason();
  // A warm-up fund that was restarted when the season began dates from that exact moment.
  const restarted = live && fund.season === live.year && fund.createdAt === live.startsAt;
  // One that is still waiting for its restart (the season has begun, prices were not ready).
  const awaiting = live && !fund.legacy && fund.season == null && fund.createdAt < live.startsAt;

  // The phone's own share sheet where there is one; otherwise copy the link.
  const share = async () => {
    const url = location.href;
    const text = `${fund.name} (${fund.ticker}) is ${fund.ret >= 0 ? 'up' : 'down'} ${pct(Math.abs(fund.ret)).replace(/^[+−]/, '')} on ETFantasy`;
    try {
      if (navigator.share) return await navigator.share({ title: `${fund.ticker} · ETFantasy`, text, url });
      await navigator.clipboard.writeText(url);
      toast('Link copied.');
    } catch (err) {
      if (err?.name !== 'AbortError') toast('Could not share. Copy the address from your browser.');
    }
  };

  const remove = async () => {
    if (removeSent.current) return;
    removeSent.current = true;
    setRemoving(true);
    try {
      await api('DELETE', `/api/funds/${fund.id}`);
      await refreshLeague();
      toast(`${fund.ticker} was removed.`);
      go('/');
    } catch (err) {
      toast(err.message);
      setConfirm(false);
      setRemoving(false);
      removeSent.current = false;
    }
  };

  return html`<main class="page">
    <a class="link back" href="#/">${Icon.back(12)} League</a>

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
      <button type="button" class="btn ghost share-btn" onClick=${share} aria-label=${`Share ${fund.name}`}>${Icon.share(15)}<span>Share</span></button>
    </div>

    <section class="card">
      <div class="card-pad" style="padding-bottom:6px">
        <div class="hero-num num"><${Tick} value=${fund.value}><${Rolling} value=${fund.value} from=${fund.startingCash} format=${money} /><//></div>
        <div class="hero-row">
          <span><${Delta} value=${fund.ret} chip /><span class="lbl">${signedMoney(fund.value - fund.startingCash)} all time</span></span>
          <span><${Delta} value=${fund.dayPct} /><span class="lbl">today</span></span>
          <span><b class=${`num ${dir(fund.alpha)}`}>${pct(fund.alpha)}</b><span class="lbl">vs ${benchName}</span></span>
        </div>
        ${season && !fund.legacy && html`<p class="season-note"><b>Warm-up.</b> This fund starts the ${season.year} season on ${season.day} at ${money(fund.startingCash).replace('.00', '')}, with that day's prices as its cost basis.</p>`}
        ${restarted && html`<p class="season-note"><b>${live.year} season.</b> This fund was launched before the season and restarted on ${live.day} at ${money(fund.startingCash).replace('.00', '')}: same picks, same weights, priced at the ${live.eve} close. Earlier results are not counted.</p>`}
        ${awaiting && html`<p class="season-note"><b>Restart pending.</b> This fund will restart at ${money(fund.startingCash).replace('.00', '')} at the ${live.eve} close as soon as prices are available. Until then it shows its warm-up numbers.</p>`}
        <div class="legend" style="margin-top:20px">
          <span><i style=${`border-color:${fund.ret < -0.00005 ? 'var(--down-mark)' : fund.ret > 0.00005 ? 'var(--up-mark)' : 'var(--ink-3)'}`}></i>${fund.ticker}</span>
          <span><i class="dash" style="border-color:var(--bench)"></i>${benchName}, same ${money(fund.startingCash).replace('.00', '')} on the same day</span>
          <span><i style="border-top-style:dotted;border-color:var(--line-strong)"></i>Starting cash</span>
        </div>
      </div>
      <${ValueChart} series=${series} cash=${fund.startingCash} fundLabel=${fund.ticker} benchLabel=${benchName} daily=${data.resolution === 'daily'} live=${!!data.market?.open} />
      ${still && html`<div class="card-foot" style="padding-top:0">Listed while the market was closed. The line starts moving at the next open.</div>`}
    </section>

    <${Backtest} sig=${fund.ticker} label=${fund.ticker} cash=${fund.startingCash} load=${(range) => api('GET', `/api/funds/${encodeURIComponent(fund.ticker)}/backtest?range=${range}`)} />

    <div class="fund-grid">
      <section class="card">
        <div class="card-head"><h2 class="h-card">Holdings</h2><span class="faint" style="font-size:13px">${plural(fund.holdings.length, 'stock')}</span></div>
        <${AllocationBar} segments=${segments} />
        <div class="table-scroll">
          <table class="table holdings">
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
    html`<${Modal} onClose=${() => !removing && setConfirm(false)}>
      <h2>${canUndo ? 'Undo this launch?' : `Remove ${fund.ticker}?`}</h2>
      <p class="muted" style="margin-top:8px">${fund.name} and its history will be deleted for good. ${canUndo ? 'You can build a new fund right after.' : 'This cannot be undone.'}</p>
      <div class="actions"><button type="button" class="btn ghost" disabled=${removing} onClick=${() => setConfirm(false)}>Keep it</button><button type="button" class="btn danger" disabled=${removing} onClick=${remove}>${removing ? 'Removing…' : canUndo ? 'Undo launch' : 'Remove fund'}</button></div>
    <//>`}
  </main>`;
}
