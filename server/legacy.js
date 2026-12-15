// Funds carried over from before this app existed (data/legacy-funds.json).
// Each is loaded exactly once, with its original entry prices and start date,
// and belongs to an archive account that nobody can sign in to.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { q, tx } from './db.js';
import { getSymbol } from './symbols.js';

/** Any password hash starting with "!" can never match, so the account has no login. */
export const ARCHIVE = '!archive';
const isArchive = (user) => !!user && user.pass_hash.startsWith('!');

/** The archive account that should own a carried-over fund, created if needed. */
function archiveAccount(f, createdAt) {
  const found = q('SELECT id, pass_hash FROM users WHERE username = ?').get(f.username);
  if (found) return isArchive(found) ? found.id : null; // a real person took that username: leave it alone
  const info = q('INSERT INTO users (username, display_name, pass_hash, recovery_hash, color, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)').run(
    f.username, f.displayName, ARCHIVE, ARCHIVE, f.color, createdAt,
  );
  return info.lastInsertRowid;
}

/** Keep a fund loaded by an earlier version in step with the file: its name and its archive owner. */
function syncExisting(f, createdAt) {
  const fund = q('SELECT id, user_id FROM funds WHERE ticker = ? AND legacy = 1').get(f.ticker);
  if (!fund) return; // removed by the commissioner
  q('UPDATE funds SET name = ? WHERE id = ?').run(f.name, fund.id);
  const owner = q('SELECT id, username, pass_hash FROM users WHERE id = ?').get(fund.user_id);
  if (owner.username === f.username && isArchive(owner)) return;
  if (isArchive(owner) && !q('SELECT 1 FROM users WHERE username = ?').get(f.username)) {
    q('UPDATE users SET username = ?, pass_hash = ?, recovery_hash = ? WHERE id = ?').run(f.username, ARCHIVE, ARCHIVE, owner.id);
    return;
  }
  const archive = archiveAccount(f, createdAt);
  if (archive) q('UPDATE funds SET user_id = ? WHERE id = ?').run(archive, fund.id);
}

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
    tx(() => {
      if (q('SELECT 1 FROM imported WHERE key = ?').get(f.key)) return syncExisting(f, createdAt);
      q('INSERT INTO imported (key, at) VALUES (?, ?)').run(f.key, now);
      if (q('SELECT 1 FROM funds WHERE ticker = ?').get(f.ticker)) return;
      const owner = archiveAccount(f, createdAt);
      if (!owner) return;
      const fund = q('INSERT INTO funds (user_id, ticker, name, thesis, color, starting_cash, bench_entry, created_at, legacy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)').run(
        owner, f.ticker, f.name, '', f.color, file.startingCash, file.benchEntry, createdAt,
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
