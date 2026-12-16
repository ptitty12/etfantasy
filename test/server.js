// Boots the real server in this process on a spare port, with a throwaway
// database and the fake price feed. Import this before anything from server/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { installFakeFeed } from './fake-feed.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etfantasy-test-'));
process.env.DATA_DIR = dir;
process.env.PORT = '0';
process.env.SEASON_START = '2099-01-01'; // far off: the tests start the season themselves
delete process.env.INVITE_CODE;
delete process.env.ADMIN_USERNAME;
installFakeFeed();

const { server } = await import('../server/index.js');
if (!server.listening) await once(server, 'listening');
export const base = `http://127.0.0.1:${server.address().port}`;
export const dataDir = dir;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});

/** A browser-like client that remembers its session cookie. */
export function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, data, text, headers: res.headers };
  };
  return {
    get: (url) => call('GET', url),
    post: (url, body = {}) => call('POST', url, body),
    del: (url) => call('DELETE', url),
    get cookie() {
      return cookie;
    },
  };
}
