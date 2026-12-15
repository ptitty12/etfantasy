import http from 'node:http';
import * as auth from './auth.js';
import { INVITE_CODE, MAX_FUNDS_PER_USER, MAX_HOLDINGS, PORT, PUBLIC_DIR, STARTING_CASH } from './config.js';
import { createHandler, route } from './http.js';
import * as league from './league.js';
import { importLegacyFunds } from './legacy.js';
import { getQuotes } from './market.js';
import { getSymbol, initSymbols, popularSymbols, searchSymbols, symbolCount } from './symbols.js';

initSymbols();
importLegacyFunds();

// --- Public ---
route('GET', '/api/health', () => ({ ok: true }));
route('GET', '/api/config', ({ req }) => ({
  user: auth.publicUser(auth.currentUser(req)),
  inviteRequired: !!INVITE_CODE,
  commissioner: auth.commissioner(),
  startingCash: STARTING_CASH,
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
route('POST', '/api/account/password', ({ req, body }) => auth.changePassword(auth.requireUser(req), body));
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

const server = http.createServer(createHandler({ publicDir: PUBLIC_DIR }));
server.listen(PORT, () => console.log(`ETFantasy is running on http://localhost:${PORT}`));

// Watch for stock splits in held stocks: shortly after start, then every half hour.
const checkSplits = () => league.applySplits().catch((err) => console.warn('[splits] check failed:', err.message));
setTimeout(checkSplits, 5_000).unref();
setInterval(checkSplits, 30 * 60_000).unref();

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
process.on('unhandledRejection', (err) => console.error('[unhandled]', err));

