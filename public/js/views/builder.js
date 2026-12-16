// Build a fund: find stocks, split the cash between them, launch.
import { html, useEffect, useMemo, useRef, useState } from '../../vendor/preact-htm.js';
import { Sparkline } from '../charts.js';
import { money, plural, price } from '../format.js';
import { api, go, refreshLeague, toast, upcomingSeason, useAppState } from '../store.js';
import { Delta, FundBadge, Icon, Modal } from '../ui.js';
import { celebrate } from '../motion.js';
import { Backtest } from './backtest.js';

const DRAFT_KEY = 'etf-draft';
const blank = (color) => ({ name: '', ticker: '', tickerEdited: false, thesis: '', color, items: [] });
const toNum = (w) => {
  const n = parseFloat(String(w).replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const trim2 = (n) => String(Math.round(n * 100) / 100);

function loadDraft(color) {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY));
    if (d && Array.isArray(d.items)) return { ...blank(color), ...d };
  } catch {}
  return blank(color);
}

/** "Big Tech Energy" becomes BTE; one word becomes its first four letters. */
function suggestTicker(name) {
  const words = name.toUpperCase().replace(/[^A-Z ]/g, '').split(' ').filter(Boolean);
  if (!words.length) return '';
  const t = words.length === 1 ? words[0].slice(0, 4) : words.map((w) => w[0]).join('').slice(0, 5);
  return t.length < 2 ? (words[0] + 'X').slice(0, 2) : t;
}

function ResultRow({ r, inBasket, onToggle }) {
  return html`<button type="button" class="result" onClick=${() => onToggle(r)} aria-label=${`${inBasket ? 'Remove' : 'Add'} ${r.symbol}, ${r.name}`}>
    <span class="sym">${r.symbol}</span>
    <span style="min-width:0"><div class="n">${r.name}</div><div class="x">${r.etf ? 'ETF · ' : ''}${r.exchange}</div></span>
    <${Sparkline} values=${r.spark} base=${r.spark?.[0]} width=${70} height=${26} />
    <span><div class="p">${price(r.price)}</div><div class="d">${r.dayPct == null ? '' : html`<${Delta} value=${r.dayPct} />`}</div></span>
    <span class=${`add ${inBasket ? 'done' : ''}`}>${inBasket ? Icon.check(13) : Icon.plus(12)}</span>
  </button>`;
}

export function Builder() {
  const app = useAppState();
  const { config, league, user } = app;
  const cash = config.startingCash;
  const [draft, setDraft] = useState(() => loadDraft(config.fundColors[0]));
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [popular, setPopular] = useState(null);
  const [searching, setSearching] = useState(false);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const seq = useRef(0);

  const update = (patch) => setDraft((d) => ({ ...d, ...(typeof patch === 'function' ? patch(d) : patch) }));
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {}
  }, [draft]);

  useEffect(() => {
    api('GET', '/api/symbols/popular').then((d) => setPopular(d.results)).catch(() => setPopular([]));
  }, []);

  useEffect(() => {
    const term = query.trim();
    if (!term) {
      seq.current++; // drop any answer still on its way
      setResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const id = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const d = await api('GET', `/api/symbols/search?q=${encodeURIComponent(term)}`);
        if (id === seq.current) setResults(d.results);
      } catch {
        if (id === seq.current) setResults([]);
      } finally {
        if (id === seq.current) setSearching(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  const inBasket = useMemo(() => new Set(draft.items.map((i) => i.symbol)), [draft.items]);
  const toggle = (r) => {
    if (inBasket.has(r.symbol)) return update((d) => ({ items: d.items.filter((i) => i.symbol !== r.symbol) }));
    if (draft.items.length >= config.maxHoldings) return toast(`A fund can hold up to ${config.maxHoldings} stocks.`);
    update((d) => ({ items: [...d.items, { symbol: r.symbol, name: r.name, weight: '' }] }));
  };
  const setWeight = (symbol, weight) => update((d) => ({ items: d.items.map((i) => (i.symbol === symbol ? { ...i, weight } : i)) }));
  const equalize = () =>
    update((d) => {
      const n = d.items.length;
      const each = Math.floor(10000 / n) / 100;
      return { items: d.items.map((i, k) => ({ ...i, weight: trim2(k === n - 1 ? 100 - each * (n - 1) : each) })) };
    });
  const spreadRest = () =>
    update((d) => {
      const left = 100 - d.items.reduce((s, i) => s + toNum(i.weight), 0);
      const n = d.items.length;
      const each = Math.floor((left / n) * 100) / 100;
      return { items: d.items.map((i, k) => ({ ...i, weight: trim2(toNum(i.weight) + (k === n - 1 ? left - each * (n - 1) : each)) })) };
    });

  const total = draft.items.reduce((s, i) => s + toNum(i.weight), 0);
  const weighted = draft.items.filter((i) => toNum(i.weight) > 0);
  const left = Math.round((100 - total) * 100) / 100;
  const full = Math.abs(left) < 0.01;
  const mineCount = league ? league.funds.filter((f) => f.userId === user.id && !f.legacy).length : 0;
  const ticker = draft.ticker.toUpperCase();
  const tickerTaken = league?.funds.some((f) => f.ticker === ticker);

  const problem =
    draft.name.trim().length < 2 ? 'Name your fund.'
    : !/^[A-Z]{2,5}$/.test(ticker) ? 'Give it a ticker of 2 to 5 letters.'
    : tickerTaken ? `The ticker ${ticker} is taken.`
    : draft.items.length === 0 ? 'Add at least one stock.'
    : draft.items.some((i) => toNum(i.weight) <= 0) ? 'Give every stock an allocation.'
    : !full ? (left > 0 ? `Allocate the remaining ${trim2(left)}%.` : `You are over by ${trim2(-left)}%.`)
    : null;

  const season = upcomingSeason();
  const launching = useRef(false); // set at once, so a double tap is one launch
  const launch = async () => {
    if (launching.current) return;
    launching.current = true;
    setBusy(true);
    setError(null);
    try {
      const out = await api('POST', '/api/funds', {
        name: draft.name, ticker, thesis: draft.thesis, color: draft.color,
        holdings: draft.items.map((i) => ({ symbol: i.symbol, weight: toNum(i.weight) })),
      });
      localStorage.removeItem(DRAFT_KEY);
      await refreshLeague();
      toast(`${out.ticker} is live. Good luck.`);
      celebrate();
      go(`/f/${out.ticker}`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
      launching.current = false;
    }
  };

  if (league && mineCount >= config.maxFunds) {
    return html`<main class="page narrow"><div class="card empty" style="padding:64px 24px">
      <strong style="font-size:22px">You are at the limit</strong>
      <p style="margin:6px auto 20px;max-width:40ch">Each manager can run ${plural(config.maxFunds, 'fund')}. Yours are all live.</p>
      <a class="btn" href=${`#/u/${user.username}`}>See my funds</a>
    </div></main>`;
  }

  const rows = results ?? popular;
  return html`<main class="page">
    <div class="page-head">
      <div>
        <div class="eyebrow" style="margin-bottom:8px">New fund${league ? ` · ${mineCount + 1} of ${config.maxFunds}` : ''}</div>
        <h1 class="h-page">Build your fund</h1>
        <p class="sub">Split ${money(cash).replace('.00', '')} across any stocks you like. Prices lock the moment you launch.</p>
        ${season && html`<p class="season-note"><b>${season.year} season:</b> every fund starts the season with a ${season.day} cost basis. Launch now and your picks and weights carry over; what counts is how they do from ${season.day}.</p>`}
      </div>
    </div>

    <div class="builder">
      <section class="card">
        <div class="card-pad" style="padding-bottom:14px">
          <div class="search-box">
            ${Icon.search()}
            <input class="input" type="search" placeholder=${`Search ${config.symbolCount.toLocaleString()} stocks and funds`} aria-label="Search stocks" autocomplete="off" autocorrect="off" autocapitalize="none" enterkeyhint="search" spellcheck=${false}
              value=${query} onInput=${(e) => setQuery(e.target.value)} />
          </div>
        </div>
        <div class="list-label" style="padding-bottom:8px">${results ? (searching ? 'Searching…' : `${plural(results.length, 'match', 'matches')}`) : 'Popular'}</div>
        ${rows == null
          ? html`<div class="card-pad"><div class="skeleton" style="height:220px"></div></div>`
          : rows.length === 0
            ? html`<div class="empty"><strong>No matches</strong>Try a ticker like AAPL or a company name.</div>`
            : html`<div>${rows.map((r) => html`<${ResultRow} r=${r} key=${r.symbol} inBasket=${inBasket.has(r.symbol)} onToggle=${toggle} />`)}</div>`}
      </section>

      <section class="card">
        <div class="card-pad form" style="padding-bottom:18px">
          <div style="display:flex;align-items:center;gap:14px">
            <${FundBadge} fund=${{ ticker: ticker || '?', color: draft.color }} size=${52} />
            <div class="two" style="flex:1">
              <label class="field"><span>Fund name</span>
                <input class="input" maxlength="40" placeholder="Big Tech Energy" value=${draft.name}
                  onInput=${(e) => update((d) => ({ name: e.target.value, ticker: d.tickerEdited ? d.ticker : suggestTicker(e.target.value) }))} /></label>
              <label class="field"><span>Ticker</span>
                <input class="input ticker-input" maxlength="5" placeholder="BTE" autocapitalize="characters" spellcheck=${false} value=${draft.ticker}
                  onInput=${(e) => update({ ticker: e.target.value.toUpperCase().replace(/[^A-Z]/g, ''), tickerEdited: true })} /></label>
            </div>
          </div>
          <label class="field"><span>Thesis <span class="faint">(optional)</span></span>
            <textarea class="textarea" maxlength="280" rows="2" placeholder="Why this basket wins." value=${draft.thesis} onInput=${(e) => update({ thesis: e.target.value })}></textarea></label>
          <div class="field"><span>Color</span>
            <div class="swatches">${config.fundColors.map((c) => html`<button type="button" class=${`swatch ${c === draft.color ? 'on' : ''}`} style=${`background:${c}`} aria-label=${`Color ${c}`} aria-pressed=${c === draft.color} onClick=${() => update({ color: c })}></button>`)}</div>
          </div>
        </div>

        <div class="list-label" style="padding-bottom:6px;border-top:1px solid var(--line);padding-top:16px">Basket${draft.items.length ? ` · ${plural(draft.items.length, 'stock')}` : ''}</div>
        ${draft.items.length === 0
          ? html`<div class="empty" style="padding:28px 24px 34px"><strong>Your basket is empty</strong>Add stocks from the search to start.</div>`
          : html`<div>
              ${draft.items.map(
                (i) => html`<div class="basket-row" key=${i.symbol}>
                  <div style="min-width:0"><b>${i.symbol}</b><div class="n">${i.name}</div></div>
                  <div class="pct-input"><input inputmode="decimal" aria-label=${`Percent in ${i.symbol}`} placeholder="0" value=${i.weight}
                    onInput=${(e) => setWeight(i.symbol, e.target.value.replace(/[^0-9.,]/g, ''))} /></div>
                  <div class="amt">${money((cash * toNum(i.weight)) / 100)}</div>
                  <button type="button" class="icon-btn sm" aria-label=${`Remove ${i.symbol}`} onClick=${() => toggle(i)}>${Icon.x(11)}</button>
                </div>`,
              )}
            </div>`}

        <div class="basket-foot">
          ${draft.items.length > 0 &&
          html`<div class="basket-tools">
              <span class="num" style="font-weight:600">${full ? 'Fully allocated' : left > 0 ? `${money((cash * left) / 100)} left to allocate` : `Over by ${money((cash * -left) / 100)}`}</span>
              <span style="display:flex;gap:14px">
                ${left > 0.009 && total > 0 && html`<button type="button" class="link" onClick=${spreadRest}>Spread the rest</button>`}
                <button type="button" class="link" onClick=${equalize}>Equal weight</button>
                <button type="button" class="link" onClick=${() => update({ items: [] })}>Clear</button>
              </span>
            </div>
            <div class=${`meter ${full ? 'full' : left < 0 ? 'over' : ''}`}><i style=${`width:${Math.min(100, total)}%`}></i></div>`}
          <button type="button" class="btn blue lg block" disabled=${!!problem} onClick=${() => (setError(null), setReview(true))}>Review and launch</button>
          <p class="form-note" style="text-align:center">${problem || 'Ready when you are.'}</p>
        </div>
      </section>
    </div>

    ${weighted.length > 0 &&
    html`<${Backtest} manual sig=${weighted.map((i) => `${i.symbol}:${toNum(i.weight)}`).join(',')} label=${/^[A-Z]{2,5}$/.test(ticker) ? ticker : 'This basket'} cash=${cash}
      load=${(range) => api('POST', '/api/backtest', { range, holdings: weighted.map((i) => ({ symbol: i.symbol, weight: toNum(i.weight) })) })} />`}

    ${review &&
    html`<${Modal} onClose=${() => !busy && setReview(false)}>
      <div style="display:flex;align-items:center;gap:14px;margin-bottom:18px">
        <${FundBadge} fund=${{ ticker, color: draft.color }} size=${52} />
        <div style="min-width:0"><h2>${draft.name.trim()}</h2><div class="muted">${plural(draft.items.length, 'stock')} · ${money(cash)}</div></div>
      </div>
      <div>
        ${[...draft.items].sort((a, b) => toNum(b.weight) - toNum(a.weight)).map(
          (i) => html`<div class="kv" key=${i.symbol}><span><b style="color:var(--ink)">${i.symbol}</b> ${trim2(toNum(i.weight))}%</span><span>${money((cash * toNum(i.weight)) / 100)}</span></div>`,
        )}
      </div>
      <p class="form-note" style="margin-top:16px">Launching buys every stock at its current price. You have ${Math.round((league?.undoWindowMs ?? 1_800_000) / 60_000)} minutes to undo. After that the fund is locked: no edits, no take-backs.${season ? ` For the ${season.year} season, its cost basis resets on ${season.day}.` : ''}</p>
      ${error && html`<p class="form-error" role="alert" style="margin-top:10px">${error}</p>`}
      <div class="actions">
        <button type="button" class="btn ghost" disabled=${busy} onClick=${() => setReview(false)}>Keep editing</button>
        <button type="button" class="btn blue" disabled=${busy} onClick=${launch}>${busy ? 'Launching…' : 'Launch fund'}</button>
      </div>
    <//>`}
  </main>`;
}
