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

export function sessionCookie(token) {
  return `sd_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${TOKEN_TTL_SECONDS}`;
}

export function clearSessionCookie() {
  return "sd_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0";
}

export function currentUser(req) {
  const token = bearerToken(req) || readCookie(req, "sd_session");
  return userFromJwt(token);
}

export function authenticateLogin({ userId, password, token }) {
  const loginId = String(userId || "").trim();
  const secret = String(password || "");
  if (loginId && secret) {
    const user = findUserByLogin(loginId);
    if (user && user.active && verifyPassword(secret, user.password_hash)) {
      return { user, method: "password" };
    }
  }
  const jwtUser = userFromJwt(token || secret);
  if (jwtUser && (!loginId || jwtUser.user_id === loginId)) {
    return { user: jwtUser, method: "jwt" };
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
