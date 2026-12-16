// The game itself: listing a fund, and working out what every fund is worth.
import { BENCHMARK, BENCHMARK_NAME, MAX_FUNDS_PER_USER, MAX_HOLDINGS, SEASON, STARTING_CASH, UNDO_WINDOW_MS } from './config.js';
import { q, tx } from './db.js';
import { HttpError, rateLimiter } from './http.js';
import { getBars, getQuotes, getSplits, marketClock, saveQuotes, thin } from './market.js';
import { getSymbol } from './symbols.js';

export const FUND_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647', '#1d1d1f'];

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const round2 = (n) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// Listing a fund
// ---------------------------------------------------------------------------

// Generous for a person, tight for a script.
const launchLimit = rateLimiter({ max: 12, windowMs: 3600_000 });
const commentLimit = rateLimiter({ max: 20, windowMs: 600_000 });

export async function createFund(user, body) {
  const name = text(body.name, 60);
  if (name.length < 2 || name.length > 40) throw new HttpError(400, 'Give your fund a name between 2 and 40 characters.');
  const ticker = String(body.ticker || '').trim().toUpperCase();
  if (!/^[A-Z]{2,5}$/.test(ticker)) throw new HttpError(400, 'Fund tickers are 2 to 5 letters.');
  const thesis = text(body.thesis, 280);
  const color = FUND_COLORS.includes(body.color) ? body.color : FUND_COLORS[0];

  if (!Array.isArray(body.holdings) || body.holdings.length < 1) throw new HttpError(400, 'Add at least one stock.');
  if (body.holdings.length > MAX_HOLDINGS) throw new HttpError(400, `A fund can hold up to ${MAX_HOLDINGS} stocks.`);
  const picks = [];
  const seen = new Set();
  for (const h of body.holdings) {
    const listing = getSymbol(h?.symbol);
    if (!listing) throw new HttpError(400, `${text(h?.symbol, 12) || 'One of your picks'} is not a listed stock.`);
    if (seen.has(listing.s)) throw new HttpError(400, `${listing.s} is in your basket twice.`);
    seen.add(listing.s);
    const weight = Number(h.weight);
    if (!(weight > 0)) throw new HttpError(400, `Give ${listing.s} an allocation above zero.`);
    picks.push({ symbol: listing.s, name: listing.n, weight });
  }
  const total = picks.reduce((s, p) => s + p.weight, 0);
  if (Math.abs(total - 100) > 0.05) throw new HttpError(400, `Your allocations add up to ${round2(total)}%. They need to total 100%.`);

  if (q('SELECT COUNT(*) AS n FROM funds WHERE user_id = ? AND legacy = 0').get(user.id).n >= MAX_FUNDS_PER_USER) {
    throw new HttpError(400, `You already run ${MAX_FUNDS_PER_USER} funds, which is the limit.`);
  }
  if (q('SELECT 1 FROM funds WHERE ticker = ?').get(ticker)) throw new HttpError(409, `The ticker ${ticker} is taken. Pick another.`);

  if (launchLimit(user.id)) throw new HttpError(429, 'That is a lot of launches. Give it a little while.');

  // Lock prices right now. No stale fallback: an entry price must be real.
  const quotes = await getQuotes([...picks.map((p) => p.symbol), BENCHMARK], { maxAgeMs: 15_000, fallback: false });
  // If the feed is down we may still hold an older copy. That is fine for looking, not for buying.
  if ([...quotes.values()].some((quote) => quote.stale)) throw new HttpError(503, 'Live prices are unavailable right now, so nothing can be locked in. Try again in a minute.');
  const unpriced = picks.filter((p) => !quotes.get(p.symbol)).map((p) => p.symbol);
  if (unpriced.length) throw new HttpError(400, `No price available right now for ${unpriced.join(', ')}. Remove ${unpriced.length > 1 ? 'them' : 'it'} or try again in a minute.`);
  const bench = quotes.get(BENCHMARK);
  if (!bench) throw new HttpError(503, 'Prices are unavailable right now. Try again in a minute.');

  // Dollars per pick, to the cent, summing exactly to the starting cash.
  for (const p of picks) p.cost = round2((STARTING_CASH * p.weight) / total);
  const drift = round2(STARTING_CASH - picks.reduce((s, p) => s + p.cost, 0));
  const biggest = picks.reduce((a, b) => (b.cost > a.cost ? b : a));
  biggest.cost = round2(biggest.cost + drift);
  const tiny = picks.find((p) => p.cost < 1);
  if (tiny) throw new HttpError(400, `${tiny.symbol} needs at least $1.`);

  const now = Date.now();
  const id = tx(() => {
    // Checked again here, where nothing else can slip in between the check and the insert.
    if (q('SELECT COUNT(*) AS n FROM funds WHERE user_id = ? AND legacy = 0').get(user.id).n >= MAX_FUNDS_PER_USER) {
      throw new HttpError(400, `You already run ${MAX_FUNDS_PER_USER} funds, which is the limit.`);
    }
    if (q('SELECT 1 FROM funds WHERE ticker = ?').get(ticker)) throw new HttpError(409, `The ticker ${ticker} is taken. Pick another.`);
    // Launched once the season is under way, a fund belongs to it from the start. Before that it is a warm-up.
    const season = now >= SEASON.startsAt ? SEASON.year : null;
    const info = q('INSERT INTO funds (user_id, ticker, name, thesis, color, starting_cash, bench_entry, created_at, season) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      user.id, ticker, name, thesis, color, STARTING_CASH, bench.price, now, season,
    );
    const add = q('INSERT INTO holdings (fund_id, symbol, name, weight, cost, entry_price, shares) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const p of picks) {
      const price = quotes.get(p.symbol).price;
      add.run(info.lastInsertRowid, p.symbol, p.name, round2((p.cost / STARTING_CASH) * 100), p.cost, price, p.cost / price);
    }
    return Number(info.lastInsertRowid);
  });
  invalidate();
  return { id, ticker };
}

export function deleteFund(user, fundId) {
  const fund = q('SELECT * FROM funds WHERE id = ?').get(Number(fundId));
  if (!fund) throw new HttpError(404, 'That fund does not exist.');
  const withinUndo = Date.now() - fund.created_at < UNDO_WINDOW_MS;
  if (!user.is_admin && !(fund.user_id === user.id && withinUndo)) {
    throw new HttpError(403, fund.user_id === user.id ? 'The undo window has closed. This fund is permanent now.' : 'That is not your fund.');
  }
  q('DELETE FROM funds WHERE id = ?').run(fund.id);
  invalidate();
  return { ok: true };
}

export function addComment(user, fundId, body) {
  const fund = q('SELECT id FROM funds WHERE id = ?').get(Number(fundId));
  if (!fund) throw new HttpError(404, 'That fund does not exist.');
  const message = String(body.body ?? '').trim().slice(0, 280);
  if (!message) throw new HttpError(400, 'Say something first.');
  if (commentLimit(user.id)) throw new HttpError(429, 'Easy there. Give it a few minutes before posting again.');
  q('INSERT INTO comments (fund_id, user_id, body, created_at) VALUES (?, ?, ?, ?)').run(fund.id, user.id, message, Date.now());
  invalidate();
  return { ok: true };
}

export function deleteComment(user, commentId) {
  const c = q('SELECT * FROM comments WHERE id = ?').get(Number(commentId));
  if (!c) throw new HttpError(404, 'That comment is gone.');
  if (c.user_id !== user.id && !user.is_admin) throw new HttpError(403, 'That is not your comment.');
  q('DELETE FROM comments WHERE id = ?').run(c.id);
  invalidate();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Stock splits
// ---------------------------------------------------------------------------

/**
 * When a held stock splits, its price drops overnight but nothing was lost.
 * Adjust share counts and entry prices so funds are unaffected.
 */
export async function applySplits() {
  const rows = q(`SELECT h.id, h.symbol, COALESCE(h.split_checked_at, f.created_at) AS since
                  FROM holdings h JOIN funds f ON f.id = h.fund_id`).all();
  const bySymbol = new Map();
  for (const r of rows) (bySymbol.get(r.symbol) || bySymbol.set(r.symbol, []).get(r.symbol)).push(r);
  let applied = 0;
  for (const [symbol, held] of bySymbol) {
    const now = Date.now();
    let splits;
    try {
      splits = await getSplits(symbol, Math.min(...held.map((h) => h.since)) / 1000 - 86400);
    } catch {
      continue; // try again next round
    }
    tx(() => {
      for (const h of held) {
        const ratio = splits.filter((s) => s.time * 1000 > h.since && s.time * 1000 <= now).reduce((r, s) => r * s.ratio, 1);
        if (ratio !== 1) {
          q('UPDATE holdings SET shares = shares * ?, entry_price = entry_price / ? WHERE id = ?').run(ratio, ratio, h.id);
          applied += 1;
          console.log(`[splits] ${symbol} split ${ratio}:1, adjusted holding ${h.id}`);
        }
        q('UPDATE holdings SET split_checked_at = ? WHERE id = ?').run(now, h.id);
      }
    });
  }
  if (applied) invalidate();
  return applied;
}

// ---------------------------------------------------------------------------
// Valuation
// ---------------------------------------------------------------------------

/** Which price bars draw a fund's chart, by how old the fund is. */
function barSpec(ageMs) {
  const days = ageMs / 86_400_000;
  const open = marketClock().open;
  if (days <= 4) return { range: '5d', interval: '5m', kind: 'intraday', step: 300, ttl: open ? 90_000 : 1_800_000 };
  if (days <= 27) return { range: '1mo', interval: '30m', kind: 'intraday', step: 1800, ttl: open ? 600_000 : 3_600_000 };
  if (days <= 85) return { range: '3mo', interval: '1d', kind: 'day', ttl: open ? 1_800_000 : 7_200_000 };
  if (days <= 350) return { range: '1y', interval: '1d', kind: 'day', ttl: open ? 1_800_000 : 7_200_000 };
  if (days <= 700) return { range: '2y', interval: '1d', kind: 'day', ttl: 7_200_000 };
  if (days <= 1800) return { range: '5y', interval: '1d', kind: 'day', ttl: 7_200_000 };
  return { range: 'max', interval: '1wk', kind: 'week', ttl: 7_200_000 };
}

/** The moment a bar's closing price became true, in unix seconds. */
function barTime(ts, spec, gmtoffset, nowSec) {
  let t;
  if (spec.kind === 'intraday') t = ts + spec.step;
  else {
    // The feed gives one offset for all of history, so summer bars sit an hour early: nudge them back into their day.
    const local = ts + gmtoffset + 7200;
    const dayStart = local - (((local % 86400) + 86400) % 86400);
    t = dayStart + (spec.kind === 'week' ? 4 * 86400 : 0) + 16 * 3600 - gmtoffset;
  }
  return Math.min(t, nowSec);
}

function valueFund(fund, holdings, quotes) {
  const createdSec = fund.created_at / 1000;
  let value = 0;
  let dayBase = 0;
  let liveTime = 0;
  const rows = holdings.map((h) => {
    const quote = quotes.get(h.symbol);
    const price = quote?.price ?? h.entry_price;
    const worth = h.shares * price;
    // "Today" starts at yesterday's close, unless the fund launched after this session opened.
    let base = quote?.prevClose ?? price;
    if (quote) {
      const local = quote.time + quote.gmtoffset;
      const sessionOpen = local - (((local % 86400) + 86400) % 86400) + 9.5 * 3600 - quote.gmtoffset;
      if (createdSec > sessionOpen) base = h.entry_price;
      liveTime = Math.max(liveTime, quote.time);
    }
    value += worth;
    dayBase += h.shares * base;
    return {
      symbol: h.symbol,
      name: h.name,
      weight: h.weight,
      cost: h.cost,
      entry: h.entry_price,
      shares: h.shares,
      price,
      value: worth,
      ret: price / h.entry_price - 1,
      dayPct: base > 0 ? price / base - 1 : 0,
      priced: !!quote && !quote.stale,
    };
  });
  rows.sort((a, b) => b.value - a.value);
  const bench = quotes.get(BENCHMARK);
  const benchRet = bench ? bench.price / fund.bench_entry - 1 : 0;
  const ret = value / fund.starting_cash - 1;
  return {
    id: fund.id,
    ticker: fund.ticker,
    name: fund.name,
    thesis: fund.thesis,
    color: fund.color,
    userId: fund.user_id,
    createdAt: fund.created_at,
    legacy: !!fund.legacy,
    season: fund.season ?? null,
    startingCash: fund.starting_cash,
    value,
    ret,
    dayPct: dayBase > 0 ? value / dayBase - 1 : 0,
    dayAbs: value - dayBase,
    benchRet,
    alpha: ret - benchRet,
    liveTime: Math.max(liveTime, createdSec),
    holdings: rows,
  };
}

/** A fund's value through time: [{ t, v, b }] with b = the benchmark given the same cash on the same day. */
function buildSeries(fund, holdings, bars, valued, spec, nowSec) {
  const createdSec = fund.created_at / 1000;
  const cash = fund.starting_cash;
  const track = (symbol, start) => {
    const b = bars.get(symbol);
    const pts = [];
    if (b) {
      for (let i = 0; i < b.t.length; i++) {
        if (b.c[i] == null) continue;
        const t = barTime(b.t[i], spec, b.gmtoffset, nowSec);
        if (t > createdSec) pts.push([t, b.c[i]]);
      }
    }
    return { pts, i: 0, last: start, absent: !b };
  };
  const legs = holdings.map((h) => ({ shares: h.shares, ...track(h.symbol, h.entry_price) }));
  const benchLeg = track(BENCHMARK, fund.bench_entry);
  const liveT = valued.liveTime;

  const times = new Set();
  // If history is missing for any piece, a line drawn from the rest would sit flat and then
  // jump. Show just the launch and the live value until the history is back.
  const whole = ![...legs, benchLeg].some((leg) => leg.absent);
  if (whole) for (const leg of [...legs, benchLeg]) for (const [t] of leg.pts) if (t < liveT - 30) times.add(t);
  const advance = (leg, t) => {
    while (leg.i < leg.pts.length && leg.pts[leg.i][0] <= t) leg.last = leg.pts[leg.i++][1];
    return leg.last;
  };

  const series = [{ t: createdSec, v: cash, b: cash }];
  for (const t of [...times].sort((a, b) => a - b)) {
    let v = 0;
    for (const leg of legs) v += leg.shares * advance(leg, t);
    series.push({ t, v, b: (cash * advance(benchLeg, t)) / fund.bench_entry });
  }
  series.push({ t: liveT, v: valued.value, b: cash * (1 + valued.benchRet) });
  return series;
}

const tidy = (series, n) => thin(series, n).map((p) => ({ t: Math.round(p.t), v: round2(p.v), b: round2(p.b) }));

function loadAll() {
  const funds = q('SELECT * FROM funds ORDER BY created_at').all();
  const byFund = new Map(funds.map((f) => [f.id, []]));
  for (const h of q('SELECT * FROM holdings').all()) byFund.get(h.fund_id)?.push(h);
  return { funds, byFund };
}

function marketStatus(quotes) {
  const clock = marketClock();
  const bench = quotes.get(BENCHMARK);
  // The clock does not know holidays; a benchmark that has not traded lately does.
  if (clock.open && bench && Date.now() / 1000 - bench.time > 1800) return { open: false, label: 'Market closed' };
  return clock;
}

let leagueCache = null;
let leagueInflight = null;
let leagueVersion = 0;
/** Something changed: forget the board, including one that is being worked out right now from the old data. */
export function invalidate() {
  leagueVersion++;
  leagueCache = null;
  leagueInflight = null;
}

async function computeLeague() {
  const { funds, byFund } = loadAll();
  const symbols = new Set([BENCHMARK]);
  for (const hs of byFund.values()) for (const h of hs) symbols.add(h.symbol);
  const quotes = await getQuotes([...symbols]);
  if (funds.length) saveQuotes(quotes);

  const now = Date.now();
  const nowSec = now / 1000;
  const valued = funds.map((f) => ({ fund: f, v: valueFund(f, byFund.get(f.id), quotes), spec: barSpec(now - f.created_at) }));

  // One batch of bars per chart resolution, shared by every fund that uses it.
  const groups = new Map();
  for (const item of valued) {
    const k = `${item.spec.range}|${item.spec.interval}`;
    if (!groups.has(k)) groups.set(k, { spec: item.spec, symbols: new Set([BENCHMARK]), items: [] });
    const g = groups.get(k);
    g.items.push(item);
    for (const h of byFund.get(item.fund.id)) g.symbols.add(h.symbol);
  }
  await Promise.all(
    [...groups.values()].map(async (g) => {
      const bars = await getBars([...g.symbols], g.spec.range, g.spec.interval, g.spec.ttl);
      for (const item of g.items) {
        const series = buildSeries(item.fund, byFund.get(item.fund.id), bars, item.v, g.spec, nowSec);
        item.v.spark = thin(series, 40).map((p) => round2(p.v));
      }
    }),
  );

  const users = q('SELECT id, username, display_name, color, is_admin, created_at, pass_hash FROM users ORDER BY created_at').all();
  const comments = q(`SELECT c.id, c.body, c.created_at, c.user_id, f.ticker FROM comments c JOIN funds f ON f.id = c.fund_id
                      ORDER BY c.created_at DESC LIMIT 12`).all();
  const bench = quotes.get(BENCHMARK);
  return {
    asOf: now,
    market: marketStatus(quotes),
    startingCash: STARTING_CASH,
    maxFunds: MAX_FUNDS_PER_USER,
    undoWindowMs: UNDO_WINDOW_MS,
    pricesStale: !bench || !!bench.stale,
    // Warm-up funds still waiting for their season restart (normally none, moments after it begins).
    seasonPending: now >= SEASON.startsAt ? funds.filter((f) => !f.legacy && f.season == null && f.created_at < SEASON.startsAt).length : 0,
    benchmark: { symbol: BENCHMARK, name: BENCHMARK_NAME, price: bench?.price ?? null, dayPct: bench?.prevClose ? bench.price / bench.prevClose - 1 : null },
    users: users.map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, color: u.color, isAdmin: !!u.is_admin, joinedAt: u.created_at, claimed: !u.pass_hash.startsWith('!') })),
    funds: valued.map((x) => x.v),
    comments: comments.map((c) => ({ id: c.id, body: c.body, at: c.created_at, userId: c.user_id, ticker: c.ticker })),
  };
}

/** Everything the dashboard needs, recomputed at most every few seconds. */
export async function getLeague() {
  const maxAge = marketClock().open ? 15_000 : 60_000;
  if (leagueCache && Date.now() - leagueCache.asOf < maxAge) return leagueCache;
  if (!leagueInflight) {
    const version = leagueVersion;
    const run = computeLeague()
      .then((data) => {
        if (version === leagueVersion) leagueCache = data;
        return data;
      })
      .finally(() => {
        if (leagueInflight === run) leagueInflight = null;
      });
    leagueInflight = run;
  }
  const run = leagueInflight;
  const old = leagueCache;
  if (!old) return run;
  // We have a slightly old board. If the fresh one is slow (the price feed is struggling),
  // show the old one now instead of making everyone wait; the fresh one lands for the next visit.
  let timer;
  const soon = new Promise((resolve) => (timer = setTimeout(() => resolve(old), 2_500)));
  return Promise.race([run.catch(() => old), soon]).finally(() => clearTimeout(timer));
}

/** One fund in full: its value history against the benchmark, and its comments. */
export async function getFund(ticker) {
  const fund = q('SELECT * FROM funds WHERE ticker = ?').get(String(ticker || ''));
  if (!fund) throw new HttpError(404, 'That fund does not exist.');
  const holdings = q('SELECT * FROM holdings WHERE fund_id = ?').all(fund.id);
  const symbols = [...holdings.map((h) => h.symbol), BENCHMARK];
  const now = Date.now();
  const spec = barSpec(now - fund.created_at);
  const [quotes, bars] = await Promise.all([getQuotes(symbols), getBars(symbols, spec.range, spec.interval, spec.ttl)]);
  const valued = valueFund(fund, holdings, quotes);
  const series = tidy(buildSeries(fund, holdings, bars, valued, spec, now / 1000), 260);
  const comments = q(`SELECT c.id, c.body, c.created_at, c.user_id FROM comments c WHERE c.fund_id = ? ORDER BY c.created_at`).all(fund.id);
  return {
    asOf: now,
    market: marketStatus(quotes),
    benchmark: { symbol: BENCHMARK, name: BENCHMARK_NAME },
    resolution: spec.kind === 'intraday' ? 'intraday' : 'daily',
    fund: { ...valued, undoUntil: fund.created_at + UNDO_WINDOW_MS },
    series,
    comments: comments.map((c) => ({ id: c.id, body: c.body, at: c.created_at, userId: c.user_id })),
  };
}

// --- Backtests: how a basket would have done had it been bought earlier ---

const BACKTESTS = {
  '6mo': { range: '6mo', interval: '1d', kind: 'day' },
  '1y': { range: '1y', interval: '1d', kind: 'day' },
  '2y': { range: '2y', interval: '1d', kind: 'day' },
  '5y': { range: '5y', interval: '1wk', kind: 'week' },
  '10y': { range: '10y', interval: '1wk', kind: 'week' },
};
export const BACKTEST_RANGES = Object.keys(BACKTESTS);
const YEAR_SEC = 365.25 * 86400;

/** The deepest fall from an earlier high, as a negative fraction. */
function worstDrop(values) {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    else worst = Math.min(worst, v / peak - 1);
  }
  return worst;
}

/**
 * Buy `cash` worth of a basket at its weights on the first day of the period
 * and hold it, next to the benchmark given the same cash on the same day.
 * Holdings that listed later join on their first day of trading.
 */
export async function backtest(basket, rangeKey, cash = STARTING_CASH) {
  const spec = Object.hasOwn(BACKTESTS, String(rangeKey)) ? BACKTESTS[rangeKey] : null;
  if (!spec) throw new HttpError(400, `Pick a period: ${BACKTEST_RANGES.join(', ')}.`);
  const bars = await getBars([...basket.map((h) => h.symbol), BENCHMARK], spec.range, spec.interval, 3_600_000);
  const nowSec = Date.now() / 1000;
  const liveT = Math.min(nowSec, Math.max(0, ...[...bars.values()].map((b) => b.time || 0)));
  const track = (symbol) => {
    const b = bars.get(symbol);
    const pts = [];
    if (b) for (let i = 0; i < b.t.length; i++) if (b.c[i] > 0) pts.push([barTime(b.t[i], spec, b.gmtoffset, nowSec), b.c[i]]);
    // After the close the feed's newest daily bar can be empty, which would end the test a day
    // early. Finish every line on the latest price instead, as the weekly bars already do.
    if (b?.price > 0 && pts.length && liveT - pts.at(-1)[0] > 6 * 3600 && b.time > pts.at(-1)[0]) pts.push([liveT, b.price]);
    return pts;
  };
  const benchPts = track(BENCHMARK);
  const legs = [];
  const missing = [];
  for (const h of basket) {
    const pts = track(h.symbol);
    if (pts.length) legs.push({ ...h, pts, i: 0, last: null });
    else missing.push(h.symbol);
  }
  if (!benchPts.length || !legs.length) throw new HttpError(503, 'Price history is unavailable right now. Try again in a minute.');

  const start = benchPts[0][0];
  const advance = (leg, t) => {
    while (leg.i < leg.pts.length && leg.pts[leg.i][0] <= t) leg.last = leg.pts[leg.i++][1];
    return leg.last;
  };
  const benchLeg = { pts: benchPts, i: 0, last: null };
  const benchEntry = advance(benchLeg, start);

  const times = new Set([start]);
  for (const leg of [...legs, benchLeg]) for (const [t] of leg.pts) if (t > start) times.add(t);
  // A holding that was not trading yet sits out, its share spread over the ones that were.
  // The day it lists, the whole basket is rebalanced to the target weights. Before anything
  // in the basket trades, the money waits as cash.
  const lateBy = spec.kind === 'week' ? 8 * 86400 : 4 * 86400;
  const held = [];
  const joins = [];
  const series = [];
  let value = cash;
  for (const t of [...times].sort((a, b) => a - b)) {
    for (const leg of legs) advance(leg, t);
    if (held.length) value = held.reduce((s, leg) => s + leg.shares * leg.last, 0);
    const arrivals = legs.filter((leg) => leg.entry == null && leg.last != null);
    if (arrivals.length) {
      for (const leg of arrivals) {
        leg.entry = leg.last;
        leg.joined = t;
        held.push(leg);
        if (t > start + lateBy) joins.push({ symbol: leg.symbol, at: Math.round(t) });
      }
      const weight = held.reduce((s, leg) => s + leg.weight, 0);
      for (const leg of held) leg.shares = (value * leg.weight) / weight / leg.last;
    }
    series.push({ t, v: value, b: (cash * advance(benchLeg, t)) / benchEntry });
  }
  const totalWeight = legs.reduce((s, l) => s + l.weight, 0);

  const end = series.at(-1);
  const years = (end.t - start) / YEAR_SEC;
  const yearly = (value) => (years >= 1 ? (value / cash) ** (1 / years) - 1 : null);
  return {
    range: rangeKey,
    weekly: spec.kind === 'week',
    ranges: BACKTEST_RANGES,
    cash,
    benchmark: { symbol: BENCHMARK, name: BENCHMARK_NAME },
    start: Math.round(start),
    end: Math.round(end.t),
    years,
    value: round2(end.v),
    ret: end.v / cash - 1,
    benchValue: round2(end.b),
    benchRet: end.b / cash - 1,
    perYear: yearly(end.v),
    benchPerYear: yearly(end.b),
    worstDrop: worstDrop(series.map((p) => p.v)),
    benchWorstDrop: worstDrop(series.map((p) => p.b)),
    joins,
    missing,
    holdings: legs
      .map((l) => ({ symbol: l.symbol, name: l.name, weight: (l.weight / totalWeight) * 100, since: l.joined > start + lateBy ? Math.round(l.joined) : null, then: l.entry, now: l.last, ret: l.last / l.entry - 1, value: round2(l.shares * l.last) }))
      .sort((a, b) => b.value - a.value),
    series: tidy(series, 260),
  };
}

/** A listed fund's basket at its launch weights, tested over an earlier period. */
export function backtestFund(ticker, rangeKey) {
  const fund = q('SELECT * FROM funds WHERE ticker = ?').get(String(ticker || ''));
  if (!fund) throw new HttpError(404, 'That fund does not exist.');
  const holdings = q('SELECT symbol, name, weight FROM holdings WHERE fund_id = ?').all(fund.id);
  return backtest(holdings, rangeKey, fund.starting_cash);
}

/** A basket that is not a fund yet (the builder's draft). Weights are scaled to 100%. */
export function backtestDraft(body) {
  const list = Array.isArray(body?.holdings) ? body.holdings : [];
  const seen = new Set();
  const basket = [];
  for (const h of list) {
    const listing = getSymbol(String(h?.symbol || '').toUpperCase());
    const weight = Number(h?.weight);
    if (!listing || !(weight > 0) || seen.has(listing.s)) continue;
    seen.add(listing.s);
    basket.push({ symbol: listing.s, name: listing.n, weight });
  }
  if (!basket.length) throw new HttpError(400, 'Add a stock and give it an allocation first.');
  if (basket.length > MAX_HOLDINGS) throw new HttpError(400, `A fund can hold at most ${MAX_HOLDINGS} stocks.`);
  return backtest(basket, String(body?.range || '1y'));
}
