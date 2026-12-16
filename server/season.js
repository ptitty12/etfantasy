// The season start. Funds launched before it are a warm-up: when the season begins,
// each one restarts with its starting cash, the same picks at the same weights, priced
// at the last close before the season (for a January 1 start, the December 31 close).
// Funds carried over from an earlier game are left alone.
import { BENCHMARK, SEASON } from './config.js';
import { q, tx } from './db.js';
import { invalidate } from './league.js';
import { getBars } from './market.js';

/**
 * The last price a symbol traded at before the season began. While nothing has traded
 * since (a holiday, a weekend), that is simply its latest price; if the reset runs late,
 * it is the last daily close before the start.
 */
function priceBefore(bars, startSec) {
  if (!bars || bars.stale) return null; // never restart a fund on prices we could not confirm
  if (bars.price > 0 && bars.time < startSec) return bars.price;
  for (let i = bars.t.length - 1; i >= 0; i--) if (bars.t[i] < startSec && bars.c[i] > 0) return bars.c[i];
  return null;
}

/** Funds launched before the season that have not been restarted yet. */
export function pendingResets(startsAt = SEASON.startsAt, now = Date.now()) {
  if (!(startsAt > 0) || now < startsAt) return [];
  return q('SELECT * FROM funds WHERE legacy = 0 AND season IS NULL AND created_at < ? ORDER BY id').all(startsAt);
}

let running = false;
let lastComplaint = 0;

/**
 * Restart every warm-up fund, once the season has begun. Safe to call again and again:
 * a fund is restarted exactly once, and one whose prices cannot be had yet is left as it
 * is and picked up on a later call. Returns { reset, waiting }.
 */
export async function applySeasonReset({ startsAt = SEASON.startsAt, year = SEASON.year, now = Date.now() } = {}) {
  if (running) return { reset: 0, waiting: 0 };
  running = true;
  try {
    const funds = pendingResets(startsAt, now);
    if (!funds.length) return { reset: 0, waiting: 0 };
    const holdings = new Map(funds.map((f) => [f.id, q('SELECT * FROM holdings WHERE fund_id = ? ORDER BY id').all(f.id)]));
    const symbols = new Set([BENCHMARK]);
    for (const list of holdings.values()) for (const h of list) symbols.add(h.symbol);
    const bars = await getBars([...symbols], '3mo', '1d', 600_000);
    const startSec = startsAt / 1000;
    const price = (symbol) => priceBefore(bars.get(symbol), startSec);

    const bench = price(BENCHMARK);
    const waiting = [];
    let reset = 0;
    for (const fund of funds) {
      const list = holdings.get(fund.id);
      const missing = bench ? list.filter((h) => !price(h.symbol)).map((h) => h.symbol) : [BENCHMARK];
      if (missing.length) {
        waiting.push(`${fund.ticker} (${missing.join(', ')})`);
        continue;
      }
      tx(() => {
        // Keep what the fund looked like before, in case it is ever needed.
        q('INSERT INTO season_resets (fund_id, season, at, before) VALUES (?, ?, ?, ?)').run(fund.id, year, Date.now(), JSON.stringify({ fund, holdings: list }));
        for (const h of list) {
          const p = price(h.symbol);
          // Same dollars in each pick as at launch, bought at the season's opening price. Prices
          // are as of right now, so any earlier split is already in them.
          q('UPDATE holdings SET entry_price = ?, shares = ?, split_checked_at = ? WHERE id = ?').run(p, h.cost / p, Date.now(), h.id);
        }
        q('UPDATE funds SET bench_entry = ?, created_at = ?, season = ? WHERE id = ?').run(bench, startsAt, year, fund.id);
      });
      reset += 1;
    }
    if (reset) {
      invalidate();
      console.log(`[season] ${year}: restarted ${reset} fund${reset === 1 ? '' : 's'} at the last close before the season`);
    }
    if (waiting.length && Date.now() - lastComplaint > 3600_000) {
      lastComplaint = Date.now();
      console.warn(`[season] ${year}: still waiting on prices for ${waiting.join('; ')}`);
    }
    return { reset, waiting: waiting.length };
  } finally {
    running = false;
  }
}
