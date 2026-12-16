import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './config.js';

fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'etfantasy.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL,
    pass_hash     TEXT NOT NULL,
    recovery_hash TEXT NOT NULL,
    color         TEXT NOT NULL,
    is_admin      INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reset_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS funds (
    id            INTEGER PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ticker        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    thesis        TEXT NOT NULL DEFAULT '',
    color         TEXT NOT NULL,
    starting_cash REAL NOT NULL,
    bench_entry   REAL NOT NULL,
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS funds_user ON funds(user_id);

  CREATE TABLE IF NOT EXISTS holdings (
    id          INTEGER PRIMARY KEY,
    fund_id     INTEGER NOT NULL REFERENCES funds(id) ON DELETE CASCADE,
    symbol      TEXT NOT NULL,
    name        TEXT NOT NULL,
    weight      REAL NOT NULL,
    cost        REAL NOT NULL,
    entry_price REAL NOT NULL,
    shares      REAL NOT NULL,
    split_checked_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS holdings_fund ON holdings(fund_id);

  CREATE TABLE IF NOT EXISTS comments (
    id         INTEGER PRIMARY KEY,
    fund_id    INTEGER NOT NULL REFERENCES funds(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS comments_fund ON comments(fund_id);

  -- Last price we saw for each held symbol. Only a fallback for when the
  -- price feed is unreachable; live numbers come from memory.
  CREATE TABLE IF NOT EXISTS quotes (
    symbol     TEXT PRIMARY KEY,
    price      REAL NOT NULL,
    prev_close REAL,
    time       INTEGER,
    gmtoffset  INTEGER,
    updated_at INTEGER NOT NULL
  );
`);

// Columns added after the first release.
function addColumn(table, column, type) {
  const has = db.prepare('PRAGMA table_info(' + table + ')').all().some((c) => c.name === column);
  if (!has) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + type);
}
addColumn('holdings', 'split_checked_at', 'INTEGER');
addColumn('funds', 'legacy', 'INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE TABLE IF NOT EXISTS imported (key TEXT PRIMARY KEY, at INTEGER NOT NULL)');
// Which season a fund belongs to: set when it launches during a season, or when a warm-up
// fund is restarted at the season's start. Empty for warm-up funds still waiting for that.
addColumn('funds', 'season', 'INTEGER');
// What each fund looked like just before its season restart.
db.exec(`CREATE TABLE IF NOT EXISTS season_resets (
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE CASCADE,
  season  INTEGER NOT NULL,
  at      INTEGER NOT NULL,
  before  TEXT NOT NULL
)`);

const statements = new Map();

/** Prepared statement, cached by its SQL text. */
export function q(sql) {
  let s = statements.get(sql);
  if (!s) {
    s = db.prepare(sql);
    statements.set(sql, s);
  }
  return s;
}

/** Run a synchronous function inside one transaction. */
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
