// How a basket would have done had it been bought earlier: the same mix,
// bought on the first day of a past period and held, next to the S&P 500.
import { html, useEffect, useRef, useState } from '../../vendor/preact-htm.js';
import { ValueChart } from '../charts.js';
import { dir, money, pct, price } from '../format.js';
import { Delta, Loading, Seg } from '../ui.js';

const RANGES = [['6mo', '6M'], ['1y', '1Y'], ['2y', '2Y'], ['5y', '5Y'], ['10y', '10Y']];
const day = (sec) => new Date(sec * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const cashLabel = (n) => money(n).replace('.00', '');

function Stat({ label, value, tone, note }) {
  return html`<div class="bt-stat"><div class="label">${label}</div><div class=${`value num ${tone || ''}`}>${value}</div><div class="note num">${note}</div></div>`;
}

function Result({ data, label }) {
  const bench = data.benchmark.name;
  const short = data.series.length < 2;
  const joins = data.joins;
  // Weekly prices only place a listing within its week, so name the month rather than a day.
  const listed = (sec) => (data.weekly ? new Date(sec * 1000).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : day(sec));
  if (short) {
    return html`<div class="empty" style="padding:36px 24px 44px"><strong>Not enough history yet</strong>There are too few prices in this period to draw anything.</div>`;
  }
  return html`
    <div class="bt-stats">
      <${Stat} label="Would be worth" value=${money(data.value)} note=${html`<${Delta} value=${data.ret} /> on ${cashLabel(data.cash)}`} />
      <${Stat} label=${`${bench}, same cash`} value=${money(data.benchValue)} note=${html`<${Delta} value=${data.benchRet} />`} />
      ${data.perYear != null
        ? html`<${Stat} label="Per year" value=${pct(data.perYear)} tone=${dir(data.perYear)} note=${`${bench} ${pct(data.benchPerYear)}`} />`
        : html`<${Stat} label=${`Against the ${bench}`} value=${pct(data.ret - data.benchRet)} tone=${dir(data.ret - data.benchRet)} note=${data.ret >= data.benchRet ? 'Ahead' : 'Behind'} />`}
      <${Stat} label="Worst drop" value=${pct(data.worstDrop)} tone=${dir(data.worstDrop)} note=${`${bench} ${pct(data.benchWorstDrop)}`} />
    </div>
    <div class="legend bt-legend">
      <span><i style=${`border-color:${data.ret < -0.00005 ? 'var(--down-mark)' : data.ret > 0.00005 ? 'var(--up-mark)' : 'var(--ink-3)'}`}></i>${label}, bought ${day(data.start)}</span>
      <span><i class="dash" style="border-color:var(--bench)"></i>${bench}, same ${cashLabel(data.cash)} on the same day</span>
    </div>
    <${ValueChart} key=${data.range} series=${data.series} cash=${data.cash} fundLabel=${label} benchLabel=${bench} daily=${true} height=${270} />
    <details class="bt-more">
      <summary>How each holding did over this period</summary>
      <div class="table-scroll">
        <table class="table bt-table">
          <thead><tr><th>Stock</th><th>Target</th><th>Price then</th><th>Price now</th><th>Return</th><th>Worth now</th></tr></thead>
          <tbody>
            ${data.holdings.map(
              (h) => html`<tr key=${h.symbol}>
                <td><div class="stock"><b>${h.symbol}</b><span class="n">${h.name}</span>${h.since && html`<span class="tag" title="Not trading at the start of the period. Bought when it listed.">from ${listed(h.since)}</span>`}</div></td>
                <td>${h.weight.toFixed(1)}%</td>
                <td class="muted">${price(h.then)}</td>
                <td>${price(h.now)}</td>
                <td><${Delta} value=${h.ret} /></td>
                <td>${money(h.value)}</td>
              </tr>`,
            )}
          </tbody>
        </table>
      </div>
    </details>
    <div class="card-foot">
      ${joins.length > 0 &&
      html`<p><b>${joins.length === 1 ? `${joins[0].symbol} was not trading yet on ${day(data.start)}.` : `${joins.length} holdings were not trading yet on ${day(data.start)}.`}</b> Until ${joins.length === 1 ? 'it' : 'each'} listed, its share was spread across the others. When ${joins.length === 1 ? 'it' : 'each'} listed (${joins.map((j) => (joins.length === 1 ? listed(j.at) : `${j.symbol} ${listed(j.at)}`)).join(', ')}) the whole basket was rebalanced to the fund's weights.</p>`}
      ${data.missing.length > 0 && html`<p>No price history for ${data.missing.join(', ')}. Left out, with the rest scaled up to 100%.</p>`}
      <p>${joins.length > 0 ? 'Otherwise held with no rebalancing.' : 'Bought once at these weights and held, never rebalanced.'} Prices are adjusted for splits; dividends are not counted. A test of the past, not a forecast, and not part of the league standings.</p>
    </div>
  `;
}

/**
 * `load(range)` fetches the result. `sig` identifies the basket: when it changes the
 * result is stale. With `manual`, nothing is fetched until the reader asks for it.
 */
export function Backtest({ load, sig, label, cash, manual = false }) {
  const [range, setRange] = useState('1y');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(null); // the sig the result on screen belongs to
  const seq = useRef(0);

  const run = async (r) => {
    const mine = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      const out = await load(r);
      if (mine !== seq.current) return;
      setData(out);
      setShown(sig);
    } catch (err) {
      if (mine === seq.current) setError(err.message);
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  };
  useEffect(() => {
    if (!manual) run(range);
  }, [sig, range, manual]);

  const pick = (r) => {
    setRange(r);
    if (manual && (data || busy)) run(r);
  };
  const stale = manual && data && shown !== sig;

  return html`<section class="card bt">
    <div class="card-head bt-head">
      <div>
        <h2 class="h-card">Backtest</h2>
        <p class="muted" style="font-size:14px;margin-top:3px">What ${cashLabel(cash)} in this same mix would be worth today if it had been bought earlier.</p>
      </div>
      <${Seg} label="Backtest period" value=${range} onChange=${pick} options=${RANGES} />
    </div>
    ${manual && !data && !busy && !error
      ? html`<div class="bt-ask"><button type="button" class="btn" onClick=${() => run(range)}>Run backtest</button></div>`
      : html`
          ${stale && html`<div class="bt-ask stale"><span class="muted">The basket changed since this was run.</span><button type="button" class="btn ghost" disabled=${busy} onClick=${() => run(range)}>Update</button></div>`}
          ${error && html`<div class="empty" style="padding:30px 24px 38px"><strong>Could not run the backtest</strong>${error} <button type="button" class="link" onClick=${() => run(range)}>Try again</button></div>`}
          ${!error && !data && html`<${Loading} height=${380} />`}
          ${!error && data && html`<div style=${busy ? 'opacity:0.45;transition:opacity 0.15s' : 'transition:opacity 0.15s'} aria-busy=${busy}><${Result} data=${data} label=${label} /></div>`}
        `}
  </section>`;
}
