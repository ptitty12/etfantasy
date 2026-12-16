import path from 'node:path';
import { fileURLToPath } from 'node:url';

const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== '' ? Number(v) : d);

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data-local');

export const PORT = num(process.env.PORT, 3000);

/** Cash every fund starts with. */
export const STARTING_CASH = num(process.env.STARTING_CASH, 1000);
/** How many funds one manager may list. */
export const MAX_FUNDS_PER_USER = num(process.env.MAX_FUNDS_PER_USER, 3);
export const MAX_HOLDINGS = 50;
/** A manager may undo a launch for this long. After that the fund is permanent. */
export const UNDO_WINDOW_MS = num(process.env.UNDO_WINDOW_MINUTES, 30) * 60_000;
/** When set, signing up requires this code. Keeps strangers out of a public site. */
export const INVITE_CODE = (process.env.INVITE_CODE || '').trim();
/** Username that is always the commissioner. Otherwise the first account is. */
export const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
/** Every fund is measured against this symbol from its own launch moment. */
export const BENCHMARK = 'SPY';
export const BENCHMARK_NAME = 'S&P 500';

/**
 * The day the season starts (midnight in New York). Until then the site tells everyone that
 * funds begin the season with that day's cost basis. When it arrives, every fund launched
 * before it is restarted at the last close before the season (see season.js).
 */
const seasonDay = /^\d{4}-\d{2}-\d{2}$/.test((process.env.SEASON_START || '').trim()) ? process.env.SEASON_START.trim() : '2027-01-01';
export const SEASON = { year: Number(seasonDay.slice(0, 4)), startsAt: Date.parse(`${seasonDay}T00:00:00-05:00`) };

export const SESSION_DAYS = 365;
export const RESET_LINK_HOURS = 48;
