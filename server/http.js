// A very small HTTP toolkit: routes with :params, JSON in and out, static files.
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

/** Register a handler: route('GET', '/api/funds/:ticker', async (ctx) => data). */
export function route(method, pattern, handler) {
  const keys = [];
  const source = pattern.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)'));
  routes.push({ method, regex: new RegExp(`^${source}$`), keys, handler });
}

async function readJson(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 200_000) throw new HttpError(413, 'That request is too large.');
    chunks.push(chunk);
  }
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
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res, publicDir, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  let file = path.join(publicDir, rel);
  if (!file.startsWith(publicDir + path.sep)) return false;
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    if (path.extname(rel)) return false;
    file = path.join(publicDir, 'index.html'); // the app handles its own pages
  }
  res.setHeader('Cache-Control', file.includes(`${path.sep}vendor${path.sep}`) ? 'public, max-age=604800' : 'no-cache');
  send(req, res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
  return true;
}

export function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

export function createHandler({ publicDir }) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://local');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    try {
      if (url.pathname.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.regex.exec(url.pathname);
          if (!m) continue;
          const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
          const body = await readJson(req);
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
