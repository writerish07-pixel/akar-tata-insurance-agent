import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { addDaysIso, todayIso } from "./csv.js";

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

function csvFor(rows) {
  const header =
    "Chassis No,Registration No,Customer Name,Mobile No,Model,Warranty End Date,Last Service Date,Next Service Date";
  return [header, ...rows].join("\n");
}

async function startDesk(extraEnv = {}) {
  const dbDir = mkdtempSync(join(tmpdir(), "remind-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "remind-test-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      FOLLOWUP_TICK_MS: "600000",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForHealth(base);
  const login = await json(base, "/api/login", {
    method: "POST",
    body: { userId: "desk-admin", password: "local-test-pass" },
  });
  return { child, base, token: login.data.token };
}

test("manual Remind reports skip reasons and sends the overdue today template", async () => {
  const { child, base, token } = await startDesk();
  try {
    const today = todayIso();
    const csv = csvFor([
      `MATSKIP6,MH12SK0006,Six Day,9876500206,Nexon,2028-01-01,2026-01-01,${addDaysIso(today, 6)}`,
      `MATOVER1,MH12OV0001,Over Due,9876500201,Harrier,2028-01-01,2026-01-01,${addDaysIso(today, -4)}`,
      `MATDUE0B,MH12DU0000,Due Today,9876500200,Tiago,2028-01-01,2026-01-01,${today}`,
    ]);
    const imported = await fetch(`${base}/api/import/csv`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "text/csv",
      },
      body: csv,
    });
    assert.equal(imported.status, 200);

    const dashboard = await json(base, "/api/dashboard?filter=all", { token });
    const byChassis = Object.fromEntries(dashboard.data.customers.map((row) => [row.chassis, row]));

    const skipped = await json(base, `/api/customers/${byChassis.MATSKIP6.id}/remind`, {
      method: "POST",
      token,
    });
    assert.equal(skipped.response.status, 200);
    assert.equal(skipped.data.result.ok, false);
    assert.equal(skipped.data.result.skipped, true);
    assert.equal(skipped.data.result.reason, "no-matching-step");
    assert.match(skipped.data.result.error, /No reminder was sent/);

    const overdue = await json(base, `/api/customers/${byChassis.MATOVER1.id}/remind`, {
      method: "POST",
      token,
    });
    assert.equal(overdue.data.result.ok, true);
    assert.equal(overdue.data.result.templateName, "service_due_today");
    assert.equal(overdue.data.result.status, "recorded");

    const dueToday = await json(base, `/api/customers/${byChassis.MATDUE0B.id}/remind`, {
      method: "POST",
      token,
    });
    assert.equal(dueToday.data.result.ok, true);
    assert.equal(dueToday.data.result.templateName, "service_due_today");

    await json(base, "/api/users", {
      method: "POST",
      token,
      body: { userId: "crm-staff", password: "staff-pass", role: "user" },
    });
    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffRemind = await json(base, `/api/customers/${byChassis.MATDUE0B.id}/remind`, {
      method: "POST",
      token: staffLogin.data.token,
      body: { again: true },
    });
    assert.equal(staffRemind.response.status, 200);
    assert.equal(staffRemind.data.result.ok, true);
    const crm = await json(base, "/api/crm", { token: staffLogin.data.token });
    assert.equal(crm.response.status, 200);
    assert.equal(crm.data.dueCustomers.some((row) => row.chassis === "MATDUE0B"), true);
  } finally {
    child.kill("SIGTERM");
  }
});

test("live Botspace reminder send reports provider failure instead of success", async () => {
  const received = [];
  const mock = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    received.push({ url: req.url, body: body ? JSON.parse(body) : {} });
    if (req.url.includes("/delivery-status")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { messageId: "msg-1", status: "SENT" } }));
      return;
    }
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { _id: "msg-1", failed: false, failedReason: "" } }));
      return;
    }
    const payload = body ? JSON.parse(body) : {};
    if (payload.templateId === "service_due_today" && payload.phone === "+919876500200") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Template variable count mismatch", statusCode: 400 }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: { id: "msg-1", conversationId: "c-1", status: "accepted" } }));
  });
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  const mockPort = mock.address().port;
  const { child, base, token } = await startDesk({
    BOTSPACE_API_KEY: "test-key",
    BOTSPACE_CHANNEL_ID: "test-channel",
    BOTSPACE_BASE_URL: `http://127.0.0.1:${mockPort}`,
    BOTSPACE_DELIVERY_WAIT_MS: "0",
  });
  try {
    const today = todayIso();
    const csv = csvFor([
      `MATLIVE0,MH12LV0000,Live Fail,9876500200,Harrier,2028-01-01,2026-01-01,${today}`,
      `MATLIVE1,MH12LV0001,Live Ok,9876500201,Nexon,2028-01-01,2026-01-01,${today}`,
    ]);
    const imported = await fetch(`${base}/api/import/csv`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "text/csv",
      },
      body: csv,
    });
    assert.equal(imported.status, 200);
    const dashboard = await json(base, "/api/dashboard?filter=all", { token });
    const byChassis = Object.fromEntries(dashboard.data.customers.map((row) => [row.chassis, row]));

    const failed = await json(base, `/api/customers/${byChassis.MATLIVE0.id}/remind`, {
      method: "POST",
      token,
    });
    assert.equal(failed.data.result.ok, false);
    assert.equal(failed.data.result.status, "failed");
    assert.match(failed.data.result.error, /variable count mismatch/);

    const afterFail = await json(base, "/api/dashboard?filter=all", { token });
    const failedRow = afterFail.data.customers.find((row) => row.chassis === "MATLIVE0");
    assert.equal(failedRow.lastReminder, "Not sent");
    assert.equal(failedRow.lastDueTemplate, "");

    const sent = await json(base, `/api/customers/${byChassis.MATLIVE1.id}/remind`, {
      method: "POST",
      token,
    });
    assert.equal(sent.data.result.ok, true);
    assert.equal(sent.data.result.status, "sent");
    assert.equal(received.some((item) => item.body.templateId === "service_due_today"), true);
    assert.deepEqual(received.find((item) => item.body.phone === "+919876500201").body.variables.slice(0, 3), [
      "Live",
      "Nexon · MH12LV0001",
      today,
    ]);
  } finally {
    child.kill("SIGTERM");
    mock.close();
  }
});
