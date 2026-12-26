import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const DEFAULT_DATABASE_FILE = "service-desk.sqlite";
export const DEFAULT_DATABASE_PATH = `data/${DEFAULT_DATABASE_FILE}`;

function hostedOnRailway(env) {
  return Boolean(env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID);
}

function inside(parent, child) {
  const root = resolve(parent);
  const path = resolve(child);
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function absolutePath(value, cwd) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(cwd, trimmed);
}

export function resolveDatabasePath({ env = process.env, cwd = process.cwd() } = {}) {
  const configured = String(env.DATABASE_PATH || "").trim();
  const volume = String(env.RAILWAY_VOLUME_MOUNT_PATH || "").trim();
  const configuredAbs = absolutePath(configured, cwd) || resolve(cwd, DEFAULT_DATABASE_PATH);

  if (!volume) return configuredAbs;

  // An explicit path already on the volume is kept. A relative default such as
  // data/service-desk.sqlite lives on the container disk and is wiped by each deploy.
  if (configured && inside(volume, configuredAbs)) return configuredAbs;
  return join(resolve(volume), configured ? basename(configuredAbs) : DEFAULT_DATABASE_FILE);
}

function copySqlite(from, to) {
  copyFileSync(from, to);
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(`${from}${suffix}`)) copyFileSync(`${from}${suffix}`, `${to}${suffix}`);
  }
}

function existingSources({ env, cwd, dbPath }) {
  const sources = [];
  const configured = absolutePath(env.DATABASE_PATH, cwd);
  if (configured) sources.push(configured);
  sources.push(resolve(cwd, DEFAULT_DATABASE_PATH));
  return [...new Set(sources)].filter((source) => source !== dbPath && existsSync(source));
}

export function prepareDatabaseFile(dbPath, { env = process.env, cwd = process.cwd() } = {}) {
  mkdirSync(dirname(dbPath), { recursive: true });
  if (existsSync(dbPath)) return dbPath;

  const volume = String(env.RAILWAY_VOLUME_MOUNT_PATH || "").trim();
  if (!volume) return dbPath;

  const [source] = existingSources({ env, cwd, dbPath });
  if (source) copySqlite(source, dbPath);
  return dbPath;
}

export function databaseStartupMessage(dbPath, { env = process.env } = {}) {
  const volume = String(env.RAILWAY_VOLUME_MOUNT_PATH || "").trim();
  if (hostedOnRailway(env) && !volume) {
    return {
      path: dbPath,
      onVolume: false,
      warning:
        "Railway has no volume attached. Staff numbers, user accounts, and other desk data live on the container disk and are deleted on the next deploy. Attach a volume; the desk stores the database on RAILWAY_VOLUME_MOUNT_PATH.",
    };
  }
  return { path: dbPath, onVolume: Boolean(volume), warning: "" };
}
