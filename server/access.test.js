import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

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

test("CRM staff cannot open admin settings and admin cannot use the CRM inbox", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "access-test-"));
  const port = 19100 + Math.floor(Math.random() * 800);
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "access-test-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);

    const adminLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = adminLogin.data.token;

    await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffToken = staffLogin.data.token;

    const staffDashboard = await json(base, "/api/dashboard", { token: staffToken });
    assert.equal(staffDashboard.response.status, 403);

    const staffSettings = await json(base, "/api/settings", {
      method: "PATCH",
      token: staffToken,
      body: { dealership: "Should not save" },
    });
    assert.equal(staffSettings.response.status, 403);

    const staffUsers = await json(base, "/api/users", { token: staffToken });
    assert.equal(staffUsers.response.status, 403);

    const staffImport = await json(base, "/api/import/sample", { method: "POST", token: staffToken });
    assert.equal(staffImport.response.status, 403);

    const staffCrm = await json(base, "/api/crm", { token: staffToken });
    assert.equal(staffCrm.response.status, 200);
    assert.equal(staffCrm.data.user.role, "user");
    assert.equal(staffCrm.data.settings, undefined);
    assert.ok(Array.isArray(staffCrm.data.bookings));

    const staffThreads = await json(base, "/api/threads", { token: staffToken });
    assert.equal(staffThreads.response.status, 200);

    const adminCrm = await json(base, "/api/crm", { token: adminToken });
    assert.equal(adminCrm.response.status, 403);

    const adminThreads = await json(base, "/api/threads", { token: adminToken });
    assert.equal(adminThreads.response.status, 403);

    const adminDashboard = await json(base, "/api/dashboard", { token: adminToken });
    assert.equal(adminDashboard.response.status, 200);
    assert.ok(adminDashboard.data.settings);
  } finally {
    child.kill("SIGTERM");
  }
});
