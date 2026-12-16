// The league: leaderboard, movers, best and worst picks, most-held stocks, chatter.
import { html, useMemo, useState } from '../../vendor/preact-htm.js';
import { Sparkline } from '../charts.js';
import { age, ago, clock, dir, money, pct, plural } from '../format.js';
import { Tick, useFlip } from '../motion.js';
import { ranked, refreshLeague, setShowLegacy, useAppState, userById } from '../store.js';
import { Avatar, Delta, FundBadge, LeagueDown, Loading, MarketPill, Seg } from '../ui.js';

const METRICS = { ret: 'All time', dayPct: 'Today', alpha: 'vs S&P' };

function Tile({ label, value, note, tone }) {
  return html`<div class="card tile"><div class="label">${label}</div><div class=${`value num ${tone || ''}`}>${value}</div><div class="note">${note}</div></div>`;
}

function FundCard({ fund }) {
  return html`<a class="card fund-card" href=${`#/f/${fund.ticker}`}>
    <div class="top"><${FundBadge} fund=${fund} size=${36} /><div style="min-width:0"><div class="nm">${fund.name}</div><div class="muted" style="font-size:13px">${age(fund.createdAt)}</div></div></div>
    <div class="val num"><${Tick} value=${fund.value}>${money(fund.value)}<//></div>
    <div class="row"><${Delta} value=${fund.ret} /><${Sparkline} values=${fund.spark} base=${fund.startingCash} width=${110} height=${34} /></div>
  </a>`;
}

function Leaderboard({ league, me }) {
  const [tab, setTab] = useState('funds');
  const [metric, setMetric] = useState('ret');
  const board = useMemo(() => ranked(league.funds, metric), [league, metric]);
  const managers = useMemo(() => {
    const rows = league.users
      .map((u) => {
        const funds = league.funds.filter((f) => f.userId === u.id);
        if (!funds.length) return null;
        const best = ranked(funds)[0];
        return { user: u, funds, best, avg: funds.reduce((s, f) => s + f.ret, 0) / funds.length, total: funds.reduce((s, f) => s + f.value, 0) };
      })
      .filter(Boolean);
    return rows.sort((a, b) => b.avg - a.avg);
  }, [league]);

  const flip = useFlip([board.map((f) => f.id).join(','), tab]);

  return html`<section class="card">
    <div class="card-head" style="flex-wrap:wrap">
      <${Seg} label="Leaderboard view" value=${tab} onChange=${setTab} options=${[['funds', 'Funds'], ['managers', 'Managers']]} />
      ${tab === 'funds' && html`<${Seg} label="Rank by" value=${metric} onChange=${setMetric} options=${Object.entries(METRICS)} />`}
    </div>
    ${tab === 'funds'
      ? html`<div class="board" ref=${flip}>
          <div class="board-head"><span></span><span>Fund</span><span></span><span>Value</span><span>${metric === 'dayPct' ? 'All time' : 'Today'}</span><span>${METRICS[metric]}</span></div>
          ${board.map((f, i) => {
            const owner = userById(league, f.userId);
            return html`<a class=${`board-row ${f.userId === me?.id ? 'me' : ''}`} href=${`#/f/${f.ticker}`} key=${f.id} data-flip=${f.id}>
              <span class=${`rank ${i === 0 ? 'r1' : ''}`}>${i + 1}</span>
              <span class="who"><${FundBadge} fund=${f} /><span class="t"><div class="n">${f.name}</div><div class="m">${owner?.displayName} · ${age(f.createdAt)}</div></span></span>
              <${Sparkline} values=${f.spark} base=${f.startingCash} />
              <span class="val"><${Tick} value=${f.value}>${money(f.value)}<//></span>
              <span class="col-dim"><${Delta} value=${metric === 'dayPct' ? f.ret : f.dayPct} /></span>
              <span><${Delta} value=${f[metric]} chip /></span>
            </a>`;
          })}
        </div>`
      : html`<div class="list" style="padding-bottom:6px">
          ${managers.map(
            (m, i) => html`<a class="list-row" href=${`#/u/${m.user.username}`} key=${m.user.id} style="padding:13px 0">
              <span class=${`rank ${i === 0 ? 'r1' : ''}`} style="width:22px">${i + 1}</span>
              <${Avatar} user=${m.user} size=${38} />
              <span class="t"><div class="n" style="font-size:15px">${m.user.displayName}</div><div class="m">${plural(m.funds.length, 'fund')} · best: ${m.best.ticker} ${pct(m.best.ret)}</div></span>
              <span class="num" style="font-weight:600">${money(m.total)}</span>
              <${Delta} value=${m.avg} chip />
            </a>`,
          )}
        </div>`}
    <div class="card-foot">
      ${tab === 'funds'
        ? metric === 'alpha'
          ? 'Each fund against the S&P 500 over the same days. The fairest way to compare funds that launched on different dates.'
          : metric === 'dayPct'
            ? 'Change since the last close, or since launch for funds listed today.'
            : `Return since launch. Every fund started with ${money(league.startingCash).replace('.00', '')}.`
        : 'Managers ranked by the average return of their funds.'}
    </div>
  </section>`;
}

function Movers({ league }) {
  const byDay = ranked(league.funds, 'dayPct');
  if (byDay.length < 2) return null;
  const rows = byDay.length <= 6 ? byDay : [...byDay.slice(0, 3), ...byDay.slice(-3)];
  return html`<section class="card">
    <div class="card-head"><h2 class="h-card">Today's movers</h2></div>
    <div class="list">
      ${rows.map(
        (f) => html`<a class="list-row" href=${`#/f/${f.ticker}`} key=${f.id}>
          <${FundBadge} fund=${f} size=${30} />
          <span class="t"><div class="n">${f.name}</div><div class="m">${userById(league, f.userId)?.displayName}</div></span>
          <${Delta} value=${f.dayPct} />
        </a>`,
      )}
    </div>
  </section>`;
}

function Picks({ league }) {
  const [side, setSide] = useState('best');
  const picks = useMemo(() => {
    const all = league.funds.flatMap((f) => f.holdings.map((h) => ({ ...h, fund: f })));
    all.sort((a, b) => b.ret - a.ret);
    return { best: all.slice(0, 5), worst: all.slice(-5).reverse() };
  }, [league]);
  if (!picks.best.length) return null;
  return html`<section class="card">
    <div class="card-head"><h2 class="h-card">Single picks</h2><${Seg} label="Which picks" value=${side} onChange=${setSide} options=${[['best', 'Best'], ['worst', 'Worst']]} /></div>
    <div class="list">
      ${picks[side].map(
        (p) => html`<a class="list-row" href=${`#/f/${p.fund.ticker}`} key=${`${p.fund.id}-${p.symbol}`}>
          <span class="sym">${p.symbol}</span>
          <span class="t"><div class="n">${p.name}</div><div class="m">in ${p.fund.ticker} · ${userById(league, p.fund.userId)?.displayName}</div></span>
          <${Delta} value=${p.ret} />
        </a>`,
      )}
    </div>
    <div class="card-foot">Return on one stock since the fund that holds it launched.</div>
  </section>`;
}

function MostHeld({ league }) {
  const rows = useMemo(() => {
    const map = new Map();
    for (const f of league.funds) for (const h of f.holdings) {
      const r = map.get(h.symbol) || { symbol: h.symbol, name: h.name, count: 0 };
      r.count += 1;
      map.set(h.symbol, r);
    }
    return [...map.values()].filter((r) => r.count > 1).sort((a, b) => b.count - a.count || (a.symbol < b.symbol ? -1 : 1)).slice(0, 6);
  }, [league]);
  if (!rows.length) return null;
  return html`<section class="card">
    <div class="card-head"><h2 class="h-card">Crowd favorites</h2></div>
    <div class="list">
      ${rows.map(
        (r) => html`<div class="list-row" key=${r.symbol}>
          <span class="sym">${r.symbol}</span>
          <span class="t"><div class="n">${r.name}</div></span>
          <span class="num muted" style="font-size:13px;white-space:nowrap">in ${plural(r.count, 'fund')}</span>
        </div>`,
      )}
    </div>
  </section>`;
}

function Chatter({ league }) {
  if (!league.comments.length) return null;
  return html`<section class="card">
    <div class="card-head"><h2 class="h-card">The floor</h2></div>
    <div class="list">
      ${league.comments.slice(0, 6).map((c) => {
        const u = userById(league, c.userId);
        return html`<a class="say" style="display:block" href=${`#/f/${c.ticker}`} key=${c.id}>
          <div class="hd"><${Avatar} user=${u} size=${20} /><b>${u?.displayName}</b><span>on ${c.ticker} · ${ago(c.at)}</span></div>
          <p>${c.body}</p>
        </a>`;
      })}
    </div>
  </section>`;
}

function Awards({ league }) {
  const funds = league.funds;
  if (funds.length < 2) return null;
  const picks = funds.flatMap((f) => f.holdings.map((h) => ({ ...h, fund: f })));
  const best = picks.reduce((a, b) => (b.ret > a.ret ? b : a));
  const worst = picks.reduce((a, b) => (b.ret < a.ret ? b : a));
  const wide = funds.reduce((a, b) => (b.holdings.length > a.holdings.length ? b : a));
  const topShare = (f) => Math.max(...f.holdings.map((h) => h.value)) / f.value;
  const allIn = funds.reduce((a, b) => (topShare(b) > topShare(a) ? b : a));
  const name = (f) => userById(league, f.userId)?.displayName;
  const items = [
    { k: 'Sharpest pick', v: `${best.symbol} ${pct(best.ret)}`, d: `${name(best.fund)} in ${best.fund.ticker}`, f: best.fund },
    { k: 'Heaviest bag', v: `${worst.symbol} ${pct(worst.ret)}`, d: `${name(worst.fund)} in ${worst.fund.ticker}`, f: worst.fund },
    { k: 'Most diversified', v: `${wide.ticker} · ${plural(wide.holdings.length, 'stock')}`, d: name(wide), f: wide },
    { k: 'Most all-in', v: `${allIn.ticker} · ${(topShare(allIn) * 100).toFixed(0)}% ${allIn.holdings[0].symbol}`, d: name(allIn), f: allIn },
  ];
  return html`<div class="awards">
    ${items.map((a) => html`<a class="card award" href=${`#/f/${a.f.ticker}`} key=${a.k}><div class="k">${a.k}</div><div class="v num">${a.v}</div><div class="d">${a.d}</div></a>`)}
  </div>`;
}

export function Dashboard() {
  const app = useAppState();
  const all = app.league;
  const me = app.user;
  const hasLegacy = !!all?.funds.some((f) => f.legacy);
  const hiding = hasLegacy && !app.showLegacy;
  // With the 2025 picks hidden, every number on the page is worked out without them.
  const league = useMemo(() => {
    if (!all || !hiding) return all;
    const funds = all.funds.filter((f) => !f.legacy);
    const tickers = new Set(funds.map((f) => f.ticker));
    return { ...all, funds, comments: all.comments.filter((c) => tickers.has(c.ticker)) };
  }, [all, hiding]);

  if (!league) {
    return html`<main class="page">${app.leagueError ? html`<${LeagueDown} message=${app.leagueError} onRetry=${refreshLeague} />` : html`<${Loading} height=${420} />`}</main>`;
  }

  const funds = league.funds;
  const mine = me ? funds.filter((f) => f.userId === me.id) : [];
  const lead = ranked(funds)[0];
  const avg = funds.length ? funds.reduce((s, f) => s + f.ret, 0) / funds.length : 0;
  const ahead = funds.filter((f) => f.alpha > 0).length;
  const managers = new Set(funds.map((f) => f.userId)).size;

  return html`<main class="page">
    <div class="page-head">
      <div>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px"><${MarketPill} market=${league.market} /><span class="faint" style="font-size:13px">Prices as of ${clock(league.asOf)}</span></div>
        <h1 class="h-page">The League</h1>
      </div>
      ${hasLegacy && html`<${Seg} label="Which funds to show" value=${hiding ? 'new' : 'all'} onChange=${(v) => setShowLegacy(v === 'all')} options=${[['all', 'All funds'], ['new', "'27 season only"]]} />`}
    </div>

    ${!me && funds.length > 0 && html`<div class="banner"><span><b>Think you can do better?</b> Get ${money(league.startingCash).replace('.00', '')}, pick your stocks, and join the board.</span><a class="btn" href="#/signup">Join the league</a></div>`}

    ${app.leagueError && html`<div class="banner warn" role="status">Cannot reach the server right now. These numbers are from ${clock(league.asOf)} and will refresh on their own.</div>`}

    ${league.pricesStale && html`<div class="banner warn">Live prices are unavailable right now. Showing the last prices we saw.</div>`}

    ${funds.length === 0
      ? html`<div class="card empty" style="padding:72px 24px">
          <strong style="font-size:24px;letter-spacing:-0.02em">${hiding ? "No '27 funds yet" : 'No funds yet'}</strong>
          <p style="max-width:44ch;margin:8px auto 22px">You get ${money(league.startingCash).replace('.00', '')} and every stock on the market. Build a basket, lock it in, and the race starts.</p>
          <a class="btn blue lg" href="#/new">Launch the first fund</a>
        </div>`
      : html`
          <div class="tiles">
            <${Tile} label="In the lead" value=${html`${lead.ticker} <span class=${dir(lead.ret)}>${pct(lead.ret)}</span>`} note=${`${lead.name} · ${userById(league, lead.userId)?.displayName}`} />
            <${Tile} label="League average" value=${pct(avg)} tone=${dir(avg)} note=${`${plural(funds.length, 'fund')} from ${plural(managers, 'manager')}`} />
            <${Tile} label="S&P 500 today" value=${pct(league.benchmark.dayPct)} tone=${dir(league.benchmark.dayPct)} note=${`${league.benchmark.symbol} at ${money(league.benchmark.price)}`} />
            <${Tile} label="Beating the market" value=${`${ahead} of ${funds.length}`} note="Funds ahead of the S&P 500" />
          </div>
          ${mine.length > 0 && html`<div class="my-funds">${mine.map((f) => html`<${FundCard} fund=${f} key=${f.id} />`)}</div>`}
          <div class="dash">
            <div class="stack">
              <${Leaderboard} league=${league} me=${me} />
              <${Awards} league=${league} />
            </div>
            <aside class="stack">
              <${Movers} league=${league} />
              <${Picks} league=${league} />
              <${MostHeld} league=${league} />
              <${Chatter} league=${league} />
            </aside>
          </div>
        `}
  </main>`;
}
