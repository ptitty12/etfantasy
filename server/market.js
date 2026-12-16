// Prices. One free source (Yahoo Finance's chart feed) gives us, for up to
// 20 symbols per call, the latest trade plus a run of price bars. Everything
// is cached in memory; the database only keeps a last-known price per held
// symbol as a fallback for when the feed is down.
import { q, tx } from './db.js';

const HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const CHUNK = 20;
const PARALLEL = 5;

const toFeed = (symbol) => symbol.replace(/\./g, '-');
const fromFeed = (symbol) => symbol.replace(/-/g, '.');

const cache = new Map(); // `${symbol}|${range}|${interval}` -> { at, data }
const key = (symbol, range, interval) => `${symbol}|${range}|${interval}`;

setInterval(() => {
  const cutoff = Date.now() - 2 * 3600_000;
  for (const [k, v] of cache) if (v.at < cutoff) cache.delete(k);
  for (const [k, at] of failed) if (at < cutoff) failed.delete(k);
}, 600_000).unref();

// --- Market clock (US equities, New York time; holidays handled by callers) ---
const nyParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false });

export function marketClock(now = new Date()) {
  const parts = Object.fromEntries(nyParts.formatToParts(now).map((p) => [p.type, p.value]));
  const minutes = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  const weekday = !['Sat', 'Sun'].includes(parts.weekday);
  if (weekday && minutes >= 570 && minutes < 960) return { open: true, label: 'Market open' };
  if (weekday && minutes >= 240 && minutes < 570) return { open: false, label: 'Pre-market' };
  if (weekday && minutes >= 960 && minutes < 1200) return { open: false, label: 'After hours' };
  return { open: false, label: 'Market closed' };
}

async function fetchChunk(symbols, range, interval) {
  let lastError;
  for (const host of HOSTS) {
    try {
      const url = `https://${host}/v7/finance/spark?symbols=${symbols.map((s) => encodeURIComponent(toFeed(s))).join(',')}&range=${range}&interval=${interval}`;
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(6_000) });
      if (!res.ok) throw new Error(`price feed answered ${res.status}`);
      const json = await res.json();
      return json?.spark?.result || [];
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

function shape(entry) {
  const r = entry?.response?.[0];
  const meta = r?.meta;
  if (!meta || !(meta.regularMarketPrice > 0)) return null;
  const t = r.timestamp || [];
  const c = r.indicators?.quote?.[0]?.close || [];
  return {
    price: meta.regularMarketPrice,
    prevClose: meta.chartPreviousClose ?? meta.previousClose ?? null,
    time: meta.regularMarketTime || Math.floor(Date.now() / 1000),
    gmtoffset: meta.gmtoffset ?? -18000,
    type: meta.instrumentType || null,
    t,
    c,
  };
}

const pending = new Map(); // key -> promise that settles once that key's fetch has landed
const failed = new Map(); // key -> when its last fetch failed
const RETRY_AFTER_MS = 30_000;

/**
 * Price bars for many symbols. Returns Map(symbol -> { price, prevClose, time, gmtoffset, t[], c[] }).
 * Symbols the feed does not know are simply absent. When the feed cannot be reached, the
 * last copy we have is returned marked `stale: true`, so callers can tell old from live.
 * Callers asking for the same symbols at once share one request, and a failed request is
 * not repeated for half a minute, so trouble at the feed is never met with more traffic.
 */
export async function getBars(symbols, range, interval, maxAgeMs) {
  const now = Date.now();
  const out = new Map();
  const settle = (s) => {
    const hit = cache.get(key(s, range, interval));
    if (hit?.data) out.set(s, Date.now() - hit.at <= maxAgeMs ? hit.data : { ...hit.data, stale: true });
  };
  const need = [];
  const waits = [];
  for (const s of new Set(symbols)) {
    const k = key(s, range, interval);
    const hit = cache.get(k);
    if (hit && now - hit.at <= maxAgeMs) settle(s);
    else if (now - (failed.get(k) || 0) < RETRY_AFTER_MS) settle(s);
    else if (pending.has(k)) waits.push(pending.get(k).then(() => settle(s)));
    else need.push(s);
  }
  const chunks = [];
  for (let i = 0; i < need.length; i += CHUNK) {
    const list = need.slice(i, i + CHUNK);
    let done;
    const landed = new Promise((resolve) => (done = resolve));
    for (const s of list) pending.set(key(s, range, interval), landed);
    chunks.push({ list, done });
  }
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const { list, done } = chunks[next++];
      try {
        const result = await fetchChunk(list, range, interval);
        const got = new Map(result.map((e) => [fromFeed(e.symbol), shape(e)]));
        for (const s of list) {
          cache.set(key(s, range, interval), { at: Date.now(), data: got.get(s) || null });
          failed.delete(key(s, range, interval));
        }
      } catch (err) {
        console.warn(`[market] ${range}/${interval} fetch failed for ${list.length} symbols: ${err.message}`);
        for (const s of list) failed.set(key(s, range, interval), Date.now());
      } finally {
        for (const s of list) {
          pending.delete(key(s, range, interval));
          settle(s);
        }
        done();
      }
    }
  };
  await Promise.all([...Array.from({ length: Math.min(PARALLEL, chunks.length) }, worker), ...waits]);
  return out;
}

/**
 * Stock splits for one symbol since a moment: [{ time, ratio }], where ratio is
 * new shares per old share (4 for a 4-for-1 split, 0.1 for a 1-for-10 reverse split).
 */
export async function getSplits(symbol, sinceSec) {
  const now = Math.floor(Date.now() / 1000);
  let lastError;
  for (const host of HOSTS) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(toFeed(symbol))}?period1=${Math.floor(sinceSec)}&period2=${now}&interval=1d&events=split`;
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(12_000) });
      if (!res.ok) throw new Error(`price feed answered ${res.status}`);
      const json = await res.json();
      const splits = json?.chart?.result?.[0]?.events?.splits || {};
      return Object.values(splits)
        .filter((s) => s.numerator > 0 && s.denominator > 0)
        .map((s) => ({ time: s.date, ratio: s.numerator / s.denominator }));
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/** How fresh a price must be: tight while the market trades, relaxed otherwise. */
export const quoteMaxAge = () => (marketClock().open ? 30_000 : 300_000);

/**
 * Latest price for each symbol: Map(symbol -> { price, prevClose, time, gmtoffset, spark[] }).
 * Falls back to the last price saved in the database when the feed is unreachable.
 */
export async function getQuotes(symbols, { maxAgeMs = quoteMaxAge(), fallback = true } = {}) {
  const bars = await getBars(symbols, '1d', '5m', maxAgeMs);
  const out = new Map();
  for (const s of new Set(symbols)) {
    const b = bars.get(s);
    if (b) {
      out.set(s, { price: b.price, prevClose: b.prevClose, time: b.time, gmtoffset: b.gmtoffset, spark: thin(b.c.filter((v) => v != null), 30), ...(b.stale ? { stale: true } : {}) });
    } else if (fallback) {
      const row = q('SELECT * FROM quotes WHERE symbol = ?').get(s);
      if (row) out.set(s, { price: row.price, prevClose: row.prev_close, time: row.time, gmtoffset: row.gmtoffset ?? -18000, spark: [], stale: true });
    }
  }
  return out;
}

let lastSaved = 0;
/** Remember last-known prices for held symbols, at most every five minutes. */
export function saveQuotes(quotes) {
  if (Date.now() - lastSaved < 300_000) return;
  lastSaved = Date.now();
  const up = q(`INSERT INTO quotes (symbol, price, prev_close, time, gmtoffset, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol) DO UPDATE SET price = excluded.price, prev_close = excluded.prev_close, time = excluded.time,
                  gmtoffset = excluded.gmtoffset, updated_at = excluded.updated_at`);
  tx(() => {
    for (const [symbol, quote] of quotes) if (!quote.stale) up.run(symbol, quote.price, quote.prevClose, quote.time, quote.gmtoffset, lastSaved);
  });
}

/** Keep at most n evenly spaced values, always including the first and last. */
export function thin(values, n) {
  if (values.length <= n) return values;
  const out = [];
  for (let i = 0; i < n; i++) out.push(values[Math.round((i * (values.length - 1)) / (n - 1))]);
  return out;
}
