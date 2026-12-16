// A very small HTTP toolkit: routes with :params, JSON in and out, static files.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const routes = [];

/** decodeURIComponent, but a mangled address is the caller's mistake (400), not ours (500). */
function decode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new HttpError(400, 'That address could not be read.');
  }
}

/** Register a handler: route('GET', '/api/funds/:ticker', async (ctx) => data). */
export function route(method, pattern, handler) {
  const keys = [];
  const source = pattern.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)'));
  routes.push({ method, regex: new RegExp(`^${source}$`), keys, handler });
}

const MAX_BODY = 200_000; // the most we accept
const MAX_DRAIN = 2_000_000; // the most we will read past that, just to answer politely

/**
 * The request body as JSON. A body that is too large is still read to its end (up to a
 * point) before we say so: answering part-way through an upload leaves the connection
 * with half a request in it, and the next request on that connection is never answered.
 * Past that point the connection is closed instead of being reused.
 */
async function readJson(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const tooLarge = (hangUp) => {
    if (hangUp) res.setHeader('Connection', 'close');
    return new HttpError(413, 'That request is too large.');
  };
  if (Number(req.headers['content-length']) > MAX_DRAIN) throw tooLarge(true);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_DRAIN) throw tooLarge(true);
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  if (size > MAX_BODY) throw tooLarge(false);
  if (!size) return {};
  if (!String(req.headers['content-type'] || '').includes('application/json')) throw new HttpError(415, 'Send JSON.');
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return body && typeof body === 'object' ? body : {};
  } catch {
    throw new HttpError(400, 'That request could not be read.');
  }
}

function send(req, res, status, body, type) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  const compressible = /json|text|javascript|svg/.test(type);
  if (compressible && buf.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    buf = zlib.gzipSync(buf);
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
  }
  res.setHeader('Content-Length', buf.length);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

const sendJson = (req, res, status, data) => send(req, res, status, JSON.stringify(data), 'application/json; charset=utf-8');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const COMPRESSIBLE = /json|text|javascript|svg/;
const files = new Map(); // path -> { mtimeMs, size, body, gzip, etag, type }

/** A file's bytes, gzipped once and fingerprinted, re-read only when it changes on disk. */
function load(file) {
  const stat = fs.statSync(file);
  let hit = files.get(file);
  if (!hit || hit.mtimeMs !== stat.mtimeMs || hit.size !== stat.size) {
    const body = fs.readFileSync(file);
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    hit = {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      body,
      type,
      gzip: COMPRESSIBLE.test(type) && body.length > 1024 ? zlib.gzipSync(body) : null,
      etag: `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 22)}"`,
    };
    files.set(file, hit);
  }
  return hit;
}

function serveStatic(req, res, publicDir, pathname) {
  let rel = decode(pathname);
  if (rel.includes('\0')) return false;
  if (rel.endsWith('/')) rel += 'index.html';
  let file = path.join(publicDir, rel);
  if (!file.startsWith(publicDir + path.sep)) return false;
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    if (path.extname(rel)) return false;
    file = path.join(publicDir, 'index.html'); // the app handles its own pages
  }
  const hit = load(file);
  // Pages, scripts and styles are checked against their fingerprint on every visit, so a
  // deploy shows up at once and an unchanged file costs one tiny 304. Icons and the
  // vendored library change rarely and may be kept for a week.
  const rarely = file.includes(`${path.sep}vendor${path.sep}`) || /\.(png|ico|svg)$/.test(file);
  res.setHeader('Cache-Control', rarely ? 'public, max-age=604800' : 'no-cache');
  res.setHeader('ETag', hit.etag);
  res.setHeader('Vary', 'Accept-Encoding');
  if (req.headers['if-none-match'] === hit.etag) {
    res.statusCode = 304;
    res.end();
    return true;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', hit.type);
  const gz = hit.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (gz) res.setHeader('Content-Encoding', 'gzip');
  const out = gz ? hit.gzip : hit.body;
  res.setHeader('Content-Length', out.length);
  res.end(req.method === 'HEAD' ? undefined : out);
  return true;
}

/**
 * The visitor's address. Behind the reverse proxy the socket is the proxy, and the
 * proxy appends the real address to X-Forwarded-For, so the entry it added (the last,
 * or further back with more proxies in front: TRUSTED_PROXIES) is the one to believe.
 * Anything earlier in the list was typed by the visitor and can be faked.
 */
const TRUSTED_PROXIES = Math.max(1, Number(process.env.TRUSTED_PROXIES) || 1);
export function clientIp(req) {
  const chain = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return chain[Math.max(0, chain.length - TRUSTED_PROXIES)] || req.socket.remoteAddress || 'unknown';
}

/** Allow `max` calls per key in each window. Returns a function: key -> seconds to wait (0 when allowed). */
export function rateLimiter({ max, windowMs, now = Date.now }) {
  const seen = new Map();
  const sweep = setInterval(() => {
    const t = now();
    for (const [k, v] of seen) if (v.resetAt <= t) seen.delete(k);
  }, Math.max(windowMs, 30_000));
  sweep.unref?.();
  return (key) => {
    const t = now();
    let v = seen.get(key);
    if (!v || v.resetAt <= t) seen.set(key, (v = { count: 0, resetAt: t + windowMs }));
    v.count += 1;
    return v.count > max ? Math.max(1, Math.ceil((v.resetAt - t) / 1000)) : 0;
  };
}

// Only what the pages need: our own files, and the web font.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function createHandler({ publicDir, apiPerMinute = 300 }) {
  const busy = rateLimiter({ max: apiPerMinute, windowMs: 60_000 });
  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    let url;
    try {
      url = new URL(req.url, 'http://local');
    } catch {
      return send(req, res, 400, 'Bad request', 'text/plain; charset=utf-8');
    }
    try {
      if (url.pathname.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
        const wait = url.pathname === '/api/health' ? 0 : busy(clientIp(req));
        if (wait) {
          res.setHeader('Retry-After', wait);
          throw new HttpError(429, 'Too many requests. Give it a minute.');
        }
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.regex.exec(url.pathname);
          if (!m) continue;
          const params = Object.fromEntries(r.keys.map((k, i) => [k, decode(m[i + 1])]));
          const body = await readJson(req, res);
          const data = await r.handler({ req, res, params, query: url.searchParams, body, ip: clientIp(req) });
          return sendJson(req, res, 200, data ?? { ok: true });
        }
        throw new HttpError(404, 'Not found.');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
      if (!serveStatic(req, res, publicDir, url.pathname)) send(req, res, 404, 'Not found', 'text/plain; charset=utf-8');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(`[error] ${req.method} ${url.pathname}:`, err);
      if (res.headersSent) return res.end();
      sendJson(req, res, status, { error: status === 500 ? 'Something went wrong on our side. Try again.' : err.message });
    }
  };
}
