// Funds carried over from before this app existed (data/legacy-funds.json).
// Each is loaded exactly once, with its original entry prices and start date.
// Owners who have no account yet get a placeholder; signing up with that
// username claims it.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { q, tx } from './db.js';
import { getSymbol } from './symbols.js';

export const UNCLAIMED = '!unclaimed';

export function importLegacyFunds() {
  let file;
  try {
    file = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'legacy-funds.json'), 'utf8'));
  } catch {
    return;
  }
  const createdAt = Date.parse(file.createdAt);
  const now = Date.now();
  for (const f of file.funds || []) {
    if (q('SELECT 1 FROM imported WHERE key = ?').get(f.key)) continue; // loaded before, even if since removed
    tx(() => {
      q('INSERT INTO imported (key, at) VALUES (?, ?)').run(f.key, now);
      if (q('SELECT 1 FROM funds WHERE ticker = ?').get(f.ticker)) return;
      let owner = q('SELECT id FROM users WHERE username = ?').get(f.username);
      if (!owner) {
        const info = q('INSERT INTO users (username, display_name, pass_hash, recovery_hash, color, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)').run(
          f.username, f.displayName, UNCLAIMED, UNCLAIMED, f.color, createdAt,
        );
        owner = { id: info.lastInsertRowid };
      }
      const fund = q('INSERT INTO funds (user_id, ticker, name, thesis, color, starting_cash, bench_entry, created_at, legacy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)').run(
        owner.id, f.ticker, f.name, '', f.color, file.startingCash, file.benchEntry, createdAt,
      );
      for (const [symbol, entry, dollars] of f.holdings) {
        // split_checked_at = now: the carried-over share counts are already current.
        q('INSERT INTO holdings (fund_id, symbol, name, weight, cost, entry_price, shares, split_checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
          fund.lastInsertRowid, symbol, getSymbol(symbol)?.n || symbol, (dollars / file.startingCash) * 100, dollars, entry, dollars / entry, now,
        );
      }
      console.log(`[legacy] loaded ${f.name}`);
    });
  }
}
