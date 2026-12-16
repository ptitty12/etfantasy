// A dated copy of the database once a day, kept beside it in DATA_DIR/backups.
// Restoring is copying one of these over etfantasy.db while the server is stopped.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { db } from './db.js';

const DIR = path.join(DATA_DIR, 'backups');
const KEEP = Math.max(1, Number(process.env.BACKUPS_TO_KEEP) || 14);
const name = (date) => `etfantasy-${date.toISOString().slice(0, 10)}.db`;

/** Write today's copy unless it already exists, then drop the oldest beyond KEEP. Returns the file written, or null. */
export function backupIfDue(now = new Date()) {
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, name(now));
  if (fs.existsSync(file)) return null;
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  // A consistent snapshot, even while the app is writing.
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  fs.renameSync(tmp, file);
  const old = fs.readdirSync(DIR).filter((f) => /^etfantasy-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -KEEP);
  for (const f of old) fs.rmSync(path.join(DIR, f), { force: true });
  return file;
}

export function startBackups() {
  const run = () => {
    try {
      const file = backupIfDue();
      if (file) console.log(`[backup] saved ${path.basename(file)}`);
    } catch (err) {
      console.error('[backup] failed:', err.message);
    }
  };
  setTimeout(run, 10_000).unref();
  setInterval(run, 3 * 3600_000).unref();
}
