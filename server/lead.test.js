import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { todayIso } from "./csv.js";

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

test("admin and CRM staff can add one customer by hand", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "lead-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "lead-test-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      FOLLOWUP_TICK_MS: "600000",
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
      body: { userId: "crm-staff", password: "staff-pass", role: "user" },
    });
    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffToken = staffLogin.data.token;
    const today = todayIso();

    const missing = await json(base, "/api/customers", {
      method: "POST",
      token: adminToken,
      body: { name: "No Mobile", model: "Nexon", dueDate: today, registration: "MH12LD0001" },
    });
    assert.equal(missing.response.status, 400);

    const created = await json(base, "/api/customers", {
      method: "POST",
      token: adminToken,
      body: {
        name: "Manual Lead",
        mobile: "9876500301",
        model: "Nexon",
        registration: "MH12LD0001",
        dueDate: today,
      },
    });
    assert.equal(created.response.status, 200);
    assert.equal(created.data.customer.name, "Manual Lead");
    assert.equal(created.data.customer.mobile, "9876500301");
    assert.equal(created.data.customer.dueDate, today);
    assert.equal(created.data.customer.source, "manual");

    const dashboard = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    assert.equal(dashboard.data.customers.some((row) => row.chassis === "MH12LD0001"), true);

    const staffCreated = await json(base, "/api/customers", {
      method: "POST",
      token: staffToken,
      body: {
        name: "Staff Lead",
        mobile: "919876500302",
        model: "Harrier",
        chassis: "MATLEAD0002",
        registration: "MH12LD0002",
        dueDate: today,
        lastService: "2026-06-01",
      },
    });
    assert.equal(staffCreated.response.status, 200);
    assert.equal(staffCreated.data.customer.mobile, "9876500302");

    const crm = await json(base, "/api/crm", { token: staffToken });
    assert.equal(crm.data.customers.some((row) => row.name === "Staff Lead"), true);
    const adminAgain = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    assert.equal(adminAgain.data.customers.some((row) => row.name === "Staff Lead"), true);
  } finally {
    child.kill("SIGTERM");
  }
});
