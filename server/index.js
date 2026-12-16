import http from 'node:http';
import * as auth from './auth.js';
import { startBackups } from './backup.js';
import { INVITE_CODE, MAX_FUNDS_PER_USER, MAX_HOLDINGS, PORT, PUBLIC_DIR, SEASON, STARTING_CASH } from './config.js';
import { db, q } from './db.js';
import { createHandler, route } from './http.js';
import * as league from './league.js';
import { importLegacyFunds } from './legacy.js';
import { applySeasonReset } from './season.js';
import { getQuotes, marketClock } from './market.js';
import { getSymbol, initSymbols, popularSymbols, searchSymbols, symbolCount } from './symbols.js';

initSymbols();
importLegacyFunds();

// --- Public ---
// Also what Docker's health check calls: it only passes while the database answers.
route('GET', '/api/health', () => {
  q('SELECT 1').get();
  return { ok: true, uptime: Math.round(process.uptime()) };
});
route('GET', '/api/config', ({ req }) => ({
  user: auth.publicUser(auth.currentUser(req)),
  inviteRequired: !!INVITE_CODE,
  commissioner: auth.commissioner(),
  startingCash: STARTING_CASH,
  season: SEASON,
  maxFunds: MAX_FUNDS_PER_USER,
  maxHoldings: MAX_HOLDINGS,
  symbolCount: symbolCount(),
  fundColors: league.FUND_COLORS,
  avatarColors: auth.avatarColors,
}));

// --- Accounts ---
// New and renamed members must show up on the board right away.
const thenRefresh = async (work) => {
  const out = await work;
  league.invalidate();
  return out;
};
route('POST', '/api/auth/signup', ({ req, res, body, ip }) => thenRefresh(auth.signup(req, res, body, ip)));
route('POST', '/api/auth/login', ({ req, res, body, ip }) => auth.login(req, res, body, ip));
route('POST', '/api/auth/logout', ({ req, res }) => auth.logout(req, res));
route('POST', '/api/auth/reset', ({ req, res, body, ip }) => auth.resetPassword(req, res, body, ip));
route('POST', '/api/account/password', ({ req, body }) => auth.changePassword(auth.requireUser(req), body, req));
route('POST', '/api/account/recovery-code', ({ req, body }) => auth.regenerateRecoveryCode(auth.requireUser(req), body));
route('POST', '/api/account/profile', ({ req, body }) => thenRefresh(auth.updateProfile(auth.requireUser(req), body)));
route('POST', '/api/admin/reset-link', ({ req, body }) => {
  auth.requireAdmin(req);
  return auth.createResetLink(body.userId);
});

// --- Stocks ---
async function withQuotes(listings) {
  const quotes = await getQuotes(listings.map((l) => l.symbol), { fallback: false }).catch(() => new Map());
  return listings.map((l) => {
    const quote = quotes.get(l.symbol);
    return {
      ...l,
      price: quote?.price ?? null,
      dayPct: quote?.prevClose ? quote.price / quote.prevClose - 1 : null,
      spark: quote?.spark ?? [],
    };
  });
}
route('GET', '/api/symbols/search', async ({ req, query }) => {
  auth.requireUser(req);
  return { results: await withQuotes(searchSymbols(query.get('q'), 10)) };
});
route('GET', '/api/symbols/popular', async ({ req }) => {
  auth.requireUser(req);
  return { results: await withQuotes(popularSymbols(12)) };
});
route('GET', '/api/quotes', async ({ req, query }) => {
  auth.requireUser(req);
  const listings = String(query.get('symbols') || '').split(',').map(getSymbol).filter(Boolean).slice(0, MAX_HOLDINGS);
  return { results: await withQuotes(listings.map((r) => ({ symbol: r.s, name: r.n, exchange: r.x, etf: r.e }))) };
});

// --- The league ---
// Anyone may watch. Only building a fund or commenting needs an account.
route('GET', '/api/league', () => league.getLeague());
route('POST', '/api/funds', ({ req, body }) => league.createFund(auth.requireUser(req), body));
route('GET', '/api/funds/:ticker', ({ params }) => league.getFund(params.ticker));
// What a fund's basket would have done over an earlier period. Open to everyone, like the fund itself.
route('GET', '/api/funds/:ticker/backtest', ({ params, query }) => league.backtestFund(params.ticker, query.get('range') || '1y'));
route('POST', '/api/backtest', ({ req, body }) => (auth.requireUser(req), league.backtestDraft(body)));
route('DELETE', '/api/funds/:id', ({ req, params }) => league.deleteFund(auth.requireUser(req), params.id));
route('POST', '/api/funds/:id/comments', ({ req, params, body }) => league.addComment(auth.requireUser(req), params.id, body));
route('DELETE', '/api/comments/:id', ({ req, params }) => league.deleteComment(auth.requireUser(req), params.id));

export const server = http.createServer(createHandler({ publicDir: PUBLIC_DIR, apiPerMinute: Number(process.env.API_REQUESTS_PER_MINUTE) || 300 }));
server.listen(PORT, () => console.log(`ETFantasy is running on http://localhost:${PORT}`));

// Watch for stock splits in held stocks: shortly after start, then every half hour.
const checkSplits = () => league.applySplits().catch((err) => console.warn('[splits] check failed:', err.message));
setTimeout(checkSplits, 5_000).unref();
setInterval(checkSplits, 30 * 60_000).unref();
// A split takes effect at the opening bell, so look again a minute after each open
// rather than leaving a fund looking 90% down until the next half-hour check.
let wasOpen = marketClock().open;
setInterval(() => {
  const open = marketClock().open;
  if (open && !wasOpen) setTimeout(checkSplits, 60_000).unref();
  wasOpen = open;
}, 60_000).unref();

// The season start: restart warm-up funds the moment it arrives. Checked every minute, so it
// also catches up after downtime, or after the price feed was unreachable at midnight.
const checkSeason = () => applySeasonReset().catch((err) => console.warn('[season] reset failed:', err.message));
setTimeout(checkSeason, 3_000).unref();
setInterval(checkSeason, 60_000).unref();

startBackups();

// The reverse proxy keeps connections open for reuse. Outlasting its idle timeout
// avoids the odd failed request when both sides close one at the same moment.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

// Stop cleanly when the container is replaced: finish what is in flight, close the
// database so nothing is left half-written, and never hang past a few seconds.
let closing = false;
function shutdown(reason, code = 0) {
  if (closing) return;
  closing = true;
  console.log(`[shutdown] ${reason}`);
  const done = () => {
    try {
      db.close();
    } catch {}
    process.exit(code);
  };
  server.close(done);
  server.closeIdleConnections();
  setTimeout(done, 8_000).unref();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown(signal));
process.on('unhandledRejection', (err) => console.error('[unhandled]', err));
// A bug nobody caught leaves the process in an unknown state: log it and let the container restart clean.
process.on('uncaughtException', (err) => {
  console.error('[fatal]', err);
  shutdown('uncaught exception', 1);
});
