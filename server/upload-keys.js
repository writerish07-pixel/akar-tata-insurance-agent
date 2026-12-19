import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { db, nowIso } from "./db.js";

const KEY_PREFIX = "ocu_";

function hashKey(value) {
  return createHash("sha256").update(String(value || "")).digest("hex");
}

function hashesMatch(left, right) {
  const a = Buffer.from(String(left || ""), "hex");
  const b = Buffer.from(String(right || ""), "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function publicKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    prefix: row.key_prefix,
    label: row.label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at || "",
    revoked: Boolean(row.revoked),
  };
}

export function uploadKeyFromRequest(req) {
  const header = String(req.headers.authorization || "");
  if (header.toLowerCase().startsWith("bearer ")) {
    const token = header.slice(7).trim();
    if (token.startsWith(KEY_PREFIX)) return token;
  }
  const dedicated = String(req.headers["x-upload-key"] || "").trim();
  return dedicated.startsWith(KEY_PREFIX) ? dedicated : "";
}

export function createUploadKey(ownerId, label) {
  const raw = `${KEY_PREFIX}${randomBytes(24).toString("hex")}`;
  const stamp = nowIso();
  const name = String(label || "Office PC").trim().slice(0, 80) || "Office PC";
  const result = db
    .prepare(
      "INSERT INTO upload_keys (owner_id, key_hash, key_prefix, label, created_at, revoked) VALUES (?, ?, ?, ?, ?, 0)"
    )
    .run(ownerId, hashKey(raw), raw.slice(0, 12), name, stamp);
  return {
    ...publicKey({
      id: Number(result.lastInsertRowid),
      key_prefix: raw.slice(0, 12),
      label: name,
      created_at: stamp,
      last_used_at: "",
      revoked: 0,
    }),
    key: raw,
  };
}

export function listUploadKeys(ownerId) {
  return db
    .prepare("SELECT * FROM upload_keys WHERE owner_id = ? ORDER BY id DESC")
    .all(ownerId)
    .map(publicKey);
}

export function revokeUploadKey(ownerId, id) {
  const row = db.prepare("SELECT * FROM upload_keys WHERE id = ? AND owner_id = ?").get(Number(id), ownerId);
  if (!row) return null;
  db.prepare("UPDATE upload_keys SET revoked = 1 WHERE id = ?").run(row.id);
  return publicKey({ ...row, revoked: 1 });
}

export function userFromUploadKey(raw) {
  const key = String(raw || "").trim();
  if (!key.startsWith(KEY_PREFIX) || key.length < 20) return null;
  const hash = hashKey(key);
  const row = db.prepare("SELECT * FROM upload_keys WHERE key_hash = ?").get(hash);
  if (!row || row.revoked) return null;
  if (!hashesMatch(row.key_hash, hash)) return null;
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(row.owner_id);
  if (!user || !user.active || user.role !== "admin") return null;
  db.prepare("UPDATE upload_keys SET last_used_at = ? WHERE id = ?").run(nowIso(), row.id);
  return user;
}
