import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_DATABASE_FILE,
  databaseStartupMessage,
  prepareDatabaseFile,
  resolveDatabasePath,
} from "./database-path.js";

test("local installs keep the relative default database path", () => {
  const cwd = mkdtempSync(join(tmpdir(), "db-path-local-"));
  assert.equal(resolveDatabasePath({ env: {}, cwd }), join(cwd, "data", DEFAULT_DATABASE_FILE));
});

test("an explicit DATABASE_PATH still wins when no volume is mounted", () => {
  const cwd = mkdtempSync(join(tmpdir(), "db-path-explicit-"));
  const dbPath = join(cwd, "custom.sqlite");
  assert.equal(resolveDatabasePath({ env: { DATABASE_PATH: dbPath }, cwd }), dbPath);
});

test("a Railway volume keeps the database even when DATABASE_PATH is the relative default", () => {
  const cwd = mkdtempSync(join(tmpdir(), "db-path-rail-"));
  const volume = mkdtempSync(join(tmpdir(), "db-path-volume-"));
  const env = {
    RAILWAY_VOLUME_MOUNT_PATH: volume,
    DATABASE_PATH: "data/service-desk.sqlite",
  };
  assert.equal(resolveDatabasePath({ env, cwd }), join(volume, DEFAULT_DATABASE_FILE));
});

test("an absolute DATABASE_PATH already on the volume is kept", () => {
  const cwd = mkdtempSync(join(tmpdir(), "db-path-onvol-"));
  const volume = mkdtempSync(join(tmpdir(), "db-path-onvol-mnt-"));
  const dbPath = join(volume, "desk.sqlite");
  assert.equal(
    resolveDatabasePath({ env: { RAILWAY_VOLUME_MOUNT_PATH: volume, DATABASE_PATH: dbPath }, cwd }),
    dbPath
  );
});

test("the first start on a volume copies a database left on the container disk", () => {
  const cwd = mkdtempSync(join(tmpdir(), "db-path-copy-"));
  const volume = mkdtempSync(join(tmpdir(), "db-path-copy-vol-"));
  mkdirSync(join(cwd, "data"));
  writeFileSync(join(cwd, "data", DEFAULT_DATABASE_FILE), "kept-desk");
  const dbPath = resolveDatabasePath({
    env: { RAILWAY_VOLUME_MOUNT_PATH: volume, DATABASE_PATH: "data/service-desk.sqlite" },
    cwd,
  });
  prepareDatabaseFile(dbPath, {
    env: { RAILWAY_VOLUME_MOUNT_PATH: volume, DATABASE_PATH: "data/service-desk.sqlite" },
    cwd,
  });
  assert.equal(readFileSync(dbPath, "utf8"), "kept-desk");
  writeFileSync(dbPath, "volume-desk");
  prepareDatabaseFile(dbPath, {
    env: { RAILWAY_VOLUME_MOUNT_PATH: volume, DATABASE_PATH: "data/service-desk.sqlite" },
    cwd,
  });
  assert.equal(readFileSync(dbPath, "utf8"), "volume-desk");
  assert.equal(existsSync(join(cwd, "data", DEFAULT_DATABASE_FILE)), true);
});

test("Railway without a volume warns that a deploy deletes desk data", () => {
  const message = databaseStartupMessage("/app/data/service-desk.sqlite", {
    env: { RAILWAY_ENVIRONMENT: "production" },
  });
  assert.match(message.warning, /no volume attached/);
  assert.equal(databaseStartupMessage("/data/service-desk.sqlite", { env: { RAILWAY_VOLUME_MOUNT_PATH: "/data" } }).warning, "");
});
