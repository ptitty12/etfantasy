// Fills a LOCAL database with pretend managers and backdated funds so you can
// see the app with history in it. Demo accounts cannot be signed in to.
//   npm run demo                 add the demo league
//   npm run demo -- --me <user>  also give one backdated fund to your account
//   npm run demo:clear           remove everything this script added
import fs from 'node:fs';
import path from 'node:path';
import { BENCHMARK, ROOT, STARTING_CASH } from '../server/config.js';
import { q, tx } from '../server/db.js';
import { getBars } from '../server/market.js';

const NO_LOGIN = '!demo';
const NAMES = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'symbols.json'), 'utf8')).map((r) => [r[0], r[1]]));
const DAY = 86_400_000;

const MANAGERS = [
  ['maya', 'Maya Okafor', '#6a4ce2'],
  ['devon', 'Devon Reyes', '#f47230'],
  ['priya', 'Priya Nair', '#00b894'],
  ['sam', 'Sam Whitlock', '#ee7fac'],
];
const FUNDS = [
  { by: 'maya', ticker: 'CHIP', name: 'Silicon or Bust', color: '#6a4ce2', days: 41, thesis: 'Everything runs on chips. Own the picks and shovels.', picks: { NVDA: 30, AVGO: 20, TSM: 20, AMD: 15, ASML: 10, MU: 5 } },
  { by: 'maya', ticker: 'BRYN', name: 'CEOs Named Brian', color: '#f2a600', days: 9, thesis: 'Brians run things. Coinbase, Airbnb, Bank of America. Trust the Brians.', picks: { COIN: 40, ABNB: 35, BAC: 25 } },
  { by: 'devon', ticker: 'SNAX', name: 'Snack Attack', color: '#f47230', days: 26, thesis: 'People will always eat. Especially at midnight.', picks: { MCD: 20, CMG: 20, PEP: 15, KO: 15, SBUX: 10, DPZ: 10, YUM: 10 } },
  { by: 'devon', ticker: 'YOLO', name: 'Full Send Capital', color: '#ec4647', days: 3, thesis: 'Diversification is for people who are not sure.', picks: { TSLA: 60, MSTR: 25, GME: 15 } },
  { by: 'priya', ticker: 'BORE', name: 'Boring Is Beautiful', color: '#008a17', days: 60, thesis: 'Sleep well. Collect slowly.', picks: { 'BRK.B': 25, JNJ: 15, PG: 15, WMT: 15, COST: 10, JPM: 10, XOM: 10 } },
  { by: 'priya', ticker: 'SKY', name: 'Wheels Up', color: '#257de0', days: 15, thesis: 'Everyone is travelling again.', picks: { DAL: 25, UAL: 25, BA: 20, ABNB: 15, UBER: 15 } },
  { by: 'sam', ticker: 'PLAY', name: 'Touch Grass Never', color: '#ee7fac', days: 1.2, thesis: 'Games, streams and screens.', picks: { RBLX: 25, EA: 20, TTWO: 20, NFLX: 20, SPOT: 15 } },
  { by: '@me', ticker: 'MEGA', name: 'Magnificent Enough', color: '#1d1d1f', days: 20, thesis: 'The obvious ones, on purpose.', picks: { AAPL: 20, MSFT: 20, GOOGL: 20, AMZN: 20, META: 20 } },
];
const CHATTER = [
  ['devon', 'CHIP', 'One export ban and this whole thing folds.'],
  ['maya', 'YOLO', 'Three stocks is not a fund, it is a cry for help.'],
  ['sam', 'BORE', 'I fell asleep reading the holdings.'],
  ['priya', 'BRYN', 'Honestly the best thesis in the league.'],
];

if (process.argv.includes('--clear')) {
  const n = q('DELETE FROM users WHERE pass_hash = ?').run(NO_LOGIN).changes;
  for (const f of FUNDS) q('DELETE FROM funds WHERE ticker = ?').run(f.ticker);
  console.log('Removed ' + n + ' demo managers and every demo fund.');
  process.exit(0);
}

const meName = process.argv.includes('--me') ? process.argv[process.argv.indexOf('--me') + 1] : null;
const me = meName ? q('SELECT * FROM users WHERE username = ?').get(meName) : null;
if (meName && !me) throw new Error(`No account named ${meName}. Sign up in the app first.`);

const now = Date.now();
const userIds = new Map();
MANAGERS.forEach(([username, display, color], i) => {
  let u = q('SELECT id FROM users WHERE username = ?').get(username);
  if (!u) {
    const info = q('INSERT INTO users (username, display_name, pass_hash, recovery_hash, color, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)').run(username, display, NO_LOGIN, NO_LOGIN, color, now - (70 - i) * DAY);
    u = { id: info.lastInsertRowid };
  }
  userIds.set(username, u.id);
});
if (me) userIds.set('@me', me.id);

/** The last traded price at or before a moment, from a symbol's bars. */
function priceAt(bar, sec) {
  let p = null;
  for (let i = 0; i < bar.t.length; i++) if (bar.c[i] != null && bar.t[i] <= sec) p = bar.c[i];
  return p;
}

for (const f of FUNDS) {
  const owner = userIds.get(f.by);
  if (!owner) continue;
  if (q('SELECT 1 FROM funds WHERE ticker = ?').get(f.ticker)) continue;
  // Launch at 11:00 New York time on a weekday, so there is a price to buy at.
  let created = now - f.days * DAY;
  const d = new Date(created);
  if (d.getUTCDay() === 6) created -= DAY;
  if (d.getUTCDay() === 0) created -= 2 * DAY;
  created = new Date(created).setUTCHours(16, 0, 0, 0);
  const spec = f.days <= 4 ? ['5d', '5m'] : ['3mo', '1d'];
  const symbols = Object.keys(f.picks);
  const bars = await getBars([...symbols, BENCHMARK], spec[0], spec[1], 600_000);
  const at = created / 1000;
  const bench = bars.get(BENCHMARK) && priceAt(bars.get(BENCHMARK), at);
  const rows = symbols.map((s) => ({ s, w: f.picks[s], p: bars.get(s) && priceAt(bars.get(s), at) }));
  if (!bench || rows.some((r) => !r.p)) {
    console.warn(`Skipped ${f.ticker}: no price history for ${rows.filter((r) => !r.p).map((r) => r.s).join(', ') || BENCHMARK}`);
    continue;
  }
  tx(() => {
    const info = q('INSERT INTO funds (user_id, ticker, name, thesis, color, starting_cash, bench_entry, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(owner, f.ticker, f.name, f.thesis, f.color, STARTING_CASH, bench, created);
    for (const r of rows) {
      const cost = (STARTING_CASH * r.w) / 100;
      const name = NAMES.get(r.s) || r.s;
      q('INSERT INTO holdings (fund_id, symbol, name, weight, cost, entry_price, shares) VALUES (?, ?, ?, ?, ?, ?, ?)').run(info.lastInsertRowid, r.s, name, r.w, cost, r.p, cost / r.p);
    }
  });
  console.log(`Listed ${f.ticker} (${f.name}), backdated ${f.days} days.`);
}

for (const [who, ticker, body] of CHATTER) {
  const fund = q('SELECT id, created_at FROM funds WHERE ticker = ?').get(ticker);
  const uid = userIds.get(who);
  if (fund && uid && !q('SELECT 1 FROM comments WHERE fund_id = ? AND user_id = ?').get(fund.id, uid)) {
    q('INSERT INTO comments (fund_id, user_id, body, created_at) VALUES (?, ?, ?, ?)').run(fund.id, uid, body, Math.min(now - 3600_000, fund.created_at + 5 * 3600_000));
  }
}
console.log('Done. Restart the server or wait a minute for the league to refresh.');
