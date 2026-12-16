// A stand-in for the price feed, so tests never touch the network and every
// number is known in advance. Each symbol moves in a straight line across the
// window that was asked for.
const realFetch = globalThis.fetch;

/** from/to: price at the start and end of any window. lateFrom: fraction of the window before it lists. */
export const SERIES = {
  SPY: { from: 400, to: 440 },
  AAPL: { from: 100, to: 200 },
  MSFT: { from: 300, to: 330 },
  KO: { from: 60, to: 60 },
  RDDT: { from: 50, to: 100, lateFrom: 0.5 },
};
/** Splits the feed should report: symbol -> [{ date (unix seconds), numerator, denominator }]. Tests fill this in. */
export const SPLITS = {};

const POINTS = { '6mo': 125, '1y': 250, '2y': 500, '3mo': 63, '5y': 260, '10y': 520, max: 520 };

/** The last n weekdays ending today, stamped at the New York open in winter (14:30 UTC). */
export function tradingDays(n) {
  const out = [];
  const d = new Date();
  d.setUTCHours(14, 30, 0, 0);
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift(Math.floor(d.getTime() / 1000));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

function mondays(n) {
  const out = [];
  const d = new Date();
  d.setUTCHours(5, 0, 0, 0);
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() - 1);
  while (out.length < n) {
    out.unshift(Math.floor(d.getTime() / 1000));
    d.setUTCDate(d.getUTCDate() - 7);
  }
  return out;
}

/** Index of a late symbol's first bar in a window of n bars. */
export const firstBar = (symbol, n) => Math.floor(n * (SERIES[symbol].lateFrom || 0));

/** The fixture price of a symbol at bar i of n. */
export function priceAt(symbol, i, n) {
  const s = SERIES[symbol];
  const first = firstBar(symbol, n);
  return s.from + ((s.to - s.from) * (i - first)) / (n - 1 - first);
}

function spark(symbol, range, interval) {
  const s = SERIES[symbol];
  if (!s) return null;
  const now = Math.floor(Date.now() / 1000);
  let timestamp;
  let close;
  if (interval === '5m' || interval === '30m') {
    timestamp = [now - 600, now - 300];
    close = [s.to, s.to];
  } else {
    const n = POINTS[range] || 250;
    const all = interval === '1wk' ? mondays(n) : tradingDays(n);
    const first = firstBar(symbol, n);
    timestamp = all.slice(first);
    close = timestamp.map((_, k) => priceAt(symbol, first + k, n));
  }
  return {
    symbol,
    response: [{ meta: { regularMarketPrice: s.to, chartPreviousClose: s.to, regularMarketTime: now - 60, gmtoffset: -18000, instrumentType: 'EQUITY' }, timestamp, indicators: { quote: [{ close }] } }],
  };
}

const json = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });

export const calls = { feed: 0 };
/** Flip `down` to make every price request fail, like a throttled or unreachable feed. */
export const outage = { down: false };

/** Replace global fetch: the price feed is faked, the symbol directory is "offline", everything else is real. */
export function installFakeFeed() {
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname.endsWith('finance.yahoo.com')) {
      calls.feed += 1;
      if (outage.down) return new Response('Too Many Requests', { status: 429 });
      if (url.pathname.startsWith('/v7/finance/spark')) {
        const symbols = url.searchParams.get('symbols').split(',');
        const result = symbols.map((sym) => spark(sym, url.searchParams.get('range'), url.searchParams.get('interval'))).filter(Boolean);
        return json({ spark: { result, error: null } });
      }
      if (url.pathname.startsWith('/v8/finance/chart/')) {
        const symbol = decodeURIComponent(url.pathname.split('/').pop());
        const splits = Object.fromEntries((SPLITS[symbol] || []).map((s) => [s.date, s]));
        return json({ chart: { result: [{ meta: {}, events: { splits } }], error: null } });
      }
      return new Response('not found', { status: 404 });
    }
    if (url.hostname.endsWith('nasdaqtrader.com')) throw new Error('offline in tests');
    return realFetch(input, init);
  };
}
