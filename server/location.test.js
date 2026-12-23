import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

async function startDesk(dbPath) {
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: dbPath,
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "location-test-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

async function adminSession(base) {
  const login = await json(base, "/api/login", {
    method: "POST",
    body: { userId: "desk-admin", password: "local-test-pass" },
  });
  return login.data.token;
}

test("workshop settings and reminder preview use Jaipur, Rajasthan", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "location-test-"));
  const dbPath = join(dbDir, "test.sqlite");
  let desk = await startDesk(dbPath);
  try {
    await waitForHealth(desk.base);
    let token = await adminSession(desk.base);
    const dash = await json(desk.base, "/api/dashboard", { token });
    assert.equal(dash.data.settings.dealership, "Akar Tata, Jaipur, Rajasthan");
    const customer = dash.data.customers[0];
    const preview = await json(desk.base, `/api/customers/${customer.id}/preview`, { token });
    assert.match(preview.data.body, /Akar Tata, Jaipur, Rajasthan$/);
    assert.equal(preview.data.body.includes("Pune"), false);
  } finally {
    desk.child.kill();
    await new Promise((resolve) => desk.child.once("exit", resolve));
  }

  const sqlite = new DatabaseSync(dbPath);
  sqlite.prepare("UPDATE settings SET value = ? WHERE key = 'dealership'").run("Akar Tata, Pune");
  sqlite.prepare("UPDATE user_settings SET value = ? WHERE key = 'dealership'").run("Akar Tata, Pune");
  sqlite.close();

  desk = await startDesk(dbPath);
  try {
    await waitForHealth(desk.base);
    const token = await adminSession(desk.base);
    const dash = await json(desk.base, "/api/dashboard", { token });
    assert.equal(dash.data.settings.dealership, "Akar Tata, Jaipur, Rajasthan");
    const customer = dash.data.customers[0];
    const preview = await json(desk.base, `/api/customers/${customer.id}/preview`, { token });
    assert.match(preview.data.body, /Akar Tata, Jaipur, Rajasthan$/);
  } finally {
    desk.child.kill();
  }
});
