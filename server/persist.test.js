import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { freePort } from "./free-port.js";

const root = fileURLToPath(new URL("..", import.meta.url));

function waitFor(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(base, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {
      // Server is still starting.
    }
    await waitFor(100);
  }
  throw new Error("Service desk did not start");
}

async function json(base, path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function startDesk({ cwd, extraEnv = {} }) {
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", join(root, "server/index.js")], {
    cwd,
    env: {
      ...process.env,
      PORT: String(port),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "persist-test-secret",
      NODE_ENV: "production",
      RAILWAY_ENVIRONMENT: "production",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      FOLLOWUP_TICK_MS: "600000",
      STAFF_ALERT_INTERVAL_MS: "600000",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (chunk) => {
    log += chunk;
  });
  child.stderr.on("data", (chunk) => {
    log += chunk;
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);
  } catch (error) {
    child.kill("SIGTERM");
    throw new Error(`Service desk did not start: ${log}`);
  }
  return { child, base };
}

function deskStopped(child) {
  return child.exitCode != null || child.signalCode != null;
}

async function stopDesk(app) {
  if (!app?.child || deskStopped(app.child)) return;
  const exited = new Promise((done) => app.child.once("exit", done));
  app.child.kill("SIGTERM");
  if (deskStopped(app.child)) return;
  await exited;
}

async function signIn(base) {
  const login = await json(base, "/api/login", {
    method: "POST",
    body: { userId: "desk-admin", password: "local-test-pass" },
  });
  assert.equal(login.response.status, 200);
  return login.data.token;
}

test("a Railway deploy keeps staff numbers, user accounts, and customers on the volume", async (t) => {
  const volume = mkdtempSync(join(tmpdir(), "persist-volume-"));
  const firstDeploy = mkdtempSync(join(tmpdir(), "persist-deploy-a-"));
  const secondDeploy = mkdtempSync(join(tmpdir(), "persist-deploy-b-"));
  const volumeEnv = {
    DATABASE_PATH: "data/service-desk.sqlite",
    RAILWAY_VOLUME_MOUNT_PATH: volume,
    RAILWAY_VOLUME_NAME: "desk-data",
  };

  const first = await startDesk({ cwd: firstDeploy, extraEnv: volumeEnv });
  t.after(() => stopDesk(first));
  const token = await signIn(first.base);

  const createdUser = await json(first.base, "/api/users", {
    method: "POST",
    token,
    body: { userId: "crm-keep", password: "staff-pass", role: "user" },
  });
  assert.equal(createdUser.response.status, 200);

  const createdTeam = await json(first.base, "/api/team-numbers", {
    method: "POST",
    token,
    body: { name: "Keep CRE", mobile: "9000000991" },
  });
  assert.equal(createdTeam.response.status, 200);

  const createdCustomer = await json(first.base, "/api/customers", {
    method: "POST",
    token,
    body: {
      chassis: "KEEPCHASSIS1",
      name: "Keep Customer",
      mobile: "9000000992",
      model: "Nexon",
      nextService: "2027-01-10",
    },
  });
  assert.equal(createdCustomer.response.status, 200);
  assert.equal(existsSync(join(volume, "service-desk.sqlite")), true);
  assert.equal(existsSync(join(firstDeploy, "data", "service-desk.sqlite")), false);

  await stopDesk(first);

  // A deploy starts a new container. Only the volume is still there.
  const second = await startDesk({ cwd: secondDeploy, extraEnv: volumeEnv });
  t.after(() => stopDesk(second));
  const token2 = await signIn(second.base);

  const staffLogin = await json(second.base, "/api/login", {
    method: "POST",
    body: { userId: "crm-keep", password: "staff-pass" },
  });
  assert.equal(staffLogin.response.status, 200);

  const users = await json(second.base, "/api/users", { token: token2 });
  assert.deepEqual(
    users.data.users.map((row) => row.userId).sort(),
    ["crm-keep", "desk-admin"]
  );

  const team = await json(second.base, "/api/team-numbers", { token: token2 });
  assert.equal(team.data.numbers.length, 1);
  assert.equal(team.data.numbers[0].name, "Keep CRE");
  assert.equal(team.data.numbers[0].mobile, "9000000991");

  const customers = await json(second.base, "/api/customers?q=Keep", { token: token2 });
  assert.equal(customers.data.total, 1);
  assert.equal(customers.data.rows[0].name, "Keep Customer");
  assert.equal(existsSync(join(secondDeploy, "data", "service-desk.sqlite")), false);
});
