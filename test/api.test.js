// End-to-end tests against the real server, a throwaway database and the fake
// price feed. They run in order: later tests build on the accounts and funds
// made by earlier ones.  Run with `npm test`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calls, firstBar, outage, priceAt, SERIES, SPLITS, tradingDays } from './fake-feed.js';
import { base, client } from './server.js';

const { q } = await import('../server/db.js');
const league = await import('../server/league.js');

const anon = client();
const pat = client(); // first to sign up: the commissioner
const bob = client();
const near = (actual, expected, tolerance = 0.011) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
const basket = (...pairs) => pairs.map(([symbol, weight]) => ({ symbol, weight }));
let recoveryCode;

test('serves the app and refuses to leave its folder', async () => {
  const home = await anon.get('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /<div id="app">/);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');

  assert.equal((await anon.get('/api/health')).data.ok, true);
  assert.equal((await anon.get('/some/page/the/app/owns')).status, 200, 'unknown pages fall through to the app');
  assert.equal((await anon.get('/missing.js')).status, 404);
  assert.equal((await anon.get('/..%2f..%2fpackage.json')).status, 404);
  assert.equal((await anon.get('/%2e%2e/%2e%2e/server/config.js')).status, 404);

  const missing = await anon.get('/api/nope');
  assert.equal(missing.status, 404);
  assert.ok(missing.data.error);
  for (const file of ['/css/app.css', '/js/app.js', '/apple-touch-icon.png', '/manifest.webmanifest', '/favicon.svg']) {
    assert.equal((await anon.get(file)).status, 200, file);
  }
});

test('loads the carried-over 2025 funds once, under accounts nobody can use', async () => {
  const { data } = await anon.get('/api/league');
  const legacy = data.funds.filter((f) => f.legacy);
  assert.deepEqual(legacy.map((f) => f.ticker).sort(), ['JONAH', 'PAT', 'SIMON', 'SPY', 'TROY']);
  for (const f of legacy) {
    const owner = data.users.find((u) => u.id === f.userId);
    assert.equal(owner.claimed, false, `${f.ticker} belongs to an archive account`);
    assert.match(owner.username, /_25$/);
  }
  // SPY '25 put $1,000 into SPY at 580.49; the fake feed now prices SPY at 440.
  near(legacy.find((f) => f.ticker === 'SPY').value, (1000 * SERIES.SPY.to) / 580.49);

  const login = await anon.post('/api/auth/login', { username: 'troy_25', password: '!archive' });
  assert.equal(login.status, 401);
  const claim = await anon.post('/api/auth/signup', { username: 'troy_25', password: 'whatever-123' });
  assert.equal(claim.status, 409);

  const { importLegacyFunds } = await import('../server/legacy.js');
  importLegacyFunds();
  league.invalidate();
  assert.equal((await anon.get('/api/league')).data.funds.filter((f) => f.legacy).length, 5, 'a second import adds nothing');
});

test('visitors can watch but not touch', async () => {
  assert.equal((await anon.get('/api/league')).status, 200);
  assert.equal((await anon.get('/api/funds/SIMON')).status, 200);
  assert.equal((await anon.get('/api/funds/SPY/backtest?range=1y')).status, 200);
  assert.equal((await anon.get('/api/config')).data.user, null);
  // The season start is what the site's notices are built from.
  const { season } = (await anon.get('/api/config')).data;
  assert.equal(season.year, 2099);
  assert.equal(new Date(season.startsAt).toISOString(), '2099-01-01T05:00:00.000Z', 'midnight in New York');

  assert.equal((await anon.get('/api/symbols/search?q=apple')).status, 401);
  assert.equal((await anon.post('/api/funds', { name: 'Nope', ticker: 'NOPE', holdings: basket(['AAPL', 100]) })).status, 401);
  assert.equal((await anon.post('/api/backtest', { holdings: basket(['AAPL', 100]) })).status, 401);
  assert.equal((await anon.post('/api/funds/1/comments', { body: 'hi' })).status, 401);
  assert.equal((await anon.del('/api/funds/1')).status, 401);
  assert.equal((await anon.post('/api/admin/reset-link', { userId: 1 })).status, 401);
  assert.equal((await anon.post('/api/account/profile', { displayName: 'x' })).status, 401);
});

test('signing up: the first real person runs the league', async () => {
  assert.equal((await pat.post('/api/auth/signup', { username: 'no', password: 'long-enough' })).status, 400, 'username too short');
  assert.equal((await pat.post('/api/auth/signup', { username: 'has space', password: 'long-enough' })).status, 400);
  assert.equal((await pat.post('/api/auth/signup', { username: 'patrick', password: '12345' })).status, 400, 'password too short');

  const made = await pat.post('/api/auth/signup', { username: 'patrick', password: 'correct-horse', displayName: '  Pat   T ' });
  assert.equal(made.status, 200);
  assert.equal(made.data.user.isAdmin, true, 'archive accounts do not count as the first user');
  assert.equal(made.data.user.displayName, 'Pat T');
  assert.match(made.data.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  assert.match(made.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  recoveryCode = made.data.recoveryCode;

  assert.equal((await pat.get('/api/config')).data.user.username, 'patrick');
  assert.equal((await client().post('/api/auth/signup', { username: 'PATRICK', password: 'another-pass' })).status, 409, 'usernames ignore case');

  const second = await bob.post('/api/auth/signup', { username: 'bob', password: 'bobs-password' });
  assert.equal(second.data.user.isAdmin, false);
  assert.ok((await anon.get('/api/league')).data.users.some((u) => u.username === 'bob'), 'new members show up right away');
});

test('signing in and out', async () => {
  const c = client();
  assert.equal((await c.post('/api/auth/login', { username: 'patrick', password: 'wrong' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { username: 'nobody', password: 'whatever' })).status, 401);
  const ok = await c.post('/api/auth/login', { username: 'Patrick', password: 'correct-horse' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.username, 'patrick');
  assert.equal(ok.data.user.pass_hash, undefined, 'password hashes never leave the server');
  assert.equal((await c.get('/api/symbols/search?q=apple')).status, 200);

  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/symbols/search?q=apple')).status, 401, 'the session is gone after signing out');
});

test('getting back in: recovery code, then a commissioner reset link', async () => {
  const c = client();
  const bad = await c.post('/api/auth/reset', { username: 'patrick', recoveryCode: 'AAAA-AAAA-AAAA-AAAA', newPassword: 'new-password-1' });
  assert.equal(bad.status, 400);

  const good = await c.post('/api/auth/reset', { username: 'patrick', recoveryCode: recoveryCode.toLowerCase(), newPassword: 'new-password-1' });
  assert.equal(good.status, 200);
  assert.notEqual(good.data.recoveryCode, recoveryCode, 'a used code is replaced');
  assert.equal((await pat.get('/api/symbols/search?q=a')).status, 401, 'other sessions are signed out');
  assert.equal((await client().post('/api/auth/reset', { username: 'patrick', recoveryCode, newPassword: 'again-12345' })).status, 400, 'the old code is spent');
  assert.equal((await client().post('/api/auth/login', { username: 'patrick', password: 'correct-horse' })).status, 401, 'the old password is dead');
  assert.equal((await pat.post('/api/auth/login', { username: 'patrick', password: 'new-password-1' })).status, 200);

  const bobId = (await anon.get('/api/league')).data.users.find((u) => u.username === 'bob').id;
  const archiveId = (await anon.get('/api/league')).data.users.find((u) => u.username === 'troy_25').id;
  assert.equal((await bob.post('/api/admin/reset-link', { userId: bobId })).status, 403, 'only the commissioner makes links');
  assert.equal((await pat.post('/api/admin/reset-link', { userId: archiveId })).status, 400, 'archive accounts cannot be opened');
  assert.equal((await pat.post('/api/admin/reset-link', { userId: 999999 })).status, 404);

  const link = await pat.post('/api/admin/reset-link', { userId: bobId });
  assert.equal(link.status, 200);
  const used = await client().post('/api/auth/reset', { token: link.data.token, newPassword: 'bobs-new-password' });
  assert.equal(used.status, 200);
  assert.equal((await client().post('/api/auth/reset', { token: link.data.token, newPassword: 'second-try-123' })).status, 400, 'a link works once');
  assert.equal((await bob.post('/api/auth/login', { username: 'bob', password: 'bobs-new-password' })).status, 200);
});

test('account settings', async () => {
  assert.equal((await bob.post('/api/account/password', { currentPassword: 'wrong', newPassword: 'whatever-123' })).status, 400);
  assert.equal((await bob.post('/api/account/password', { currentPassword: 'bobs-new-password', newPassword: 'short' })).status, 400);
  assert.equal((await bob.post('/api/account/password', { currentPassword: 'bobs-new-password', newPassword: 'bobs-third-password' })).status, 200);
  assert.equal((await bob.post('/api/account/recovery-code', { password: 'nope' })).status, 400);
  assert.match((await bob.post('/api/account/recovery-code', { password: 'bobs-third-password' })).data.recoveryCode, /^[A-Z2-9-]{19}$/);
  const renamed = await bob.post('/api/account/profile', { displayName: 'Bobby', color: 'not-a-color' });
  assert.equal(renamed.data.user.displayName, 'Bobby');
  assert.equal((await bob.post('/api/account/profile', { displayName: 'x'.repeat(31) })).status, 400);
});

test('searching for stocks', async () => {
  const apple = (await pat.get('/api/symbols/search?q=apple')).data.results;
  assert.equal(apple[0].symbol, 'AAPL');
  assert.equal(apple[0].price, SERIES.AAPL.to, 'results carry a live price');
  assert.equal((await pat.get('/api/symbols/search?q=brk.b')).data.results[0].symbol, 'BRK.B');
  assert.deepEqual((await pat.get('/api/symbols/search?q=zzzzqqqq')).data.results, []);
  assert.ok((await pat.get('/api/symbols/popular')).data.results.length > 5);
});

test('launching a fund checks everything before it locks prices', async () => {
  const fund = (over) => ({ name: 'Big Tech Energy', ticker: 'BTE', holdings: basket(['AAPL', 60], ['MSFT', 40]), ...over });
  const refuse = async (over, status = 400) => assert.equal((await pat.post('/api/funds', fund(over))).status, status, JSON.stringify(over));
  await refuse({ name: 'x' });
  await refuse({ ticker: 'B' });
  await refuse({ ticker: 'TOOLONG' });
  await refuse({ ticker: 'BT3' });
  await refuse({ holdings: [] });
  await refuse({ holdings: 'AAPL' });
  await refuse({ holdings: basket(['AAPL', 60], ['MSFT', 30]) }); // 90%
  await refuse({ holdings: basket(['AAPL', 60], ['MSFT', 50]) }); // 110%
  await refuse({ holdings: basket(['AAPL', 60], ['AAPL', 40]) }); // twice
  await refuse({ holdings: basket(['AAPL', 100], ['MSFT', 0]) });
  await refuse({ holdings: basket(['AAPL', 150], ['MSFT', -50]) });
  await refuse({ holdings: basket(['NOTASTOCKXYZ', 100]) });
  await refuse({ holdings: basket(['AAPL', 99.95], ['MSFT', 0.05]) }); // a 50 cent position
  await refuse({ ticker: 'SIMON' }, 409); // taken by a 2025 fund
  // A real listing the feed has no price for cannot be bought.
  await refuse({ holdings: basket(['AAPL', 50], ['NVDA', 50]) });

  const made = await pat.post('/api/funds', fund({ thesis: '  Chips   and  clouds ', color: '#00b894' }));
  assert.equal(made.status, 200);
  assert.equal(made.data.ticker, 'BTE');
  await refuse({}, 409);
  await refuse({ ticker: 'bte' }, 409);

  const { data } = await anon.get('/api/funds/BTE');
  assert.equal(data.fund.thesis, 'Chips and clouds');
  assert.equal(data.fund.legacy, false);
  near(data.fund.value, 1000);
  near(data.fund.ret, 0, 1e-9);
  const aapl = data.fund.holdings.find((h) => h.symbol === 'AAPL');
  assert.equal(aapl.cost, 600);
  assert.equal(aapl.entry, SERIES.AAPL.to);
  near(aapl.shares, 600 / SERIES.AAPL.to, 1e-9);
  near(data.fund.holdings.reduce((s, h) => s + h.cost, 0), 1000, 1e-9);
  assert.ok(data.series.length >= 1);
  assert.ok((await anon.get('/api/league')).data.funds.some((f) => f.ticker === 'BTE'), 'it is on the board at once');
  assert.equal((await anon.get('/api/funds/NOSUCH')).status, 404);
});

test('odd weights still add up to exactly the starting cash', async () => {
  const made = await bob.post('/api/funds', { name: 'Thirds', ticker: 'THRD', holdings: basket(['AAPL', 33.33], ['MSFT', 33.33], ['KO', 33.34]) });
  assert.equal(made.status, 200);
  const { fund } = (await anon.get('/api/funds/THRD')).data;
  assert.equal(Math.round(fund.holdings.reduce((s, h) => s + h.cost, 0) * 100), 100000);
});

test('three funds each, and the 2025 funds do not count', async () => {
  for (const ticker of ['BOBA', 'BOBB']) {
    assert.equal((await bob.post('/api/funds', { name: `Bob ${ticker}`, ticker, holdings: basket(['KO', 100]) })).status, 200);
  }
  const fourth = await bob.post('/api/funds', { name: 'One too many', ticker: 'BOBC', holdings: basket(['KO', 100]) });
  assert.equal(fourth.status, 400);
  assert.match(fourth.data.error, /limit/);
});

test('undo, removal and who may do it', async () => {
  const funds = (await anon.get('/api/league')).data.funds;
  const id = (ticker) => funds.find((f) => f.ticker === ticker).id;

  assert.equal((await bob.del(`/api/funds/${id('BTE')}`)).status, 403, 'not your fund');
  assert.equal((await bob.del(`/api/funds/${id('SIMON')}`)).status, 403, 'nor a 2025 fund');
  assert.equal((await bob.del('/api/funds/999999')).status, 404);

  // Bob can undo inside the window...
  assert.equal((await bob.del(`/api/funds/${id('BOBB')}`)).status, 200);
  assert.equal((await anon.get('/api/funds/BOBB')).status, 404);
  // ...but not after it closes.
  q('UPDATE funds SET created_at = created_at - ? WHERE id = ?').run(31 * 60_000, id('BOBA'));
  const late = await bob.del(`/api/funds/${id('BOBA')}`);
  assert.equal(late.status, 403);
  assert.match(late.data.error, /permanent/);
  // The commissioner can always remove one, and its holdings go with it.
  assert.equal((await pat.del(`/api/funds/${id('BOBA')}`)).status, 200);
  assert.equal(q('SELECT COUNT(*) AS n FROM holdings WHERE fund_id = ?').get(id('BOBA')).n, 0);
  // Freed slots can be used again.
  assert.equal((await bob.post('/api/funds', { name: 'Second wind', ticker: 'WIND', holdings: basket(['KO', 100]) })).status, 200);
});

test('comments', async () => {
  const bte = (await anon.get('/api/funds/BTE')).data.fund.id;
  assert.equal((await bob.post(`/api/funds/${bte}/comments`, { body: '   ' })).status, 400);
  assert.equal((await bob.post('/api/funds/999999/comments', { body: 'hello' })).status, 404);
  assert.equal((await bob.post(`/api/funds/${bte}/comments`, { body: `<b>bold</b> ${'x'.repeat(400)}` })).status, 200);
  assert.equal((await pat.post(`/api/funds/${bte}/comments`, { body: 'Mine to keep' })).status, 200);

  const { comments } = (await anon.get('/api/funds/BTE')).data;
  assert.equal(comments.length, 2);
  assert.ok(comments[0].body.length <= 280, 'long comments are cut');
  assert.ok(comments[0].body.startsWith('<b>bold</b>'), 'text is stored as typed; the page escapes it');
  const [bobs, pats] = comments;
  assert.equal((await bob.del(`/api/comments/${pats.id}`)).status, 403, 'not your comment');
  assert.equal((await bob.del(`/api/comments/${bobs.id}`)).status, 200);
  assert.equal((await pat.del(`/api/comments/${pats.id}`)).status, 200);
  assert.equal((await pat.del(`/api/comments/${pats.id}`)).status, 404);
});

test('backtest: a basket bought at the start of the period and held', async () => {
  // BTE is AAPL 60 / MSFT 40. Over any window AAPL doubles and MSFT gains 10%.
  const { data } = await anon.get('/api/funds/BTE/backtest?range=1y');
  near(data.value, 600 * (SERIES.AAPL.to / SERIES.AAPL.from) + 400 * (SERIES.MSFT.to / SERIES.MSFT.from));
  near(data.benchValue, 1000 * (SERIES.SPY.to / SERIES.SPY.from));
  near(data.ret, data.value / 1000 - 1, 1e-4);
  assert.deepEqual(data.joins, []);
  assert.equal(data.worstDrop, 0, 'straight lines never fall');
  assert.equal(data.series[0].v, 1000);
  assert.equal(data.series[0].b, 1000);
  assert.equal(data.series.at(-1).v, data.value);
  assert.ok(data.series.every((p, i) => i === 0 || p.t > data.series[i - 1].t), 'time only moves forward');
  near(data.holdings.reduce((s, h) => s + h.value, 0), data.value, 0.02);

  assert.equal((await anon.get('/api/funds/BTE/backtest?range=99y')).status, 400);
  assert.equal((await anon.get('/api/funds/NOSUCH/backtest?range=1y')).status, 404);
  for (const range of ['6mo', '2y', '5y', '10y']) {
    const other = (await anon.get(`/api/funds/BTE/backtest?range=${range}`)).data;
    near(other.value, data.value, 0.02);
    assert.equal(other.weekly, range === '5y' || range === '10y');
  }
  const long = (await anon.get('/api/funds/BTE/backtest?range=10y')).data;
  assert.ok(long.years > 9 && long.years < 10.1);
  near(long.perYear, (long.value / 1000) ** (1 / long.years) - 1, 1e-9);
});

test('backtest: a stock that lists mid-period joins by rebalancing', async () => {
  // AAPL 50 / RDDT 50, where RDDT only exists for the second half of the window.
  const { status, data } = await pat.post('/api/backtest', { range: '1y', holdings: basket(['AAPL', 1], ['RDDT', 1]) });
  assert.equal(status, 200);
  const n = 250;
  const j = firstBar('RDDT', n);
  const aaplAtJoin = priceAt('AAPL', j, n);
  // Until RDDT lists the whole $1,000 rides AAPL; that day it is split 50/50.
  const atJoin = (1000 * aaplAtJoin) / SERIES.AAPL.from;
  const expected = atJoin * (0.5 * (SERIES.AAPL.to / aaplAtJoin) + 0.5 * (SERIES.RDDT.to / SERIES.RDDT.from));
  near(data.value, expected);
  assert.deepEqual(data.joins.map((x) => x.symbol), ['RDDT']);
  const rddt = data.holdings.find((h) => h.symbol === 'RDDT');
  assert.equal(rddt.weight, 50, 'weights are scaled to 100%');
  assert.ok(rddt.since > data.start);
  assert.equal(rddt.then, SERIES.RDDT.from);
  near(rddt.ret, 1, 1e-9);

  // With nothing but a late stock, the money waits as cash until it lists.
  const alone = (await pat.post('/api/backtest', { range: '1y', holdings: basket(['RDDT', 100]) })).data;
  near(alone.value, 2000);
  assert.equal(alone.series[0].v, 1000);
  assert.equal(alone.series[5].v, 1000);

  assert.equal((await pat.post('/api/backtest', { range: '1y', holdings: [] })).status, 400);
  assert.equal((await pat.post('/api/backtest', { range: '1y', holdings: basket(['NOTASTOCKXYZ', 100]) })).status, 400);
});

test('a stock split leaves a fund worth the same', async () => {
  const before = q('SELECT h.* FROM holdings h JOIN funds f ON f.id = h.fund_id WHERE f.ticker = ? AND h.symbol = ?').get('BTE', 'AAPL');
  // Pretend the fund is ten days old and AAPL split 4-for-1 five days ago.
  const now = Date.now();
  q('UPDATE funds SET created_at = ? WHERE ticker = ?').run(now - 10 * 86400_000, 'BTE');
  q('UPDATE holdings SET split_checked_at = NULL WHERE id = ?').run(before.id);
  SPLITS.AAPL = [{ date: Math.floor(now / 1000) - 5 * 86400, numerator: 4, denominator: 1 }];

  await league.applySplits();
  const after = q('SELECT * FROM holdings WHERE id = ?').get(before.id);
  near(after.shares, before.shares * 4, 1e-9);
  near(after.entry_price, before.entry_price / 4, 1e-9);
  near(after.shares * after.entry_price, before.cost, 1e-6);

  await league.applySplits();
  near(q('SELECT shares FROM holdings WHERE id = ?').get(before.id).shares, before.shares * 4, 1e-9);
  delete SPLITS.AAPL;
});

test('the league is cached, so a crowd does not hammer the price feed', async () => {
  await anon.get('/api/league');
  const before = calls.feed;
  await Promise.all(Array.from({ length: 25 }, () => anon.get('/api/league')));
  assert.equal(calls.feed, before);
});

test('bad requests get a clear answer, not a crash', async () => {
  const raw = (body, type = 'application/json') => fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': type }, body });
  assert.equal((await raw('{not json')).status, 400);
  assert.equal((await raw('username=a', 'application/x-www-form-urlencoded')).status, 415);
  assert.equal((await raw(JSON.stringify({ username: 'a'.repeat(300_000) }))).status, 413);
  assert.equal((await raw('{}')).status, 401, 'and the connection it came in on still works');
  // Something absurdly large is refused outright; the server may simply hang up on it.
  const absurd = await raw(JSON.stringify({ username: 'a'.repeat(6_000_000) })).then((r) => r.status, () => 'hung up');
  assert.ok(absurd === 413 || absurd === 'hung up', `got ${absurd}`);
  assert.equal((await raw('null')).status, 401);
  assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
  assert.equal((await anon.get('/api/funds/%E0%A4%A')).status, 400, 'a mangled address is a bad request');
  assert.equal((await anon.get('/%E0%A4%A')).status, 400);
  assert.equal((await fetch(`${base}//`, { signal: AbortSignal.timeout(3000) })).status, 400, 'an unparseable address is answered, not left hanging');
  assert.equal((await anon.get('/api/funds/SPY/backtest?range=constructor')).status, 400);
  assert.equal((await anon.get('/api/funds/SPY/backtest?range=__proto__')).status, 400);
  assert.equal((await anon.get('/api/health')).status, 200, 'and the server is still up');
});

test('production headers, fingerprinted files and backups', async () => {
  const home = await fetch(`${base}/`, { headers: { 'X-Forwarded-Proto': 'https' } });
  const csp = home.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(;|$)/, 'no inline scripts allowed');
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.match(home.headers.get('strict-transport-security'), /max-age=\d+/);
  assert.equal((await fetch(`${base}/`)).headers.get('strict-transport-security'), null, 'only promised over https');
  assert.doesNotMatch(await home.text(), /<script>(?!<)/, 'the page itself carries no inline script');

  const css = await fetch(`${base}/css/app.css`);
  const etag = css.headers.get('etag');
  assert.ok(etag);
  assert.equal(css.headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`${base}/css/app.css`, { headers: { 'If-None-Match': etag } })).status, 304);
  assert.equal((await fetch(`${base}/css/app.css`, { headers: { 'If-None-Match': '"stale"' } })).status, 200);
  assert.match((await fetch(`${base}/vendor/preact-htm.js`)).headers.get('cache-control'), /max-age=604800/);
  assert.equal((await fetch(`${base}/api/league`)).headers.get('cache-control'), 'no-store');

  const fs = await import('node:fs');
  const path = await import('node:path');
  const { backupIfDue } = await import('../server/backup.js');
  const { dataDir } = await import('./server.js');
  const dir = path.join(dataDir, 'backups');
  backupIfDue(new Date('2026-01-01T00:00:00Z'));
  assert.equal(backupIfDue(new Date('2026-01-01T12:00:00Z')), null, 'one per day');
  for (let day = 2; day <= 20; day++) backupIfDue(new Date(Date.UTC(2026, 0, day)));
  const kept = fs.readdirSync(dir).filter((f) => f.endsWith('.db'));
  assert.equal(kept.length, 14, 'old copies are pruned');
  assert.ok(!kept.includes('etfantasy-2026-01-01.db'));
  // A backup is a real database with the league in it.
  const { DatabaseSync } = await import('node:sqlite');
  const copy = new DatabaseSync(path.join(dir, kept.at(-1)), { readOnly: true });
  assert.ok(copy.prepare('SELECT COUNT(*) AS n FROM funds').get().n >= 5);
  copy.close();
});

test('sign-in and recovery hold up against junk and guessing', async () => {
  const c = client();
  const huge = await c.post('/api/auth/login', { username: 'x'.repeat(150_000), password: 'whatever' });
  assert.equal(huge.status, 401, 'an impossible username is refused before anything is remembered about it');
  // An archive account has no recovery code: the answer is "no", not a crash.
  const archive = await c.post('/api/auth/reset', { username: 'troy_25', recoveryCode: 'ABCD-EFGH-JKLM-NPQR', newPassword: 'let-me-in-123' });
  assert.equal(archive.status, 400);
  // Ten wrong guesses at one name, then the door closes on that name for a while.
  for (let i = 0; i < 10; i++) assert.equal((await c.post('/api/auth/login', { username: 'ghost_user', password: `guess-${i}` })).status, 401);
  assert.equal((await c.post('/api/auth/login', { username: 'Ghost_User', password: 'one-more-guess' })).status, 429);
  assert.equal((await c.post('/api/auth/login', { username: 'bob', password: 'bobs-third-password' })).status, 200, 'other accounts are unaffected');
});

test('changing a password signs out every other device', async () => {
  const phone = client();
  assert.equal((await phone.post('/api/auth/login', { username: 'patrick', password: 'new-password-1' })).status, 200);
  assert.equal((await pat.post('/api/account/password', { currentPassword: 'new-password-1', newPassword: 'newer-password-2' })).status, 200);
  assert.equal((await pat.get('/api/symbols/popular')).status, 200, 'the device that changed it stays in');
  assert.equal((await phone.get('/api/symbols/popular')).status, 401, 'the other one is out');
});

test('the fund limit holds when launches arrive at the same instant', async () => {
  const carol = client();
  assert.equal((await carol.post('/api/auth/signup', { username: 'carol', password: 'carols-password' })).status, 200);
  const tries = await Promise.all(['CA', 'CB', 'CC', 'CD', 'CE', 'CF'].map((ticker) => carol.post('/api/funds', { name: `Carol ${ticker}`, ticker, holdings: basket(['KO', 100]) })));
  assert.equal(tries.filter((r) => r.status === 200).length, 3);
  assert.equal((await anon.get('/api/league')).data.funds.filter((f) => /^C[A-F]$/.test(f.ticker)).length, 3);
});

test('when the price feed goes down: old prices are labelled, nothing can be bought, and we back off', async () => {
  const { getBars, getQuotes } = await import('../server/market.js');
  // Five callers wanting the same thing at once share one request.
  let before = calls.feed;
  await Promise.all(Array.from({ length: 5 }, () => getBars(['KO', 'MSFT'], '3mo', '1d', 60_000)));
  assert.equal(calls.feed, before + 1);

  outage.down = true;
  try {
    // Ask for prices fresher than anything we hold, so the feed has to be tried.
    const quotes = await getQuotes(['AAPL', 'SPY'], { maxAgeMs: -1, fallback: false });
    assert.equal(quotes.get('AAPL').stale, true, 'the last known price comes back marked as old');
    assert.equal(quotes.get('AAPL').price, SERIES.AAPL.to);

    before = calls.feed;
    await getQuotes(['AAPL', 'SPY'], { maxAgeMs: -1, fallback: false });
    assert.equal(calls.feed, before, 'a failing feed is left alone for a moment, not hammered');

    // Launching needs live prices. (Its own freshness window is 15s, so age the copies we hold.)
    const realNow = Date.now;
    Date.now = () => realNow() + 20_000;
    try {
      const launch = await pat.post('/api/funds', { name: 'Bad timing', ticker: 'OOPS', holdings: basket(['AAPL', 100]) });
      assert.equal(launch.status, 503);
      assert.match(launch.data.error, /Live prices are unavailable/);
    } finally {
      Date.now = realNow;
    }
    assert.equal((await anon.get('/api/funds/OOPS')).status, 404);
    // The board itself keeps working on what it has.
    assert.equal((await anon.get('/api/league')).status, 200);
  } finally {
    outage.down = false;
  }
});

test('season start: warm-up funds restart at $1,000 on the last price before the season', async () => {
  const { applySeasonReset, pendingResets } = await import('../server/season.js');
  const fund = (ticker) => q('SELECT * FROM funds WHERE ticker = ?').get(ticker);
  const holdings = (ticker) => q('SELECT * FROM holdings WHERE fund_id = ? ORDER BY symbol').all(fund(ticker).id);

  // BTE (AAPL $600, MSFT $400) has been running a while and is worth far more than it started with.
  q('UPDATE holdings SET shares = shares * 2 WHERE fund_id = ?').run(fund('BTE').id);
  league.invalidate();
  const warmUp = { value: (await anon.get('/api/funds/BTE')).data.fund.value, held: holdings('BTE'), row: fund('BTE') };
  assert.ok(warmUp.value > 1500, `${warmUp.value}`);
  const old2025 = { row: fund('SPY'), value: (await anon.get('/api/funds/SPY')).data.fund.value };

  // The season has not begun: nothing changes, however often we look.
  assert.deepEqual(await applySeasonReset({ startsAt: Date.now() + 60_000, year: 2027 }), { reset: 0, waiting: 0 });
  near((await anon.get('/api/funds/BTE')).data.fund.value, warmUp.value);

  // It begins. One fund was launched a moment after it did, so it is already a season fund.
  // Every other fund in this file was launched well before it, whatever the speed of the machine.
  const startsAt = Date.now() - 1000;
  q('UPDATE funds SET created_at = MIN(created_at, ?) WHERE legacy = 0').run(startsAt - 60_000);
  q('UPDATE funds SET created_at = ? WHERE ticker = ?').run(startsAt + 500, 'WIND');
  const lateLaunch = holdings('WIND');
  const due = pendingResets(startsAt).map((f) => f.ticker);
  assert.ok(due.includes('BTE') && due.includes('THRD') && !due.includes('WIND') && !due.includes('SPY'), due.join(','));

  const out = await applySeasonReset({ startsAt, year: 2027 });
  assert.deepEqual(out, { reset: due.length, waiting: 0 });

  // Same picks, same dollars in each, bought at the price going into the season.
  const row = fund('BTE');
  assert.equal(row.created_at, startsAt, 'the fund now dates from the season start');
  assert.equal(row.season, 2027);
  assert.equal(row.bench_entry, SERIES.SPY.to, 'and so does its S&P comparison');
  const [aapl, msft] = holdings('BTE');
  assert.deepEqual([aapl.symbol, aapl.cost, msft.symbol, msft.cost], ['AAPL', 600, 'MSFT', 400]);
  assert.equal(aapl.entry_price, SERIES.AAPL.to);
  near(aapl.shares, 600 / SERIES.AAPL.to, 1e-9);
  near(msft.shares, 400 / SERIES.MSFT.to, 1e-9);
  const api = (await anon.get('/api/funds/BTE')).data.fund;
  near(api.value, 1000);
  near(api.ret, 0, 1e-9);
  near(api.alpha, 0, 1e-9);
  assert.equal(api.season, 2027);
  assert.equal((await anon.get('/api/league')).data.seasonPending, 0);

  // What it was before is kept.
  const kept = JSON.parse(q('SELECT before FROM season_resets WHERE fund_id = ?').get(row.id).before);
  const sameOrder = [...warmUp.held].sort((x, y) => x.id - y.id);
  assert.deepEqual(kept, JSON.parse(JSON.stringify({ fund: warmUp.row, holdings: sameOrder })));

  // The 2025 funds and the fund launched in season are untouched.
  assert.deepEqual(fund('SPY'), old2025.row);
  near((await anon.get('/api/funds/SPY')).data.fund.value, old2025.value);
  assert.deepEqual(holdings('WIND'), lateLaunch);

  // Once is once.
  assert.deepEqual(await applySeasonReset({ startsAt, year: 2027 }), { reset: 0, waiting: 0 });
  assert.equal(q('SELECT COUNT(*) AS n FROM season_resets WHERE fund_id = ?').get(row.id).n, 1);
});

test('season start: a reset that runs late still uses the close before the season, and waits for missing prices', async () => {
  const { applySeasonReset } = await import('../server/season.js');
  const fund = (ticker) => q('SELECT * FROM funds WHERE ticker = ?').get(ticker);
  const holdings = (ticker) => q('SELECT * FROM holdings WHERE fund_id = ? ORDER BY symbol').all(fund(ticker).id);

  // The server was down for the first days of the season. Markets have traded since, so the
  // live price is no longer the one we want: it has to come from the daily closes.
  const startsAt = Date.now() - 4 * 86400_000;
  q('UPDATE funds SET season = NULL, created_at = ? WHERE ticker = ?').run(startsAt - 20 * 86400_000, 'THRD');
  const days = tradingDays(63);
  const last = days.findLastIndex((t) => t < startsAt / 1000);
  assert.ok(last < days.length - 1, 'there has been trading since the season began');

  assert.deepEqual(await applySeasonReset({ startsAt, year: 2027 }), { reset: 1, waiting: 0 });
  const aapl = holdings('THRD').find((h) => h.symbol === 'AAPL');
  near(aapl.entry_price, priceAt('AAPL', last, 63), 1e-9);
  assert.ok(aapl.entry_price < SERIES.AAPL.to, 'not the live price');
  near(aapl.shares * aapl.entry_price, aapl.cost, 1e-9);
  near(fund('THRD').bench_entry, priceAt('SPY', last, 63), 1e-9);
  // Valued today, it has moved since the season began, like everything else.
  const api = (await anon.get('/api/funds/THRD')).data.fund;
  assert.ok(api.value > 1000);

  // A fund holding something we cannot price is left exactly as it was, to be tried again.
  q('UPDATE funds SET season = NULL, created_at = ? WHERE ticker = ?').run(startsAt - 86400_000, 'WIND');
  q('UPDATE holdings SET symbol = ? WHERE fund_id = ?').run('NVDA', fund('WIND').id);
  const before = { row: fund('WIND'), held: holdings('WIND') };
  assert.deepEqual(await applySeasonReset({ startsAt, year: 2027 }), { reset: 0, waiting: 1 });
  assert.deepEqual({ row: fund('WIND'), held: holdings('WIND') }, before);

  // And nothing is restarted on prices from a feed that is down.
  q('UPDATE holdings SET symbol = ? WHERE fund_id = ?').run('KO', fund('WIND').id);
  const realNow = Date.now;
  outage.down = true;
  Date.now = () => realNow() + 3600_000; // age the copies we hold past their shelf life
  try {
    assert.deepEqual(await applySeasonReset({ startsAt, year: 2027, now: realNow() }), { reset: 0, waiting: 1 });
  } finally {
    Date.now = realNow;
    outage.down = false;
  }
  assert.equal(fund('WIND').season, null);
});
