// Draws the home-screen icons (public/apple-touch-icon.png, icon-192.png, icon-512.png)
// from the same shapes as public/favicon.svg. No dependencies: `node scripts/build-icons.js`.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const BG = [0x1d, 0x1d, 0x1f];
const LINE = [0xf5, 0xf5, 0xf7];
const DOT = [0x30, 0xd1, 0x58];
// The mark, on the favicon's 32-unit grid.
const PATH = [[7.5, 21.5], [12.7, 15.5], [16.7, 18.9], [24.5, 9.5]];
const STROKE = 1.3;
const DOT_AT = [24.5, 9.5];
const DOT_R = 2.4;
const FILL = 0.8; // phones round the corners themselves, so keep the mark clear of the edge

function toSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function colorAt(u, v) {
  // Shrink the mark about the center of the 32-unit grid.
  const x = 16 + (u - 16) / FILL;
  const y = 16 + (v - 16) / FILL;
  if (Math.hypot(x - DOT_AT[0], y - DOT_AT[1]) <= DOT_R) return DOT;
  for (let i = 0; i < PATH.length - 1; i++) if (toSegment(x, y, PATH[i], PATH[i + 1]) <= STROKE) return LINE;
  return BG;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([head, body, crc]);
}

function png(size) {
  const SS = 4; // samples per pixel edge, for smooth edges
  const rows = Buffer.alloc(size * (size * 3 + 1));
  for (let py = 0; py < size; py++) {
    const row = py * (size * 3 + 1);
    rows[row] = 0;
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = colorAt(((px + (sx + 0.5) / SS) / size) * 32, ((py + (sy + 0.5) / SS) / size) * 32);
          sum[0] += c[0];
          sum[1] += c[1];
          sum[2] += c[2];
        }
      }
      for (let k = 0; k < 3; k++) rows[row + 1 + px * 3 + k] = Math.round(sum[k] / (SS * SS));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const [name, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
  fs.writeFileSync(path.join(OUT, name), png(size));
  console.log(`wrote public/${name} (${size}x${size})`);
}
