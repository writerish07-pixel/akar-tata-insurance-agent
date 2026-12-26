import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { addDaysIso, todayIso } from "./csv.js";
import { SAMPLE_XLSX_HEADERS, SAMPLE_XLSX_ROWS, buildXlsx } from "./excel.js";
import { freePort } from "./free-port.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const today = todayIso();
const HEADER = "Chassis No,Registration No,Customer Name,Mobile No,Model,Last Service Date,Next Service Date";

async function desk(t) {
  const port = await freePort();
  const dbPath = join(mkdtempSync(join(tmpdir(), "desk-bulk-")), "test.sqlite");
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: dbPath,
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "desk-bulk-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      FOLLOWUP_TICK_MS: "600000",
    },
    stdio: "ignore",
  });
  t.after(() => child.kill("SIGTERM"));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i += 1) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) break;
    await wait(75);
  }
  const call = async (method, path, body, { token, headers = {}, raw } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(raw ? headers : { "Content-Type": "application/json", ...headers }),
      },
      body: raw || (body == null ? undefined : JSON.stringify(body)),
    });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  };
  const admin = (await call("POST", "/api/login", { userId: "desk-admin", password: "local-test-pass" })).data.token;
  await call("POST", "/api/users", { userId: "crm-one", password: "staff-pass", role: "user" }, { token: admin });
  const staff = (await call("POST", "/api/login", { userId: "crm-one", password: "staff-pass" })).data.token;
  await call("DELETE", "/api/import/sample", null, { token: admin });
  return { call, admin, staff };
}

const row = (chassis, mobile, days, name = chassis) =>
  `${chassis},RJ14${chassis},${name},${mobile},Nexon,2026-01-01,${addDaysIso(today, days)}`;

test("only an admin can bulk delete selected customers with the existing cascade", async (t) => {
  const app = await desk(t);
  await app.call("POST", "/api/import/csv", null, {
    token: app.admin,
    raw: [HEADER, row("BULK1", "9876502101", 7), row("BULK2", "9876502102", 3), row("BULK3", "9876502103", 1), row("BULK4", "9876502104", 0)].join("\n"),
    headers: { "Content-Type": "text/csv" },
  });
  const customers = (await app.call("GET", "/api/customers?status=all", null, { token: app.admin })).data.rows;
  const byChassis = Object.fromEntries(customers.map((item) => [item.chassis, item]));
  await app.call("POST", "/api/team-numbers", { name: "Floor", mobile: "9000000101" }, { token: app.admin });
  const slots = (await app.call("GET", `/api/customers/${byChassis.BULK1.id}`, null, { token: app.admin })).data;
  const link = (await app.call("GET", `/api/customers/${byChassis.BULK1.id}/preview`, null, { token: app.admin })).data.token;
  const open = (await app.call("GET", `/api/book/${link}`, null, { token: "" })).data.slots;
  await app.call("POST", `/api/book/${link}`, { date: open.days[0], time: "09:30" }, { token: "" });
  await app.call("POST", `/api/customers/${byChassis.BULK1.id}/remind`, null, { token: app.staff });
  assert.ok(slots);

  const staffDelete = await app.call("POST", "/api/customers/bulk-delete", { ids: [byChassis.BULK1.id, byChassis.BULK2.id] }, { token: app.staff });
  assert.equal(staffDelete.status, 403);
  assert.equal((await app.call("GET", `/api/customers/${byChassis.BULK1.id}`, null, { token: app.admin })).status, 200);
  const firstDelete = await app.call("POST", "/api/customers/bulk-delete", { ids: [byChassis.BULK1.id, byChassis.BULK2.id] }, { token: app.admin });
  assert.equal(firstDelete.data.deleted, 2);
  assert.equal((await app.call("GET", `/api/customers/${byChassis.BULK1.id}`, null, { token: app.admin })).status, 404);
  assert.equal((await app.call("GET", `/api/customers/${byChassis.BULK2.id}`, null, { token: app.admin })).status, 404);
  assert.equal((await app.call("GET", `/api/book/${link}`, null, { token: "" })).status, 404);

  const adminDelete = await app.call("POST", "/api/customers/bulk-delete", { ids: [byChassis.BULK3.id] }, { token: app.admin });
  assert.equal(adminDelete.status, 200);
  assert.equal(adminDelete.data.deleted, 1);
  const left = (await app.call("GET", "/api/customers?status=all", null, { token: app.admin })).data.rows.map((item) => item.chassis);
  assert.deepEqual(left, ["BULK4"]);
});

test("send reminder to all customers uses approved due templates and skips open bookings", async (t) => {
  const app = await desk(t);
  await app.call("PATCH", "/api/settings", { dueSoonTemplate: "service_due_soon", overdueTemplate: "service_due_overdue" }, { token: app.admin });
  await app.call("POST", "/api/import/csv", null, {
    token: app.admin,
    raw: [
      HEADER,
      row("ALL7", "9876502201", 7),
      row("ALL3", "9876502202", 3),
      row("ALL1", "9876502203", 1),
      row("ALL0", "9876502204", 0),
      row("ALLOVER", "9876502205", -4),
      row("ALLBOOK", "9876502206", 7),
      row("ALLNONE", "", 7),
      row("ALLFAR", "9876502208", 12),
    ].join("\n"),
    headers: { "Content-Type": "text/csv" },
  });
  const booked = (await app.call("GET", "/api/customers?q=ALLBOOK", null, { token: app.admin })).data.rows[0];
  const preview = (await app.call("GET", `/api/customers/${booked.id}/preview`, null, { token: app.admin })).data.token;
  const slots = (await app.call("GET", `/api/book/${preview}`, null, { token: "" })).data.slots;
  assert.equal((await app.call("POST", `/api/book/${preview}`, { date: slots.days[0], time: "09:30" }, { token: "" })).status, 200);

  const sent = await app.call("POST", "/api/reminders/all", {}, { token: app.staff });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.running, false);
  assert.equal(sent.data.sent, 5);
  assert.ok(sent.data.skipped >= 3);
  assert.equal(sent.data.failed, 0);
  assert.equal(sent.data.reasons.booked, 1);

  const templates = [];
  for (const chassis of ["ALL7", "ALL3", "ALL1", "ALL0", "ALLOVER"]) {
    const customer = (await app.call("GET", `/api/customers?q=${chassis}`, null, { token: app.admin })).data.rows[0];
    const detail = (await app.call("GET", `/api/customers/${customer.id}`, null, { token: app.admin })).data;
    templates.push(detail.customer.lastDueTemplate);
  }
  assert.deepEqual(templates.sort(), ["service_due_1_day", "service_due_3_days", "service_due_7_day", "service_due_today", "service_due_today"].sort());
  const bookedAfter = (await app.call("GET", `/api/customers/${booked.id}`, null, { token: app.admin })).data.customer;
  assert.equal(bookedAfter.lastDueTemplate, "");
});

test("duplicate mobiles are rejected on add, CSV upload and Excel upload", async (t) => {
  const app = await desk(t);
  const created = await app.call(
    "POST",
    "/api/customers",
    { name: "First Owner", mobile: "9876502301", model: "Nexon", chassis: "DUPKEEP", dueDate: today },
    { token: app.admin }
  );
  assert.equal(created.status, 200);

  const manual = await app.call(
    "POST",
    "/api/customers",
    { name: "Copy Cat", mobile: "919876502301", model: "Punch", chassis: "DUPNEW", dueDate: today },
    { token: app.staff }
  );
  assert.equal(manual.status, 409);
  assert.match(manual.data.error, /already stored/);
  const kept = (await app.call("GET", `/api/customers/${created.data.customer.id}`, null, { token: app.admin })).data.customer;
  assert.equal(kept.name, "First Owner");
  assert.equal(kept.chassis, "DUPKEEP");
  assert.equal((await app.call("GET", "/api/customers?q=DUPNEW", null, { token: app.admin })).data.rows.length, 0);

  const csv = await app.call("POST", "/api/import/csv", null, {
    token: app.staff,
    raw: [HEADER, row("DUPKEEP", "9876502301", 5, "Updated Owner"), row("DUPOK", "9876502302", 5, "Good Row"), row("DUPBAD", "9876502301", 5, "Bad Row")].join("\n"),
    headers: { "Content-Type": "text/csv" },
  });
  assert.equal(csv.status, 200);
  assert.equal(csv.data.imported, 2);
  assert.deepEqual(csv.data.rejectedMobiles, ["9876502301"]);
  const updated = (await app.call("GET", "/api/customers?q=DUPKEEP", null, { token: app.admin })).data.rows[0];
  assert.equal(updated.name, "Updated Owner");
  assert.equal((await app.call("GET", "/api/customers?q=DUPOK", null, { token: app.admin })).data.rows[0].mobile, "9876502302");
  assert.equal((await app.call("GET", "/api/customers?q=DUPBAD", null, { token: app.admin })).data.rows.length, 0);

  await app.call(
    "POST",
    "/api/customers",
    { name: "Excel Owner", mobile: "9000000001", model: "Nexon", chassis: "XLSKEEP", dueDate: today },
    { token: app.admin }
  );
  const xlsx = buildXlsx([SAMPLE_XLSX_HEADERS, ...SAMPLE_XLSX_ROWS]);
  const uploaded = await app.call("POST", "/api/import/file", null, {
    token: app.staff,
    raw: xlsx,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "X-Filename": "dup.xlsx",
    },
  });
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.data.imported, 2);
  assert.deepEqual(uploaded.data.rejectedMobiles, ["9000000001"]);
  assert.equal((await app.call("GET", "/api/customers?q=XLSKEEP", null, { token: app.admin })).data.rows[0].name, "Excel Owner");
  assert.equal((await app.call("GET", "/api/customers?q=MAT6XLSXSAMPLE0001", null, { token: app.admin })).data.rows.length, 0);
  assert.equal((await app.call("GET", "/api/customers?q=MAT6XLSXSAMPLE0002", null, { token: app.admin })).data.rows.length, 1);
});
