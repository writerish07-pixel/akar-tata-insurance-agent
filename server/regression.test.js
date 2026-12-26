import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { addDaysIso, todayIso } from "./csv.js";
import { freePort } from "./free-port.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const today = todayIso();
const HEADER = "Chassis No,Customer Name,Mobile No,Last Service Date,Next Service Date";

async function desk(t, env = {}) {
  const port = await freePort();
  const dbPath = join(mkdtempSync(join(tmpdir(), "regression-")), "test.sqlite");
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: dbPath,
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "regression-secret",
      NODE_ENV: "production",
      ALLOW_TEST_CLOCK: "1",
      RAILWAY_VOLUME_MOUNT_PATH: "",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      FOLLOWUP_TICK_MS: "600000",
      STAFF_ALERT_INTERVAL_MS: "600000",
      ...env,
    },
    stdio: "ignore",
  });
  t.after(() => child.kill("SIGTERM"));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i += 1) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) break;
    await wait(75);
  }
  let token = "";
  const call = async (method, path, body) => {
    const csv = typeof body === "string";
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": csv ? "text/csv" : "application/json" },
      body: body == null ? undefined : csv ? body : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  };
  token = (await call("POST", "/api/login", { userId: "desk-admin", password: "local-test-pass" })).data.token;
  const upload = (...rows) => call("POST", "/api/import/csv", [HEADER, ...rows].join("\n"));
  const sql = (query, ...args) => {
    const db = new DatabaseSync(dbPath);
    try {
      return db.prepare(query).get(...args);
    } finally {
      db.close();
    }
  };
  return { call, upload, sql };
}

test("a 5,000-row upload, and the same file again, does not freeze the app", async (t) => {
  const app = await desk(t);
  const rows = Array.from({ length: 5000 }, (_, i) => `BIG${i},Owner ${i},${9000000000 + i},2026-06-01,${addDaysIso(today, 40)}`);
  for (const round of ["first", "second"]) {
    const started = Date.now();
    const result = await app.upload(...rows);
    assert.equal(result.data.imported, 5000);
    // It was over 10 seconds when every row searched all saved mobiles again. Generous, for slow machines.
    assert.ok(Date.now() - started < 5000, `${round} upload took ${Date.now() - started} ms`);
  }
});

test("a car already saved gets its new dates even when its mobile belongs to someone else", async (t) => {
  const app = await desk(t);
  await app.upload(`ONE,Asha,9876500001,2026-06-01,${addDaysIso(today, 20)}`, `TWO,Asha,9876500002,2026-06-01,${addDaysIso(today, 20)}`);
  const result = await app.upload(`TWO,Asha,9876500001,${addDaysIso(today, -1)},${addDaysIso(today, 180)}`);
  assert.deepEqual(result.data.rejectedMobiles, ["9876500001"]);
  assert.equal(result.data.imported, 1);
  const saved = app.sql("SELECT mobile, next_service FROM customers WHERE chassis = 'TWO'");
  assert.equal(saved.mobile, "9876500002");
  assert.equal(saved.next_service, addDaysIso(today, 180));
});

test("a mobile given up in the same upload can be used by the next car", async (t) => {
  const app = await desk(t);
  await app.upload(`ONE,Asha,9876500001,2026-06-01,${addDaysIso(today, 20)}`);
  const result = await app.upload(`ONE,Asha,9876500009,2026-06-01,${addDaysIso(today, 20)}`, `TWO,Bina,9876500001,2026-06-01,${addDaysIso(today, 20)}`);
  assert.equal(result.data.imported, 2);
  assert.deepEqual(result.data.rejectedMobiles, []);
});

test("STOP is remembered after the customer is deleted and uploaded again", async (t) => {
  const app = await desk(t);
  const row = `ONE,Asha,9876500001,2026-06-01,${addDaysIso(today, 7)}`;
  await app.upload(row);
  const id = () => app.sql("SELECT id FROM customers WHERE chassis = 'ONE'").id;
  await app.call("POST", "/api/dev/inbound", { customerId: id(), text: "STOP" });
  assert.equal(app.sql("SELECT opted_out FROM customers").opted_out, 1);
  await app.call("DELETE", `/api/customers/${id()}`);
  await app.upload(row);
  assert.equal(app.sql("SELECT opted_out FROM customers").opted_out, 1);
  assert.equal((await app.call("POST", `/api/customers/${id()}/remind`)).data.result.reason, "opted-out");
  await app.call("POST", "/api/dev/inbound", { customerId: id(), text: "START" });
  await app.call("DELETE", `/api/customers/${id()}`);
  await app.upload(row);
  assert.equal(app.sql("SELECT opted_out FROM customers").opted_out, 0);
});

test("a confirmed or arrived booking is not cancelled because the CRE could not reach the customer", async (t) => {
  const app = await desk(t);
  await app.call("POST", "/api/team-numbers", { name: "Ravi", mobile: "9800000001" });
  await app.upload(`ONE,Asha,9876500001,2026-06-01,${addDaysIso(today, 7)}`, `TWO,Bina,9876500002,2026-06-01,${addDaysIso(today, 7)}`);
  const latest = (chassis) => app.sql("SELECT b.*, c.id AS cid FROM customers c LEFT JOIN bookings b ON b.customer_id = c.id WHERE c.chassis = ? ORDER BY b.id DESC", chassis);
  const day = (await app.call("GET", "/api/slots")).data.days.at(-1);
  for (const chassis of ["ONE", "TWO"]) {
    assert.equal((await app.call("POST", `/api/customers/${latest(chassis).cid}/book`, { date: day, time: "11:00" })).status, 200);
    assert.equal((await app.call("POST", `/api/staff/contact/${latest(chassis).contact_token}`, { mark: "not_contacted" })).status, 200);
    assert.equal(latest(chassis).callback_open, 1);
  }
  await app.call("POST", `/api/customers/${latest("TWO").cid}/arrival`, { arrival: "arrived" });
  await app.call("POST", "/api/dev/clock", { now: `${day}T05:45:00.000Z` });
  const tick = await app.call("POST", "/api/dev/staff-alerts");
  assert.deepEqual(tick.data.restartIds, []);
  for (const chassis of ["ONE", "TWO"]) {
    assert.equal(latest(chassis).status, "confirmed");
    assert.equal(latest(chassis).callback_open, 0);
  }
});

test("the app tells the admin when an update would erase the data", async (t) => {
  const volume = mkdtempSync(join(tmpdir(), "regression-volume-"));
  const [without, on] = await Promise.all([
    desk(t, { RAILWAY_ENVIRONMENT: "production" }),
    desk(t, { RAILWAY_ENVIRONMENT: "production", RAILWAY_VOLUME_MOUNT_PATH: volume }),
  ]);
  const storage = async (app) => (await app.call("GET", "/api/overview")).data.storage;
  assert.match((await storage(without)).warning, /no volume/);
  assert.deepEqual(await storage(on), { warning: "", onVolume: true });
});

test("cars are limited by the hour and the day, and moving a booking frees its own place", async (t) => {
  const app = await desk(t);
  await app.call("PATCH", "/api/settings", { slotCapacity: "2", dayCapacity: "3", weeklyOff: "" });
  assert.equal((await app.call("PATCH", "/api/settings", { dayCapacity: "0" })).status, 400);
  await app.upload(...["A", "B", "C", "D"].map((name, i) => `${name},${name},987650000${i},2026-06-01,${addDaysIso(today, 7)}`));
  const id = (chassis) => app.sql("SELECT id FROM customers WHERE chassis = ?", chassis).id;
  const slots = async (path = "/api/slots") => (await app.call("GET", path)).data;
  const [day, next] = (await slots()).days.slice(2);
  const book = (chassis, date, time) => app.call("POST", `/api/customers/${id(chassis)}/book`, { date, time });
  assert.equal((await book("A", day, "10:00")).status, 200);
  assert.equal((await book("B", day, "10:01")).status, 200);
  assert.equal((await slots()).left[`${day} 10`], 0);
  const full = await book("C", day, "10:59");
  assert.equal(full.status, 409);
  assert.match(full.data.error, /hour is full/);
  assert.equal((await book("B", day, "10:30")).status, 200, "moving inside a full hour");
  assert.equal((await book("C", day, "11:00")).status, 200);
  assert.equal((await slots()).days.includes(day), false);
  const fullDay = await book("D", day, "15:00");
  assert.equal(fullDay.status, 409);
  assert.match(fullDay.data.error, /day is full/);
  assert.equal((await slots(`/api/slots?customer=${id("C")}`)).days.includes(day), true);
  assert.equal((await book("C", day, "16:00")).status, 200, "moving inside a full day");
  assert.equal((await book("D", next, "15:00")).status, 200);
});
