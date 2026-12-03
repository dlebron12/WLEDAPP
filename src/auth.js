// Password hashing (scrypt, built into Node) and cookie-based sessions.
const crypto = require('crypto');
const q = require('./db');

const SESSION_COOKIE = 'sid';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Used when the username doesn't exist, so the response takes as long as a real check.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

function parseCookies(header = '') {
  return Object.fromEntries(
    header.split(';').map((p) => p.trim().split('=')).filter(([k]) => k)
      .map(([k, ...v]) => [k, decodeURIComponent(v.join('='))])
  );
}

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  q.insertSession.run(token, userId, Date.now() + SESSION_TTL_MS);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_TTL_MS,
  });
}

function destroySession(req, res) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) q.deleteSession.run(token);
  res.clearCookie(SESSION_COOKIE);
}

// Attaches req.user if the request carries a valid session cookie.
function loadUser(req, _res, next) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) {
    const session = q.findSession.get(token, Date.now());
    if (session) {
      req.user = q.findUserById.get(session.user_id);
      req.sessionToken = token;
    }
  }
  next();
}

// ---------- Sign-in lockout ----------
// After MAX_FAILED_LOGINS wrong passwords in a row, the account is locked for LOCK_MS: even the
// right password is refused until then. A password reset (recovery code) unlocks it at once.
const MAX_FAILED_LOGINS = 3;
const LOCK_MS = 15 * 60 * 1000; // 15 minutes

// Usernames that don't exist get the same counting in memory, so the replies can't be used to
// find out which usernames have accounts.
const unknownFailures = new Map(); // lower-case username -> { count, lockedUntil }

function minutesLeft(until) {
  return Math.max(1, Math.ceil((until - Date.now()) / 60000));
}

function lockedMessage(until) {
  const m = minutesLeft(until);
  return `This account is locked after ${MAX_FAILED_LOGINS} incorrect sign-ins. Try again in ${m} minute${m === 1 ? '' : 's'}, ` +
    'or tap **Forgot password?** to reset it.';
}

// Returns the time the account is locked until, or 0.
function lockedUntil(user, username) {
  if (user) return user.locked_until && user.locked_until > Date.now() ? user.locked_until : 0;
  const u = unknownFailures.get(username.toLowerCase());
  return u && u.lockedUntil > Date.now() ? u.lockedUntil : 0;
}

// Counts a wrong password. Returns { lockedUntil } once the limit is reached, else { left }.
function recordFailure(user, username) {
  let count;
  if (user) {
    count = q.recordFailedLogin.get(user.id).failed_logins;
  } else {
    const key = username.toLowerCase();
    const u = unknownFailures.get(key) || { count: 0, lockedUntil: 0 };
    count = u.count = u.count + 1;
    unknownFailures.set(key, u);
    if (unknownFailures.size > 10000) unknownFailures.delete(unknownFailures.keys().next().value);
  }
  if (count < MAX_FAILED_LOGINS) return { left: MAX_FAILED_LOGINS - count };
  const until = Date.now() + LOCK_MS;
  if (user) q.lockUser.run(until, user.id);
  else Object.assign(unknownFailures.get(username.toLowerCase()), { count: 0, lockedUntil: until });
  return { lockedUntil: until };
}

function clearFailures(user) {
  q.clearFailedLogins.run(user.id);
}

// ---------- Recovery codes ----------
// A recovery code is 16 random letters and digits (about 80 bits), shown once, e.g. "K7QM-2XPD-9RTA-4HWE".
// Only its hash is stored. Characters that are easy to mix up (0/O, 1/I/L) are left out.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newRecoveryCode() {
  const bytes = crypto.randomBytes(16);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return chars.match(/.{4}/g).join('-');
}

// Codes are compared without dashes, spaces or case.
const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Terminal reset codes: for an account with no recovery code (or a lost one), the person who runs
// the app can get a one-time code printed in the terminal window where the app is running. It
// works for 15 minutes. Only someone with that computer can see it.
const TERMINAL_CODE_MS = 15 * 60 * 1000;
const terminalCodes = new Map(); // user id -> { hash, expires }

function issueTerminalCode(user) {
  const code = String(crypto.randomInt(0, 100000000)).padStart(8, '0');
  terminalCodes.set(user.id, { hash: hashPassword(code), expires: Date.now() + TERMINAL_CODE_MS });
  console.log(`\n[password reset] Reset code for "${user.username}": ${code.slice(0, 4)} ${code.slice(4)}` +
    ' (works once, for 15 minutes). Ignore this if you did not ask for it.\n');
}

// Checks a recovery code or terminal reset code. A terminal code works only once.
function checkResetCode(user, code) {
  const clean = normalizeCode(code);
  if (!clean) return false;
  const t = terminalCodes.get(user.id);
  if (t && t.expires > Date.now() && /^\d{8}$/.test(clean) && verifyPassword(clean, t.hash)) {
    terminalCodes.delete(user.id);
    return true;
  }
  return Boolean(user.recovery_hash) && verifyPassword(clean, user.recovery_hash);
}

// Wrong reset codes lock resets the same way: 3 in a row, 15 minutes.
function resetLockedUntil(user) {
  return user.reset_locked_until && user.reset_locked_until > Date.now() ? user.reset_locked_until : 0;
}
function recordResetFailure(user) {
  const count = q.recordFailedReset.get(user.id).reset_failures;
  if (count < MAX_FAILED_LOGINS) return { left: MAX_FAILED_LOGINS - count };
  const until = Date.now() + LOCK_MS;
  q.lockResets.run(until, user.id);
  return { lockedUntil: until };
}

module.exports = {
  hashPassword, verifyPassword, DUMMY_HASH, createSession, destroySession, loadUser,
  MAX_FAILED_LOGINS, LOCK_MS, minutesLeft, lockedMessage, lockedUntil, recordFailure, clearFailures,
  newRecoveryCode, normalizeCode, issueTerminalCode, checkResetCode, resetLockedUntil, recordResetFailure,
};
