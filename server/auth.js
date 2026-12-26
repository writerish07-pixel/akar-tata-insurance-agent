import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { db, getSetting, setSetting } from "./db.js";

const TOKEN_TTL_SECONDS = 60 * 60 * 12;

function jwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const existing = getSetting("jwtSecret");
  if (existing) return existing;
  const generated = randomBytes(32).toString("hex");
  setSetting("jwtSecret", generated);
  return generated;
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const actual = scryptSync(String(password || ""), salt, 64);
  const expected = Buffer.from(hash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function b64url(value) {
  return Buffer.from(value).toString("base64url");
}

export function signJwt(user) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      sub: user.id,
      userId: user.user_id,
      role: user.role,
      tv: user.token_version || 0,
      exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
    })
  );
  const signature = createHmac("sha256", jwtSecret()).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

export function verifyJwt(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expected = createHmac("sha256", jwtSecret()).update(`${header}.${payload}`).digest("base64url");
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data || !data.sub || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    userId: user.user_id,
    role: user.role,
    active: Boolean(user.active),
    cre: user.role === "cre" ? db.prepare("SELECT id, name FROM team_numbers WHERE id = ?").get(user.team_number_id ?? 0) || null : null,
    createdAt: user.created_at,
  };
}

export function findUserByLogin(userId) {
  return db.prepare("SELECT * FROM users WHERE user_id = ?").get(String(userId || "").trim());
}

export function findUserById(id) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(Number(id));
}

export function userFromJwt(token) {
  const payload = verifyJwt(token);
  if (!payload) return null;
  const user = findUserById(payload.sub);
  if (!user || !user.active) return null;
  // A password change raises token_version, which ends every older session.
  if ((payload.tv || 0) !== (user.token_version || 0)) return null;
  return user;
}

export function readCookie(req, name) {
  const header = String(req.headers.cookie || "");
  const parts = header.split(";").map((part) => part.trim());
  const match = parts.find((part) => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : "";
}

export function bearerToken(req) {
  const header = String(req.headers.authorization || "");
  if (header.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  return "";
}

export function isHttps(req) {
  return String((req && req.headers["x-forwarded-proto"]) || "").split(",")[0].trim() === "https";
}

export function sessionCookie(token, { secure = false } = {}) {
  return `sd_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${TOKEN_TTL_SECONDS}${secure ? "; Secure" : ""}`;
}

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LIMIT_ACCOUNT = 8;
const LOGIN_LIMIT_ADDRESS = 40;
const loginFailures = new Map();

function clientAddress(req) {
  // The last entry is the one our own proxy added. Earlier entries can be forged.
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",").map((part) => part.trim()).filter(Boolean);
  return forwarded.at(-1) || (req.socket && req.socket.remoteAddress) || "unknown";
}

function loginKeys(req, userId) {
  const address = clientAddress(req);
  return [
    [`account:${address}:${String(userId || "").trim().toLowerCase()}`, LOGIN_LIMIT_ACCOUNT],
    [`address:${address}`, LOGIN_LIMIT_ADDRESS],
  ];
}

function recentFailures(key, now) {
  const entry = loginFailures.get(key);
  if (!entry) return null;
  if (now - entry.startedAt > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return null;
  }
  return entry;
}

export function loginBlockedMinutes(req, userId, now = Date.now()) {
  let minutes = 0;
  for (const [key, limit] of loginKeys(req, userId)) {
    const entry = recentFailures(key, now);
    if (entry && entry.count >= limit) {
      minutes = Math.max(minutes, Math.ceil((entry.startedAt + LOGIN_WINDOW_MS - now) / 60000));
    }
  }
  return minutes;
}

export function noteLogin(req, userId, ok, now = Date.now()) {
  if (loginFailures.size > 5000) {
    for (const key of loginFailures.keys()) recentFailures(key, now);
  }
  for (const [key] of loginKeys(req, userId)) {
    if (ok) {
      if (key.startsWith("account:")) loginFailures.delete(key);
      continue;
    }
    const entry = recentFailures(key, now) || { count: 0, startedAt: now };
    entry.count += 1;
    loginFailures.set(key, entry);
  }
}

export function clearSessionCookie() {
  return "sd_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0";
}

export function currentUser(req) {
  const token = bearerToken(req) || readCookie(req, "sd_session");
  return userFromJwt(token);
}

export function authenticateLogin({ userId, password }) {
  const loginId = String(userId || "").trim();
  const secret = String(password || "");
  if (!loginId || !secret) return null;
  const user = findUserByLogin(loginId);
  if (user && user.active && verifyPassword(secret, user.password_hash)) {
    return { user, method: "password" };
  }
  return null;
}

export function ensureBootstrapAdmin() {
  const adminCount = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n;
  if (adminCount > 0) return db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();

  const userId = String(process.env.ADMIN_USER_ID || "").trim();
  const password = String(process.env.ADMIN_PASSWORD || "");
  if (!userId || !password) {
    console.log("No admin user yet. Set ADMIN_USER_ID and ADMIN_PASSWORD, then restart to create the first admin.");
    return null;
  }

  db.prepare(
    "INSERT INTO users (user_id, password_hash, role, active, created_at) VALUES (?, ?, 'admin', 1, ?)"
  ).run(userId, hashPassword(password), new Date().toISOString());
  console.log(`Created first admin user ${userId}.`);
  return findUserByLogin(userId);
}
