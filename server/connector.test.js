import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { freePort } from "./free-port.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const sampleCsv = readFileSync(join(root, "sample/insights-service-export.csv"));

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

async function json(base, path, { method = "GET", token, body, headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !(body instanceof Buffer) ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body == null ? undefined : body instanceof Buffer ? body : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

test("admin upload key can import a report and a revoked key cannot", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "connector-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "connector-test-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);

    const denied = await json(base, "/api/connector/upload", {
      method: "POST",
      headers: { "Content-Type": "text/csv", "X-Filename": "report.csv" },
      body: sampleCsv,
    });
    assert.equal(denied.response.status, 401);

    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    assert.equal(login.response.status, 200);
    const adminToken = login.data.token;

    const createdUser = await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "staff-one", password: "staff-pass" },
    });
    assert.equal(createdUser.response.status, 200);

    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "staff-one", password: "staff-pass" },
    });
    const staffDenied = await json(base, "/api/upload-keys", {
      method: "POST",
      token: staffLogin.data.token,
      body: { label: "Office PC" },
    });
    assert.equal(staffDenied.response.status, 403);

    const created = await json(base, "/api/upload-keys", {
      method: "POST",
      token: adminToken,
      body: { label: "Office PC" },
    });
    assert.equal(created.response.status, 200);
    assert.match(created.data.key.key, /^ocu_/);
    assert.equal(created.data.key.key.includes("local-test-pass"), false);

    const listed = await json(base, "/api/upload-keys", { token: adminToken });
    assert.equal(listed.data.keys.length, 1);
    assert.equal(listed.data.keys[0].key, undefined);
    assert.equal(listed.data.keys[0].prefix, created.data.key.key.slice(0, 12));

    const status = await json(base, "/api/connector/status", { token: created.data.key.key });
    assert.equal(status.response.status, 200);
    assert.equal(status.data.userId, "desk-admin");

    const uploaded = await json(base, "/api/connector/upload", {
      method: "POST",
      token: created.data.key.key,
      headers: { "Content-Type": "text/csv", "X-Filename": "next-service.csv" },
      body: sampleCsv,
    });
    assert.equal(uploaded.response.status, 200);
    assert.equal(uploaded.data.imported > 0, true);
    assert.equal(uploaded.data.source, "csv");

    const dashboard = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    assert.equal(dashboard.response.status, 200);
    assert.equal(dashboard.data.customers.length > 0, true);

    const sessionUpload = await json(base, "/api/connector/upload", {
      method: "POST",
      token: adminToken,
      headers: { "Content-Type": "text/csv", "X-Filename": "next-service.csv" },
      body: sampleCsv,
    });
    assert.equal(sessionUpload.response.status, 200);

    const revoked = await json(base, `/api/upload-keys/${created.data.key.id}/revoke`, {
      method: "POST",
      token: adminToken,
    });
    assert.equal(revoked.response.status, 200);
    assert.equal(revoked.data.key.revoked, true);

    const afterRevoke = await json(base, "/api/connector/upload", {
      method: "POST",
      token: created.data.key.key,
      headers: { "Content-Type": "text/csv", "X-Filename": "next-service.csv" },
      body: sampleCsv,
    });
    assert.equal(afterRevoke.response.status, 401);
  } finally {
    child.kill("SIGTERM");
  }
});
