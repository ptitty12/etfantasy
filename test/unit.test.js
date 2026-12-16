// Small pure pieces: the market clock, list thinning, stock search and the
// number formatting the pages use.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'etfantasy-unit-'));
process.on('exit', () => {
  try {
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  } catch {} // Windows keeps the database file locked until the process is gone
});
globalThis.fetch = async () => {
  throw new Error('no network in unit tests');
};

const { marketClock, thin } = await import('../server/market.js');
const { getSymbol, initSymbols, searchSymbols, symbolCount } = await import('../server/symbols.js');
const format = await import('../public/js/format.js');

test('market clock follows New York time, including daylight saving', () => {
  const at = (iso) => marketClock(new Date(iso));
  // Winter: New York is UTC-5.
  assert.deepEqual(at('2026-01-14T14:29:00Z'), { open: false, label: 'Pre-market' });
  assert.deepEqual(at('2026-01-14T14:30:00Z'), { open: true, label: 'Market open' });
  assert.deepEqual(at('2026-01-14T20:59:00Z'), { open: true, label: 'Market open' });
  assert.deepEqual(at('2026-01-14T21:00:00Z'), { open: false, label: 'After hours' });
  assert.deepEqual(at('2026-01-15T03:00:00Z'), { open: false, label: 'Market closed' });
  // Summer: New York is UTC-4, so the open is an hour earlier in UTC.
  assert.equal(at('2026-07-15T13:30:00Z').open, true);
  assert.equal(at('2026-07-15T13:29:00Z').open, false);
  assert.equal(at('2026-07-15T20:00:00Z').open, false);
  // Weekends never open.
  assert.deepEqual(at('2026-01-17T16:00:00Z'), { open: false, label: 'Market closed' });
  assert.deepEqual(at('2026-01-18T16:00:00Z'), { open: false, label: 'Market closed' });
});

test('thin keeps the ends and spaces the rest evenly', () => {
  assert.deepEqual(thin([1, 2, 3], 5), [1, 2, 3]);
  const out = thin(Array.from({ length: 1000 }, (_, i) => i), 40);
  assert.equal(out.length, 40);
  assert.equal(out[0], 0);
  assert.equal(out.at(-1), 999);
  assert.ok(out.every((v, i) => i === 0 || v > out[i - 1]));
});

test('stock search ranks tickers first and leaves out things that are not stocks', () => {
  initSymbols();
  assert.ok(symbolCount() > 5000, 'the snapshot ships with the repo');
  assert.equal(getSymbol('aapl').s, 'AAPL');
  assert.equal(getSymbol('brk.b').s, 'BRK.B');
  assert.equal(getSymbol('NOTASTOCKXYZ'), undefined);
  assert.equal(searchSymbols('AAPL')[0].symbol, 'AAPL');
  assert.equal(searchSymbols('apple')[0].symbol, 'AAPL');
  assert.equal(searchSymbols('micros')[0].symbol, 'MSFT');
  assert.equal(searchSymbols('t')[0].symbol, 'T', 'an exact ticker beats names that merely contain the letter');
  assert.deepEqual(searchSymbols(''), []);
  assert.deepEqual(searchSymbols('   '), []);
  assert.ok(searchSymbols('a', 7).length <= 7);
  for (const hit of searchSymbols('warrant', 20)) assert.doesNotMatch(hit.name, /\bwarrants?\b/i);
});

test('money and percentages read the way people expect', () => {
  const { money, pct, signedMoney, dir, plural, price } = format;
  assert.equal(money(1234.5), '$1,234.50');
  assert.equal(money(-12.3), '−$12.30');
  assert.equal(money(null), '—');
  assert.equal(money(NaN), '—');
  assert.equal(price(0.1234), '$0.1234');
  assert.equal(price(12), '$12.00');
  assert.equal(signedMoney(5), '+$5.00');
  assert.equal(signedMoney(-5), '−$5.00');
  assert.equal(signedMoney(0), '$0.00');
  assert.equal(signedMoney(0.001), '$0.00', 'a fraction of a cent is not a gain');
  assert.equal(pct(0.1234), '+12.34%');
  assert.equal(pct(-0.05), '−5.00%');
  assert.equal(pct(0), '0.00%');
  assert.equal(pct(-0.00001), '0.00%', 'no "minus zero"');
  assert.equal(pct(null), '—');
  assert.equal(dir(0.01), 'up');
  assert.equal(dir(-0.01), 'down');
  assert.equal(dir(0), 'flat');
  assert.equal(dir(0.00001), 'flat');
  assert.equal(format.dateLong(Date.parse('2027-01-01T05:00:00Z')), 'January 1, 2027', 'midnight in New York is January 1 wherever you are');
  assert.equal(plural(1, 'fund'), '1 fund');
  assert.equal(plural(3, 'fund'), '3 funds');
  assert.equal(plural(2, 'match', 'matches'), '2 matches');
});

test('rate limiter allows a burst, then asks for patience, then recovers', async () => {
  const { rateLimiter } = await import('../server/http.js');
  let clock = 1_000_000;
  const check = rateLimiter({ max: 3, windowMs: 60_000, now: () => clock });
  assert.deepEqual([check('a'), check('a'), check('a')], [0, 0, 0]);
  assert.equal(check('a'), 60, 'the fourth call is told how long to wait');
  assert.equal(check('b'), 0, 'other visitors are unaffected');
  clock += 30_000;
  assert.equal(check('a'), 30);
  clock += 30_001;
  assert.equal(check('a'), 0, 'a new window starts clean');
});

test('the visitor address comes from the proxy, not from what the visitor claims', async () => {
  const { clientIp } = await import('../server/http.js');
  const req = (xff, remote = '10.0.0.2') => ({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: remote } });
  assert.equal(clientIp(req('203.0.113.9')), '203.0.113.9');
  assert.equal(clientIp(req('1.2.3.4, 203.0.113.9')), '203.0.113.9', 'a forged first entry is ignored');
  assert.equal(clientIp(req('')), '10.0.0.2');
  assert.equal(clientIp(req(' , ')), '10.0.0.2');
});
