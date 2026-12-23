import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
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

async function startDesk(env) {
  const dbDir = mkdtempSync(join(tmpdir(), "templates-sync-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "templates-sync-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

test("customer template sync stores every approved Botspace template and skips other statuses", async () => {
  const requests = [];
  const botspace = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    requests.push(`${req.method} ${url.pathname}${url.search}`);
    res.setHeader("Content-Type", "application/json");
    if (url.searchParams.get("apiKey") !== "test-key") {
      res.writeHead(401);
      res.end(JSON.stringify({ message: "Unauthorized" }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/channel-1/template/q") {
      const page = Number(url.searchParams.get("page") || "1");
      const rows =
        page === 1
          ? [
              {
                _id: "tpl-today",
                templateName: "service_due_today",
                templateLanguage: "en",
                status: "APPROVED",
                category: "UTILITY",
                templateDesc: { body: "Hello {{1}}, your {{2}} is due today.", buttons: [{ type: "URL", label: "Booking" }] },
              },
              {
                _id: "tpl-review",
                templateName: "service_booking_2_hour",
                templateLanguage: "en",
                status: "REQUESTED",
                category: "UTILITY",
                templateDesc: { body: "Still in review." },
              },
            ]
          : [
              {
                _id: "tpl-offer",
                templateName: "monsoon_offer",
                templateLanguage: "en",
                status: "APPROVED",
                category: "MARKETING",
                templateDesc: { body: "Workshop offer for {{1}}." },
              },
            ];
      res.writeHead(200);
      res.end(JSON.stringify({ data: rows, total: 3 }));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ message: "Not Found" }));
  });
  await new Promise((resolve) => botspace.listen(0, "127.0.0.1", resolve));
  const botspacePort = botspace.address().port;
  const desk = await startDesk({
    BOTSPACE_API_KEY: "test-key",
    BOTSPACE_CHANNEL_ID: "channel-1",
    BOTSPACE_BASE_URL: `http://127.0.0.1:${botspacePort}`,
  });

  try {
    await waitForHealth(desk.base);
    const login = await json(desk.base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const token = login.data.token;

    await json(desk.base, "/api/users", {
      method: "POST",
      token,
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffLogin = await json(desk.base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffDenied = await json(desk.base, "/api/templates", { token: staffLogin.data.token });
    assert.equal(staffDenied.response.status, 403);

    const synced = await json(desk.base, "/api/templates/sync", { method: "POST", token });
    assert.equal(synced.response.status, 200);
    assert.deepEqual(
      synced.data.templates.map((row) => row.name),
      ["monsoon_offer", "service_due_today"]
    );
    assert.equal(synced.data.templates[1].buttons, "Booking");
    assert.equal(synced.data.expected.find((row) => row.name === "service_due_today").approved, true);
    assert.equal(synced.data.expected.find((row) => row.name === "booking_confirmed_jaipur").approved, false);
    assert.equal(synced.data.expected.some((row) => row.name === "booking_confirmed"), false);
    assert.equal(synced.data.expected.some((row) => row.name === "service_booking_confirmed"), true);
    assert.equal(synced.data.expected.some((row) => row.name === "staff_booking_alert"), false);
    assert.equal(
      requests.some((item) => item.includes("/v1/channel-1/template/q") && item.includes("status=APPROVED")),
      true
    );
    assert.equal(requests.some((item) => item.includes("apiKey=test-key")), true);

    const listed = await json(desk.base, "/api/templates", { token });
    assert.equal(listed.data.templates.length, 2);
    assert.equal(listed.data.error, "");
  } finally {
    desk.child.kill();
    botspace.close();
  }
});

test("template sync reports missing Botspace credentials instead of an empty success", async () => {
  const desk = await startDesk({});
  try {
    await waitForHealth(desk.base);
    const login = await json(desk.base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const synced = await json(desk.base, "/api/templates/sync", { method: "POST", token: login.data.token });
    assert.equal(synced.response.status, 502);
    assert.match(synced.data.error, /not configured/);
    assert.equal(synced.data.templates.length, 0);
  } finally {
    desk.child.kill();
  }
});
