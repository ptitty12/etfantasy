// Accounts: username + password, a year-long session cookie, and two ways
// back in when someone forgets: their recovery code, or a one-time reset
// link from the commissioner.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { ADMIN_USERNAME, INVITE_CODE, RESET_LINK_HOURS, SESSION_DAYS } from './config.js';
import { q, tx } from './db.js';
import { HttpError } from './http.js';

const scrypt = promisify(crypto.scrypt);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const COOKIE = 'etf_session';
const AVATAR_COLORS = ['#257de0', '#f47230', '#00b894', '#6a4ce2', '#ee7fac', '#008a17', '#ec4647', '#f2a600'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `s1$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [, saltHex, keyHex] = String(stored).split('$');
  if (!saltHex || !keyHex) return false;
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), 64);
  const want = Buffer.from(keyHex, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}

function newRecoveryCode() {
  const bytes = crypto.randomBytes(16);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return chars.match(/.{4}/g).join('-');
}
const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function checkUsername(username) {
  const u = String(username || '').trim();
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(u)) throw new HttpError(400, 'Usernames are 3 to 20 letters, numbers or underscores.');
  return u;
}
function checkPassword(password) {
  const p = String(password || '');
  if (p.length < 6) throw new HttpError(400, 'Passwords need at least 6 characters.');
  if (p.length > 200) throw new HttpError(400, 'That password is too long.');
  return p;
}
function checkDisplayName(name, fallback) {
  const n = String(name || '').replace(/\s+/g, ' ').trim() || fallback;
  if (n.length > 30) throw new HttpError(400, 'Display names can be up to 30 characters.');
  return n;
}

// --- Rate limiting, in memory. Enough to stop password guessing. ---
const attempts = new Map();
function limit(key, max, windowMs) {
  const now = Date.now();
  let a = attempts.get(key);
  if (!a || a.resetAt < now) a = { count: 0, resetAt: now + windowMs };
  a.count += 1;
  attempts.set(key, a);
  if (a.count > max) throw new HttpError(429, 'Too many tries. Wait a few minutes and try again.');
}
setInterval(() => {
  const now = Date.now();
  for (const [k, a] of attempts) if (a.resetAt < now) attempts.delete(k);
}, 600_000).unref();

// --- Sessions ---
function startSession(res, req, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const maxAge = SESSION_DAYS * 86400;
  q('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(token), userId, now, now + maxAge * 1000);
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

function sessionToken(req) {
  const m = /(?:^|;\s*)etf_session=([^;]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}

export function publicUser(u) {
  return u && { id: u.id, username: u.username, displayName: u.display_name, color: u.color, isAdmin: !!u.is_admin, joinedAt: u.created_at };
}

/** The signed-in user row, or null. */
export function currentUser(req) {
  const token = sessionToken(req);
  if (!token) return null;
  const row = q('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?').get(sha(token), Date.now());
  return row || null;
}

export function requireUser(req) {
  const user = currentUser(req);
  if (!user) throw new HttpError(401, 'Sign in to continue.');
  return user;
}

export function requireAdmin(req) {
  const user = requireUser(req);
  if (!user.is_admin) throw new HttpError(403, 'Only the commissioner can do that.');
  return user;
}

export function commissioner() {
  return publicUser(q('SELECT * FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1').get());
}

// --- Flows ---
export async function signup(req, res, body, ip) {
  limit(`signup:${ip}`, 10, 3600_000);
  const username = checkUsername(body.username);
  const password = checkPassword(body.password);
  const displayName = checkDisplayName(body.displayName, username);
  if (INVITE_CODE && String(body.inviteCode || '').trim().toLowerCase() !== INVITE_CODE.toLowerCase()) {
    throw new HttpError(403, 'That league code is not right. Ask whoever invited you.');
  }
  if (q('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'That username is taken.');

  const passHash = await hashPassword(password);
  const recoveryCode = newRecoveryCode();
  const user = tx(() => {
    if (q('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'That username is taken.');
    const count = q('SELECT COUNT(*) AS n FROM users').get().n;
    // The first real person to sign up runs the league; archive accounts do not count.
    const real = q("SELECT COUNT(*) AS n FROM users WHERE pass_hash NOT LIKE '!%'").get().n;
    const isAdmin = ADMIN_USERNAME ? username.toLowerCase() === ADMIN_USERNAME : real === 0;
    const info = q('INSERT INTO users (username, display_name, pass_hash, recovery_hash, color, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      username, displayName, passHash, sha(normalizeCode(recoveryCode)), AVATAR_COLORS[count % AVATAR_COLORS.length], isAdmin ? 1 : 0, Date.now(),
    );
    return q('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  });
  startSession(res, req, user.id);
  return { user: publicUser(user), recoveryCode };
}

export async function login(req, res, body, ip) {
  const username = String(body.username || '').trim();
  limit(`login-ip:${ip}`, 60, 600_000);
  // Nothing that is not a possible username reaches the limiter's memory or the database.
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) throw new HttpError(401, 'That username and password do not match.');
  limit(`login:${ip}:${username.toLowerCase()}`, 10, 600_000);
  const user = q('SELECT * FROM users WHERE username = ?').get(username);
  const ok = user && (await verifyPassword(String(body.password || ''), user.pass_hash));
  if (!ok) throw new HttpError(401, 'That username and password do not match.');
  startSession(res, req, user.id);
  return { user: publicUser(user) };
}

export function logout(req, res) {
  const token = sessionToken(req);
  if (token) q('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  return { ok: true };
}

/** Set a new password with either a recovery code or a commissioner reset link. */
export async function resetPassword(req, res, body, ip) {
  limit(`reset:${ip}`, 10, 600_000);
  const password = checkPassword(body.newPassword);
  let user;
  if (body.token) {
    const row = q('SELECT * FROM reset_tokens WHERE token_hash = ? AND expires_at > ?').get(sha(String(body.token)), Date.now());
    if (!row) throw new HttpError(400, 'That reset link has expired or was already used. Ask for a new one.');
    user = q('SELECT * FROM users WHERE id = ?').get(row.user_id);
  } else {
    user = q('SELECT * FROM users WHERE username = ?').get(String(body.username || '').trim().slice(0, 40));
    const code = normalizeCode(body.recoveryCode);
    const want = Buffer.from(String(user?.recovery_hash || ''));
    const got = Buffer.from(sha(code));
    // Archive accounts have no real recovery hash, so they can never match.
    const match = user && !user.pass_hash.startsWith('!') && code.length === 16 && want.length === got.length && crypto.timingSafeEqual(got, want);
    if (!match) throw new HttpError(400, 'That username and recovery code do not match.');
  }
  if (!user) throw new HttpError(400, 'That account no longer exists.');
  const passHash = await hashPassword(password);
  // A used recovery code is spent, so hand back a fresh one.
  const recoveryCode = newRecoveryCode();
  tx(() => {
    q('UPDATE users SET pass_hash = ?, recovery_hash = ? WHERE id = ?').run(passHash, sha(normalizeCode(recoveryCode)), user.id);
    q('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    q('DELETE FROM reset_tokens WHERE user_id = ?').run(user.id);
  });
  startSession(res, req, user.id);
  return { user: publicUser(user), recoveryCode };
}

/** Change a password from Settings. Every other device is signed out; this one stays in. */
export async function changePassword(user, body, req) {
  if (!(await verifyPassword(String(body.currentPassword || ''), user.pass_hash))) throw new HttpError(400, 'Your current password is not right.');
  const passHash = await hashPassword(checkPassword(body.newPassword));
  const token = req && sessionToken(req);
  tx(() => {
    q('UPDATE users SET pass_hash = ? WHERE id = ?').run(passHash, user.id);
    q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, token ? sha(token) : '');
    q('DELETE FROM reset_tokens WHERE user_id = ?').run(user.id);
  });
  return { ok: true };
}

export async function regenerateRecoveryCode(user, body) {
  if (!(await verifyPassword(String(body.password || ''), user.pass_hash))) throw new HttpError(400, 'Your password is not right.');
  const recoveryCode = newRecoveryCode();
  q('UPDATE users SET recovery_hash = ? WHERE id = ?').run(sha(normalizeCode(recoveryCode)), user.id);
  return { recoveryCode };
}

export function updateProfile(user, body) {
  const displayName = checkDisplayName(body.displayName, user.username);
  const color = AVATAR_COLORS.includes(body.color) ? body.color : user.color;
  q('UPDATE users SET display_name = ?, color = ? WHERE id = ?').run(displayName, color, user.id);
  return { user: publicUser(q('SELECT * FROM users WHERE id = ?').get(user.id)) };
}

/** Commissioner only: a one-time link that lets a member choose a new password. */
export function createResetLink(userId) {
  const target = q('SELECT * FROM users WHERE id = ?').get(Number(userId));
  if (!target) throw new HttpError(404, 'No such member.');
  if (target.pass_hash.startsWith('!')) throw new HttpError(400, 'That is an archive account. Nobody signs in to it.');
  const token = crypto.randomBytes(24).toString('base64url');
  q('DELETE FROM reset_tokens WHERE user_id = ?').run(target.id);
  q('INSERT INTO reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha(token), target.id, Date.now() + RESET_LINK_HOURS * 3600_000);
  return { token, username: target.username, hours: RESET_LINK_HOURS };
}

export const avatarColors = AVATAR_COLORS;

// Housekeeping.
setInterval(() => {
  q('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  q('DELETE FROM reset_tokens WHERE expires_at < ?').run(Date.now());
}, 6 * 3600_000).unref();
