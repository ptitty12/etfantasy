// Rebuilds data/symbols.json, the snapshot of every US-listed stock and ETF
// that ships with the app. Run with: npm run symbols
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/config.js';
import { fetchSymbolDirectory } from '../server/symbols.js';

const rows = await fetchSymbolDirectory();
const file = path.join(ROOT, 'data', 'symbols.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(rows));
const etfs = rows.filter((r) => r[3]).length;
console.log(`Wrote ${rows.length} listings (${rows.length - etfs} stocks, ${etfs} ETFs) to ${path.relative(ROOT, file)}`);
