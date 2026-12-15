// The stock universe: every security listed on a US exchange, from the
// NASDAQ Trader symbol directory (free, no key). A snapshot ships in the
// repo so the app works offline; the server refreshes it weekly.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ROOT } from './config.js';

const SOURCES = {
  nasdaq: 'https://www.nasdaqtrader.com/dynamic/symdir/nasdaqlisted.txt',
  other: 'https://www.nasdaqtrader.com/dynamic/symdir/otherlisted.txt',
};
const EXCHANGES = { Q: 'NASDAQ', N: 'NYSE', A: 'NYSE American', P: 'NYSE Arca', Z: 'Cboe', V: 'IEX' };
const SNAPSHOT = path.join(ROOT, 'data', 'symbols.json');
const CACHE = path.join(DATA_DIR, 'symbols.json');
const WEEK = 7 * 24 * 3600_000;

// Not stocks: warrants, rights, units, preferreds, notes.
const NOT_A_STOCK = /\bwarrants?\b|\brights?\b|\bunits?\b|preferred|\bpfd\b|\bnotes?\b|debenture|\bbonds?\b|subordinated|depositary sh.*(series|pfd|perp)/i;

// Household names. They rank first in search and fill the "popular" shelf.
export const POPULAR = [
  'AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA', 'BRK.B', 'AVGO', 'JPM', 'LLY', 'V', 'WMT', 'XOM', 'MA', 'COST',
  'NFLX', 'ORCL', 'HD', 'PG', 'JNJ', 'BAC', 'KO', 'PLTR', 'AMD', 'CRM', 'DIS', 'MCD', 'PEP', 'NKE', 'SBUX', 'UBER', 'ABNB',
  'COIN', 'HOOD', 'GME', 'AMC', 'RBLX', 'SNAP', 'SPOT', 'SHOP', 'PYPL', 'INTC', 'IBM', 'BA', 'F', 'GM', 'T', 'VZ', 'CMG',
  'LULU', 'DKNG', 'RIVN', 'SOFI', 'MSTR', 'ARM', 'SNOW', 'CRWD', 'PANW', 'ADBE', 'QCOM', 'MU', 'TSM', 'ASML', 'BABA', 'UNH',
  'PFE', 'MRNA', 'CVX', 'GS', 'MS', 'C', 'WFC', 'AXP', 'CAT', 'DE', 'GE', 'LMT', 'RTX', 'UPS', 'FDX', 'DAL', 'UAL', 'AAL',
  'TGT', 'LOW', 'CVS', 'DPZ', 'YUM', 'EA', 'TTWO', 'ROKU', 'PINS', 'RDDT', 'DASH', 'LYFT', 'ZM', 'SPY', 'QQQ', 'VOO', 'IWM',
];
const popularRank = new Map(POPULAR.map((s, i) => [s, i]));

let list = []; // { s: symbol, n: name, x: exchange, e: isEtf, S: upper symbol, N: upper name }
let bySymbol = new Map();

function cleanName(raw) {
  let n = raw
    .replace(/\s+-\s+(Class [A-Z] )?(Common Stock|Capital Stock|Ordinary Shares?|Common Shares?)$/i, (m, cls) => (cls ? ` ${cls.trim()}` : ''))
    .replace(/\s+(Common Stock|Ordinary Shares?|Common Shares?)(,.*)?$/i, '')
    .replace(/\s+-\s+American Deposit[ao]ry Sh.*$/i, ' ADR')
    .replace(/\s+American Deposit[ao]ry Sh.*$/i, ' ADR')
    .replace(/\s+\(?(each )?represent(ing|s).*$/i, '')
    .replace(/,?\s+(par value|no par|\$0\.\d+).*$/i, '')
    .replace(/\s+-$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (n.length > 60) n = n.slice(0, 59).trimEnd() + '…';
  return n || raw;
}

function parse(text, kind) {
  const lines = text.split(/\r?\n/);
  const head = lines[0].split('|');
  const col = (name) => head.indexOf(name);
  const iSym = col(kind === 'nasdaq' ? 'Symbol' : 'ACT Symbol');
  const iName = col('Security Name');
  const iTest = col('Test Issue');
  const iEtf = col('ETF');
  const iExch = col('Exchange');
  const out = [];
  for (const line of lines.slice(1)) {
    const f = line.split('|');
    if (f.length < head.length || f[iTest] !== 'N') continue;
    const symbol = f[iSym].trim();
    const rawName = f[iName].trim();
    if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(symbol)) continue; // drops preferreds ($), when-issued, etc.
    const etf = f[iEtf] === 'Y';
    if (!etf && NOT_A_STOCK.test(rawName)) continue;
    out.push([symbol, cleanName(rawName), kind === 'nasdaq' ? 'Q' : f[iExch], etf ? 1 : 0]);
  }
  return out;
}

/** Download the full directory. Returns rows of [symbol, name, exchange, isEtf]. */
export async function fetchSymbolDirectory() {
  const get = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return res.text();
  };
  const [a, b] = await Promise.all([get(SOURCES.nasdaq), get(SOURCES.other)]);
  const seen = new Set();
  const rows = [...parse(a, 'nasdaq'), ...parse(b, 'other')].filter((r) => !seen.has(r[0]) && seen.add(r[0]));
  if (rows.length < 3000) throw new Error(`Symbol directory looks wrong: only ${rows.length} rows`);
  return rows.sort((x, y) => (x[0] < y[0] ? -1 : 1));
}

function install(rows) {
  list = rows.map(([s, n, x, e]) => ({ s, n, x: EXCHANGES[x] || x, e: !!e, S: s, N: n.toUpperCase() }));
  bySymbol = new Map(list.map((r) => [r.s, r]));
}

function readRows(file) {
  try {
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(rows) && rows.length > 3000 ? rows : null;
  } catch {
    return null;
  }
}

async function refresh() {
  try {
    const rows = await fetchSymbolDirectory();
    fs.writeFileSync(CACHE, JSON.stringify(rows));
    install(rows);
    console.log(`[symbols] refreshed: ${rows.length} listings`);
  } catch (err) {
    console.warn(`[symbols] refresh failed, keeping ${list.length} listings: ${err.message}`);
  }
}

/** Load the newest list we have, then keep it fresh in the background. */
export function initSymbols() {
  let age = Infinity;
  let rows = null;
  try {
    age = Date.now() - fs.statSync(CACHE).mtimeMs;
    rows = readRows(CACHE);
  } catch {
    /* no cache yet */
  }
  if (!rows) {
    rows = readRows(SNAPSHOT) || [];
    age = Infinity;
  }
  install(rows);
  console.log(`[symbols] loaded ${list.length} listings`);
  if (age > WEEK) refresh();
  setInterval(refresh, WEEK).unref();
}

export const symbolCount = () => list.length;
export const getSymbol = (symbol) => bySymbol.get(String(symbol || '').toUpperCase());
const pub = (r) => ({ symbol: r.s, name: r.n, exchange: r.x, etf: r.e });

export function popularSymbols(limit = 24) {
  return POPULAR.map((s) => bySymbol.get(s)).filter(Boolean).slice(0, limit).map(pub);
}

/** Rank: exact ticker, ticker prefix, name starts with, a word starts with, name contains. */
export function searchSymbols(query, limit = 12) {
  const term = String(query || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!term) return [];
  const tickerish = term.replace(/[^A-Z.]/g, '');
  const hits = [];
  for (const r of list) {
    let score = -1;
    if (tickerish && r.S === tickerish) score = 0;
    else if (tickerish && r.S.startsWith(tickerish)) score = 10 + (r.S.length - tickerish.length);
    else if (r.N.startsWith(term)) score = 20;
    else if (term.length >= 2 && r.N.includes(' ' + term)) score = 30;
    else if (term.length >= 3 && r.N.includes(term)) score = 40;
    if (score < 0) continue;
    const pop = popularRank.get(r.s);
    if (pop !== undefined) score -= 8 - pop / 1000;
    if (r.e) score += 2;
    hits.push([score, r]);
  }
  hits.sort((a, b) => a[0] - b[0] || a[1].S.length - b[1].S.length || (a[1].S < b[1].S ? -1 : 1));
  return hits.slice(0, limit).map(([, r]) => pub(r));
}
