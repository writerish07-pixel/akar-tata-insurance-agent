// Each test here is a bug that once reached the service desk.
import { createServer } from "node:http";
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
const HEADER = "Chassis No,Registration No,Customer Name,Mobile No,Model,Last Service Date,Next Service Date";

async function desk(t, env = {}, dbPath = join(mkdtempSync(join(tmpdir(), "fixes-test-")), "test.sqlite")) {
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: dbPath,
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "fixes-test-secret",
      ALLOW_TEST_CLOCK: "1",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      WEBHOOK_SECRET: "",
      WHATSAPP_APP_SECRET: "",
      FOLLOWUP_TICK_MS: "600000",
      STAFF_ALERT_INTERVAL_MS: "600000",
      ...env,
    },
    stdio: "ignore",
  });
  t.after(() => child.kill("SIGTERM"));
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body, { token = app.token, headers = {}, raw } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": raw ? "text/csv" : "application/json", ...headers },
      body: raw || (body == null ? undefined : JSON.stringify(body)),
    });
    return { status: response.status, data: await response.json().catch(() => ({})), headers: response.headers };
  };
  const app = { base, child, dbPath, call, token: "" };
  for (let i = 0; i < 80; i += 1) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) break;
    await wait(75);
  }
  app.token = (await call("POST", "/api/login", { userId: "desk-admin", password: "local-test-pass" })).data.token;
  app.import = (rows, header = HEADER) => call("POST", "/api/import/csv", null, { raw: [header, ...rows].join("\n") });
  app.find = async (q) => (await call("GET", `/api/customers?q=${encodeURIComponent(q)}`)).data.rows[0];
  app.link = async (id) => (await call("GET", `/api/customers/${id}/preview`)).data.token;
  app.sql = (sql, ...values) => {
    const db = new DatabaseSync(dbPath);
    try {
      return /^\s*select/i.test(sql) ? db.prepare(sql).all(...values) : db.prepare(sql).run(...values);
    } finally {
      db.close();
    }
  };
  return app;
}

async function botspace(t, { failing = false, delay = 0 } = {}) {
  const state = { failing, delay, sent: [] };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET") return reply(200, { data: { status: "SENT" } });
    state.sent.push(JSON.parse(raw));
    const id = `msg-${state.sent.length}`;
    await wait(state.delay);
    return state.failing ? reply(400, { message: "Template is not approved" }) : reply(200, { data: { id, status: "accepted" } });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  state.env = {
    BOTSPACE_API_KEY: "test-key",
    BOTSPACE_CHANNEL_ID: "test-channel",
    BOTSPACE_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    BOTSPACE_DELIVERY_WAIT_MS: "0",
  };
  return state;
}

const ALL_DAY = { reminderFromHour: "0", reminderUntilHour: "24" };
const dueRow = (n, days, mobile = `98765011${String(n).padStart(2, "0")}`) =>
  `MATFIX${n},RJ14FX00${String(n).padStart(2, "0")},Customer ${n},${mobile},Nexon,2026-01-01,${addDaysIso(today, days)}`;

test("a finished visit closes the next day, rolls the due date on, and lets the customer book again", async (t) => {
  const app = await desk(t);
  await app.import([dueRow(1, -5)]);
  const { id } = await app.find("MATFIX1");
  const link = await app.link(id);
  const slots = (await app.call("GET", `/api/book/${link}`)).data.slots;
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: slots.days[0], time: "09:30" })).status, 200);
  await app.call("POST", "/api/dev/clock", { now: `${slots.days[0]}T09:40:00+05:30` });
  assert.equal((await app.call("POST", `/api/customers/${id}/arrival`, { arrival: "arrived" })).status, 200);

  const sameDay = await app.find("MATFIX1");
  assert.equal(sameDay.booking.arrival, "arrived", "staff can still correct a wrong tap on the day");

  await app.call("POST", "/api/dev/clock", { now: `${addDaysIso(slots.days[0], 1)}T00:30:00+05:30` });
  await app.call("POST", "/api/dev/run-followups", {});
  const after = await app.find("MATFIX1");
  assert.equal(after.booking, null);
  assert.equal(after.lastService, slots.days[0]);
  assert.equal(after.dueDate, addDaysIso(slots.days[0], 180));
  const again = (await app.call("GET", `/api/book/${link}`)).data;
  assert.equal(again.booking, null);
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: again.slots.days[2], time: "09:30" })).status, 200);
  const week = (await app.call("GET", `/api/bookings?from=${slots.days[0]}`)).data;
  assert.ok(week.days.find((day) => day.date === slots.days[0]).bookings.some((row) => row.arrival === "arrived"), "the visit stays on the board");

  // An older report must not bring the old due date back.
  await app.import([dueRow(1, -5)]);
  assert.equal((await app.find("MATFIX1")).dueDate, addDaysIso(slots.days[0], 180));
});

test("a visit left open by an older version is closed when the app starts", async (t) => {
  const first = await desk(t);
  await first.import([dueRow(1, -20)]);
  const { id } = await first.find("MATFIX1");
  const exited = new Promise((done) => first.child.once("exit", done));
  first.child.kill("SIGTERM");
  await exited;
  first.sql(
    "INSERT INTO bookings (customer_id, slot_date, slot_time, status, arrival, created_at) VALUES (?, ?, '09:30', 'confirmed', 'arrived', ?)",
    id, addDaysIso(today, -10), new Date(Date.now() - 12 * 86400000).toISOString()
  );
  const app = await desk(t, {}, first.dbPath);
  const row = await app.find("MATFIX1");
  assert.equal(row.booking, null);
  assert.equal(row.lastService, addDaysIso(today, -10));
});

test("an unmarked slot from an earlier day does not lock the customer out", async (t) => {
  const app = await desk(t);
  await app.import([dueRow(1, -20)]);
  const { id } = await app.find("MATFIX1");
  app.sql(
    "INSERT INTO bookings (customer_id, slot_date, slot_time, status, arrival, created_at) VALUES (?, ?, '09:30', 'confirmed', 'waiting', ?)",
    id, addDaysIso(today, -2), new Date(Date.now() - 4 * 86400000).toISOString()
  );
  assert.ok((await app.find("MATFIX1")).queues.includes("arriving"), "staff are asked to mark it");
  const link = await app.link(id);
  const page = (await app.call("GET", `/api/book/${link}`)).data;
  assert.equal(page.booking, null);
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: page.slots.days[0], time: "09:30" })).status, 200);
});

for (const TZ of ["UTC", "Asia/Kolkata", "America/New_York"]) {
  test(`the 2-hour reminder is India time on a ${TZ} server`, async (t) => {
    const app = await desk(t, { TZ });
    await app.import([dueRow(1, 3)]);
    const { id } = await app.find("MATFIX1");
    const link = await app.link(id);
    const slots = (await app.call("GET", `/api/book/${link}`)).data.slots;
    const booked = await app.call("POST", `/api/book/${link}`, { date: slots.days[0], time: "09:30" });
    assert.equal(booked.data.followUpReminderAt, `${slots.days[0]}T02:00:00.000Z`);
  });
}

test("the 2-hour reminder is not sent after arrival or after the slot", async (t) => {
  const app = await desk(t);
  await app.import([dueRow(1, 3), dueRow(2, 3)]);
  const ids = [];
  let date;
  for (const n of [1, 2]) {
    const { id } = await app.find(`MATFIX${n}`);
    ids.push(id);
    const link = await app.link(id);
    const slots = (await app.call("GET", `/api/book/${link}`)).data.slots;
    date = slots.days[0];
    await app.call("POST", `/api/book/${link}`, { date, time: "09:30" });
  }
  await app.call("POST", "/api/dev/clock", { now: `${date}T07:40:00+05:30` });
  await app.call("POST", `/api/customers/${ids[0]}/arrival`, { arrival: "arrived" });
  const count = () => app.sql("SELECT COUNT(*) AS n FROM messages WHERE template_name = 'service_booking_2_hour'")[0].n;
  await app.call("POST", "/api/dev/run-followups", { now: `${date}T09:31:00+05:30` });
  assert.equal(count(), 0);
  await app.call("POST", "/api/dev/run-followups", { now: `${date}T07:31:00+05:30` });
  assert.equal(count(), 1);
  assert.equal(app.sql("SELECT customer_id FROM messages WHERE template_name = 'service_booking_2_hour'")[0].customer_id, ids[1]);
});

test("campaigns reach overdue customers and never claim an empty send", async (t) => {
  const app = await desk(t);
  await app.call("DELETE", "/api/import/sample");
  await app.import([dueRow(1, -40), dueRow(2, -3), dueRow(3, 12), dueRow(4, 3)]);
  const { campaigns, audiences } = (await app.call("GET", "/api/campaigns")).data;
  assert.equal(audiences.overdue.ready, 2);
  assert.equal(audiences.due.ready, 1);
  assert.deepEqual(audiences.due.skipped, { "no-matching-step": 1 });

  const overdue = campaigns.find((row) => row.audience === "overdue");
  assert.equal((await app.call("POST", `/api/campaigns/${overdue.id}/send`)).data.sent, 2);
  const again = (await app.call("POST", `/api/campaigns/${overdue.id}/send`)).data;
  assert.equal(again.sent, 0);
  assert.equal(again.status, "draft");
  assert.equal(again.reasons["recently-sent"], 2);

  await app.call("PATCH", "/api/settings", { dueSoonTemplate: "service_due_soon" });
  const due = campaigns.find((row) => row.audience === "due");
  assert.equal((await app.call("POST", `/api/campaigns/${due.id}/send`)).data.sent, 2);
});

test("a rejected automatic reminder stops after three tries", async (t) => {
  const mock = await botspace(t, { failing: true });
  const app = await desk(t, { ...mock.env, FOLLOWUP_TICK_MS: "60", REMINDER_RETRY_MS: "1" });
  await app.call("PATCH", "/api/settings", ALL_DAY);
  await app.import([dueRow(1, 3)]);
  await wait(1500);
  assert.equal(mock.sent.length, 3);
  const row = await app.find("MATFIX1");
  assert.ok(row.queues.includes("failed"));
  assert.match(row.sendProblem.error, /not approved/);
});

test("a delivery failure reported later counts as a try and does not loop", async (t) => {
  const mock = await botspace(t);
  const app = await desk(t, { ...mock.env, FOLLOWUP_TICK_MS: "60", REMINDER_RETRY_MS: "1" });
  await app.call("PATCH", "/api/settings", ALL_DAY);
  await app.import([dueRow(1, 3)]);
  for (let i = 1; i <= 6; i += 1) {
    await wait(250);
    await app.call("POST", "/webhooks/whatsapp", { event: "delivery-update", id: `msg-${mock.sent.length}`, status: "failed", failedReason: "Undeliverable" });
  }
  assert.equal(mock.sent.length, 3);
});

test("a slow WhatsApp provider does not cause duplicate reminders", async (t) => {
  const mock = await botspace(t, { delay: 700 });
  const app = await desk(t, { ...mock.env, FOLLOWUP_TICK_MS: "100" });
  await app.call("PATCH", "/api/settings", ALL_DAY);
  await app.import([dueRow(1, 3)]);
  const { id } = await app.find("MATFIX1");
  const manual = await app.call("POST", `/api/customers/${id}/remind`);
  await wait(1600);
  assert.ok(mock.sent.length <= 2);
  assert.equal(mock.sent.length, manual.data.result.skipped ? 1 : mock.sent.length);
  assert.equal(app.sql("SELECT COUNT(*) AS n FROM due_reminder_sends")[0].n, 1);
});

test("a provider that never answers is given up on and not tried again by itself", async (t) => {
  const mock = await botspace(t, { delay: 5000 });
  const app = await desk(t, { ...mock.env, WHATSAPP_TIMEOUT_MS: "150", FOLLOWUP_TICK_MS: "60", REMINDER_RETRY_MS: "1" });
  await app.call("PATCH", "/api/settings", ALL_DAY);
  await app.import([dueRow(1, 3)]);
  await wait(1200);
  assert.equal(mock.sent.length, 1);
});

test("automatic reminders wait for the workshop's hours in India", async (t) => {
  const app = await desk(t);
  await app.import([dueRow(1, 3)]);
  const { id } = await app.find("MATFIX1");
  const sent = () => app.sql("SELECT COUNT(*) AS n FROM messages WHERE customer_id = ?", id)[0].n;
  app.sql("DELETE FROM messages");
  app.sql("DELETE FROM due_reminder_sends");
  for (const time of ["00:05", "08:59", "20:00", "23:30"]) await app.call("POST", "/api/dev/run-followups", { now: `${today}T${time}:00+05:30` });
  assert.equal(sent(), 0);
  await app.call("POST", "/api/dev/run-followups", { now: `${today}T09:00:00+05:30` });
  assert.equal(sent(), 1);
});

test("sample customers never load into, or get a message from, a live install", async (t) => {
  const local = await desk(t);
  const sample = (await local.call("GET", "/api/customers?q=Anita")).data.rows[0];
  assert.equal(sample.source, "sample");
  const exited = new Promise((done) => local.child.once("exit", done));
  local.child.kill("SIGTERM");
  await exited;

  const mock = await botspace(t);
  const live = await desk(t, { ...mock.env, FOLLOWUP_TICK_MS: "60" }, local.dbPath);
  await live.call("PATCH", "/api/settings", ALL_DAY);
  live.sql("UPDATE customers SET next_service = ?", addDaysIso(today, 3));
  await wait(400);
  const remind = await live.call("POST", `/api/customers/${sample.id}/remind`);
  assert.equal(remind.data.result.reason, "sample");
  assert.equal(mock.sent.length, 0);
  assert.equal((await live.call("POST", "/api/import/sample")).status, 409);
  await live.import([dueRow(1, -3)]);
  assert.ok((await live.call("DELETE", "/api/import/sample")).data.removed > 0);
  assert.equal((await live.call("GET", "/api/customers")).data.total, 1);

  const fresh = await desk(t, mock.env);
  assert.equal((await fresh.call("GET", "/api/customers")).data.total, 0);
  const hosted = await desk(t, { NODE_ENV: "production" });
  assert.equal((await hosted.call("GET", "/api/customers")).data.total, 0);
});

test("a customer can choose any time from 9:30 am to 5:00 pm, and not outside those hours", async (t) => {
  const app = await desk(t);
  await app.call("PATCH", "/api/settings", { slotCapacity: "3", weeklyOff: "0", closedDates: "2027-01-26, 2027-03-22" });
  await app.import([dueRow(1, 3)]);
  const link = await app.link((await app.find("MATFIX1")).id);
  const { slots } = (await app.call("GET", `/api/book/${link}`)).data;
  assert.equal(slots.from, "09:30");
  assert.equal(slots.until, "17:00");
  assert.equal(slots.times, undefined);
  assert.ok(slots.days.every((day) => new Date(`${day}T00:00:00Z`).getUTCDay() !== 0));
  assert.equal(slots.days.includes("2027-01-26"), false);
  assert.equal(slots.days.includes("2027-03-22"), false);
  const holiday = slots.days[0];
  await app.call("PATCH", "/api/settings", { closedDates: `2027-01-26, 2027-03-22, ${holiday}` });
  const afterHoliday = (await app.call("GET", `/api/book/${link}`)).data.slots;
  assert.equal(afterHoliday.days.includes(holiday), false);
  const day = afterHoliday.days[0];
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: day, time: "10:15" })).status, 200);
  assert.equal((await app.call("GET", `/api/book/${link}`)).data.booking.time, "10:15");
  await app.call("POST", `/api/book/${link}/cancel`, {});
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: day, time: "09:00" })).status, 400);
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: day, time: "17:30" })).status, 400);
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: day, time: "09:30" })).status, 200);
  await app.call("POST", `/api/book/${link}/cancel`, {});
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: day, time: "17:00" })).status, 200);
});

test("a full slot cannot be booked, and changing or cancelling frees the place", async (t) => {
  const app = await desk(t);
  await app.call("PATCH", "/api/settings", { slotCapacity: "1", weeklyOff: "0,6" });
  await app.import([dueRow(1, 3), dueRow(2, 3), dueRow(3, 3)]);
  const links = [];
  for (const n of [1, 2, 3]) links.push(await app.link((await app.find(`MATFIX${n}`)).id));
  const { slots } = (await app.call("GET", `/api/book/${links[0]}`)).data;
  assert.equal(slots.from, "09:30");
  assert.equal(slots.until, "17:00");
  assert.ok(slots.days.every((day) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())));
  const slot = { date: slots.days[0], time: "10:15" };
  const tries = await Promise.all(links.map((link) => app.call("POST", `/api/book/${link}`, slot)));
  assert.deepEqual(tries.map((row) => row.status).sort(), [200, 409, 409]);
  const winner = links[tries.findIndex((row) => row.status === 200)];
  const other = links.find((link) => link !== winner);
  assert.ok((await app.call("GET", `/api/book/${other}`)).data.slots.taken.includes(`${slot.date} 10:15`));

  assert.equal((await app.call("POST", `/api/book/${winner}/change`, { date: slots.days[1], time: "14:00" })).status, 200);
  assert.equal((await app.call("POST", `/api/book/${other}`, slot)).status, 200);
  assert.equal((await app.call("POST", `/api/book/${other}/cancel`, {})).status, 200);
  assert.equal((await app.call("GET", `/api/book/${other}`)).data.booking, null);
  assert.ok((await app.call("GET", "/api/today?queue=reply")).data.rows.some((row) => /Cancelled/.test(row.lastInbound.body)));
});

test("importing a report with missing columns keeps what is saved", async (t) => {
  const app = await desk(t);
  await app.import([dueRow(1, 3)]);
  await app.import([`MATFIX1,Customer 1,${addDaysIso(today, 9)}`], "Chassis No,Customer Name,Next Service Date");
  const row = await app.find("MATFIX1");
  assert.equal(row.mobile, "9876501101");
  assert.equal(row.model, "Nexon");
  assert.equal(row.dueDate, addDaysIso(today, 9));
});

test("a protected webhook refuses messages without the secret", async (t) => {
  const app = await desk(t, { WEBHOOK_SECRET: "hook-secret" });
  await app.import([dueRow(1, 3)]);
  const { id } = await app.find("MATFIX1");
  const message = { event: "message-event", id: "in-1", phone: "919876501101", payload: { text: "What will it cost?" } };
  assert.equal((await app.call("POST", "/webhooks/whatsapp", message)).status, 401);
  assert.equal((await app.call("POST", "/webhooks/whatsapp?token=hook-secret", message)).status, 200);
  await app.call("POST", "/webhooks/whatsapp?token=hook-secret", message);
  assert.equal(app.sql("SELECT COUNT(*) AS n FROM messages WHERE customer_id = ? AND direction = 'in'", id)[0].n, 1);
});

test("the public booking link gives away no phone, chassis or history", async (t) => {
  const app = await desk(t);
  await app.import([dueRow(1, 3)]);
  const link = await app.link((await app.find("MATFIX1")).id);
  const page = await app.call("GET", `/api/book/${link}`, null, { token: "" });
  assert.deepEqual(Object.keys(page.data.customer).sort(), ["dueDate", "model", "name", "registration"]);
  assert.equal(JSON.stringify(page.data).includes("9876501101"), false);
});

test("repeated wrong passwords are paused, and a reset ends old sessions", async (t) => {
  const app = await desk(t);
  await app.call("POST", "/api/users", { userId: "crm-staff", password: "staff-pass" });
  const staff = (await app.call("POST", "/api/login", { userId: "crm-staff", password: "staff-pass" })).data;
  assert.equal((await app.call("GET", "/api/me", null, { token: staff.token })).status, 200);
  await app.call("PATCH", `/api/users/${staff.user.id}`, { password: "new-pass-1" });
  assert.equal((await app.call("GET", "/api/me", null, { token: staff.token })).status, 401);
  const statuses = [];
  for (let i = 0; i < 9; i += 1) statuses.push((await app.call("POST", "/api/login", { userId: "crm-staff", password: "wrong" })).status);
  assert.deepEqual([statuses[7], statuses[8]], [401, 429]);
  assert.equal((await app.call("POST", "/api/login", { userId: "desk-admin", password: "local-test-pass" })).status, 200);
  const secure = await app.call("POST", "/api/login", { userId: "desk-admin", password: "local-test-pass" }, { headers: { "X-Forwarded-Proto": "https" } });
  assert.match(secure.headers.get("set-cookie"), /; Secure/);
});

test("every admin works on the same customers", async (t) => {
  const app = await desk(t);
  await app.import([dueRow(1, 3)]);
  await app.call("POST", "/api/users", { userId: "second", password: "admin-pass", role: "admin" });
  const { token } = (await app.call("POST", "/api/login", { userId: "second", password: "admin-pass" })).data;
  const mine = (await app.call("GET", "/api/customers")).data.total;
  assert.equal((await app.call("GET", "/api/customers", null, { token })).data.total, mine);
  await app.call("PATCH", "/api/settings", { workshopPhone: "0141 000000" }, { token });
  assert.equal((await app.call("GET", "/api/dashboard")).data.settings.workshopPhone, "0141 000000");
});

test("STOP ends reminders for that phone, and a failed or late reply says so", async (t) => {
  const mock = await botspace(t);
  const app = await desk(t, mock.env);
  await app.import([dueRow(1, 3), dueRow(2, -2)]);
  const first = await app.find("MATFIX1");
  const second = await app.find("MATFIX2");
  assert.equal((await app.call("POST", `/api/threads/${first.id}/reply`, { text: "Hello" })).status, 409, "24-hour window is closed");
  const say = (id, text) => app.call("POST", "/webhooks/whatsapp", { event: "message-event", id, phone: "919876501101", payload: { text } });
  await say("in-1", "Price?");
  const spoke = app.sql("SELECT customer_id FROM messages WHERE wa_id = 'in-1'")[0].customer_id;
  mock.failing = true;
  const reply = await app.call("POST", `/api/threads/${spoke}/reply`, { text: "Hello" });
  assert.equal(reply.status, 502);
  assert.match(reply.data.error, /was not sent/);
  await say("in-2", "STOP");
  assert.equal((await app.call("POST", `/api/customers/${first.id}/remind`)).data.result.reason, "opted-out");
  assert.equal((await app.call("POST", `/api/customers/${second.id}/remind`)).data.result.reason === "opted-out", false);
});

test("Today lists the work, and a call result moves it on", async (t) => {
  const app = await desk(t);
  await app.call("DELETE", "/api/import/sample");
  await app.import([dueRow(1, -4), dueRow(2, -9), dueRow(3, 60), dueRow(4, -7), dueRow(5, -8), dueRow(6, -9)]);
  const id = {};
  for (const n of [1, 2, 3, 4, 5, 6]) id[n] = (await app.find(`MATFIX${n}`)).id;
  const calls = async () => (await app.call("GET", "/api/today?queue=call")).data.rows.map((row) => row.id);
  assert.deepEqual(await calls(), [id[1], id[4], id[5], id[2], id[6]]);
  assert.equal((await app.call("POST", `/api/customers/${id[1]}/call`, { result: "callback" })).status, 400);
  await app.call("POST", `/api/customers/${id[1]}/call`, { result: "callback", callbackOn: addDaysIso(today, 2) });
  await app.call("POST", `/api/customers/${id[2]}/call`, { result: "serviced_elsewhere" });
  await app.call("POST", `/api/customers/${id[4]}/call`, { result: "wrong_number" });
  await app.call("POST", `/api/customers/${id[5]}/call`, { result: "stop" });
  const slots = (await app.call("GET", "/api/slots")).data;
  const day = slots.days.find((date) => date > today);
  const booked = await app.call("POST", `/api/customers/${id[6]}/book`, { date: day, time: "09:30", viaCall: true });
  assert.equal(booked.data.booking.status, "confirmed");
  assert.equal(booked.data.confirmationSent, true);
  assert.deepEqual(await calls(), []);
  assert.equal((await app.find("MATFIX2")).lastService, today);
  await app.call("POST", "/api/dev/inbound", { customerId: id[3], text: "Is it ready?" });
  const reply = (await app.call("GET", "/api/today?queue=reply")).data;
  assert.equal(reply.counts.reply, 1);
  await app.call("POST", `/api/threads/${id[3]}/done`, {});
  assert.equal((await app.call("GET", "/api/counts")).data.counts.reply, 0);
  const report = (await app.call("GET", "/api/reports?days=7")).data;
  assert.equal(report.bookings, 1);
  assert.equal(report.people[0].calls, 5);
  await app.call("POST", "/api/users", { userId: "crm-staff", password: "staff-pass" });
  const { token } = (await app.call("POST", "/api/login", { userId: "crm-staff", password: "staff-pass" })).data;
  assert.equal((await app.call("GET", "/api/reports", null, { token })).status, 403);
  assert.equal((await app.call("GET", "/api/cre-stats?days=7", null, { token })).status, 200);
  assert.equal((await app.call("GET", "/api/today", null, { token })).status, 200);
});

// The audit of December 2026.
const at = (n) => addDaysIso(today, n);
const move = (app, id, day, extra = "") => app.sql(`UPDATE bookings SET slot_date = ? ${extra} WHERE customer_id = ?`, day, id);

async function booked(app, chassis, dueDate, mobile = "9876511111") {
  await app.import([`${chassis},RJ14${chassis},Audit ${chassis},${mobile},Nexon,,${dueDate}`]);
  const { id } = await app.find(chassis);
  const link = await app.link(id);
  const { slots } = (await app.call("GET", `/api/book/${link}`)).data;
  assert.equal((await app.call("POST", `/api/book/${link}`, { date: slots.days[1], time: "09:30" })).status, 200);
  return { id, link };
}

test("a visit nobody marked closes after two days, and can still be marked", async (t) => {
  const app = await desk(t);
  const { id } = await booked(app, "UNM1", at(3));
  move(app, id, at(-1));
  await app.call("POST", "/api/dev/run-followups", { now: `${today}T06:00:00Z` });
  assert.ok((await app.find("UNM1")).booking, "one day later staff can still mark it as usual");
  move(app, id, at(-2));
  await app.call("POST", "/api/dev/run-followups", { now: `${today}T06:00:00Z` });
  const row = await app.find("UNM1");
  assert.equal(row.booking, null);
  assert.equal(row.unmarkedVisit.date, at(-2));
  assert.ok(row.lastDueSentAt, "reminders are on again");
  const calls = (await app.call("GET", "/api/today?queue=call")).data.rows;
  assert.equal(calls.some((item) => item.id === id), true);
  assert.equal((await app.call("POST", `/api/customers/${id}/arrival`, { arrival: "waiting" })).status, 409);

  const { arrival_token: token } = app.sql("SELECT arrival_token FROM bookings WHERE customer_id = ?", id)[0];
  assert.equal((await app.call("GET", `/api/staff/arrival/${token}`)).data.closed, false);
  assert.equal((await app.call("POST", `/api/staff/arrival/${token}`, { arrival: "arrived" })).data.booking.status, "completed");
  const done = await app.find("UNM1");
  assert.equal(done.lastService, at(-2));
  assert.equal(done.unmarkedVisit, null);
});

test("an unmarked visit can be marked as did not come", async (t) => {
  const app = await desk(t);
  const { id } = await booked(app, "UNM2", at(3));
  move(app, id, at(-2));
  await app.call("POST", "/api/dev/run-followups", { now: `${today}T01:00:00Z` });
  const marked = await app.call("POST", `/api/customers/${id}/arrival`, { arrival: "not_arrived" });
  assert.equal(marked.data.reminder.sent, true);
  assert.equal(marked.data.customer.noShow.date, at(-2));
  assert.equal((await app.call("GET", "/api/reports?days=30")).status, 200);
});

test("did not come sends the reminder again, and says when it could not", async (t) => {
  const app = await desk(t);
  const { id } = await booked(app, "NOS1", at(3));
  app.sql("INSERT INTO due_reminder_sends (customer_id, due_date, template_name, sent_at) VALUES (?, ?, 'service_due_3_days', ?)", id, at(3), new Date(Date.now() - 2 * 86400000).toISOString());
  const first = await app.call("POST", `/api/customers/${id}/arrival`, { arrival: "not_arrived" });
  assert.equal(first.data.reminder.sent, true);
  const other = await booked(app, "NOS2", at(3), "9876522222");
  await app.call("PATCH", `/api/customers/${other.id}`, { optedOut: true });
  const second = await app.call("POST", `/api/customers/${other.id}/arrival`, { arrival: "not_arrived" });
  assert.equal(second.data.reminder.sent, false);
  assert.match(second.data.reminder.error, /asked not to get/);
});

test("a failed confirmation can be sent again", async (t) => {
  const mock = await botspace(t, { failing: true });
  const app = await desk(t, mock.env);
  const { id } = await booked(app, "CNF1", at(20));
  const [{ k: confirmToken }] = app.sql("SELECT contact_token AS k FROM bookings WHERE customer_id = ?", id);
  assert.equal((await app.call("POST", `/api/staff/contact/${confirmToken}`, { mark: "contacted" })).status, 200);
  const failed = await app.call("POST", `/api/customers/${id}/confirm-booking`);
  assert.equal(failed.data.ok, false);
  assert.equal(failed.data.booking.status, "confirmed");
  mock.failing = false;
  const again = await app.call("POST", `/api/customers/${id}/confirm-booking`);
  assert.equal(again.data.ok, true);
  assert.equal(again.data.again, true);
  assert.equal((await app.call("POST", `/api/customers/${id}/confirm-booking`)).status, 409);

  // Accepted by Botspace, then refused later: it can be sent once more.
  const [message] = app.sql("SELECT wa_id FROM messages WHERE customer_id = ? AND template_name = 'booking_confirmed_jaipur' AND status != 'failed'", id);
  await app.call("POST", "/webhooks/whatsapp", { event: "delivery-update", id: message.wa_id, messageId: message.wa_id, status: "failed", failedReason: "Not on WhatsApp" });
  assert.equal((await app.find("CNF1")).bookingConfirmation.sent, false);
});

test("STOP also ends booking messages", async (t) => {
  const app = await desk(t);
  const { id } = await booked(app, "STP1", at(20));
  const [{ k: stopToken }] = app.sql("SELECT contact_token AS k FROM bookings WHERE customer_id = ?", id);
  assert.equal((await app.call("POST", `/api/staff/contact/${stopToken}`, { mark: "contacted" })).status, 200);
  await app.call("POST", "/api/dev/inbound", { customerId: id, text: "STOP" });
  const confirmed = await app.call("POST", `/api/customers/${id}/confirm-booking`);
  assert.equal(confirmed.data.ok, false);
  assert.match(confirmed.data.error, /asked not to get/);
  const day = app.sql("SELECT slot_date AS d, slot_time AS t FROM bookings WHERE customer_id = ?", id)[0];
  const hourBefore = new Date(Date.parse(`${day.d}T${day.t}:00+05:30`) - 3600000).toISOString();
  await app.call("POST", "/api/dev/run-followups", { now: hourBefore });
  assert.equal(app.sql("SELECT id FROM messages WHERE customer_id = ? AND direction = 'out'", id).length, 0);
  await app.call("POST", "/api/dev/inbound", { customerId: id, text: "START" });
  await app.call("POST", "/api/dev/run-followups", { now: hourBefore });
  assert.equal(app.sql("SELECT id FROM messages WHERE customer_id = ? AND template_name = 'service_booking_2_hour'", id).length, 1);
});

test("a missed reminder day is caught up the next day, once", async (t) => {
  const app = await desk(t);
  await app.call("DELETE", "/api/import/sample");
  await app.import([
    `MIS6,,Missed Six,9876533331,Nexon,,${at(6)}`,
    `MIS2,,Missed Two,9876533332,Nexon,,${at(2)}`,
    `MIS5,,Not Missed,9876533333,Nexon,,${at(5)}`,
    `LATE1,,Missed Today,9876533334,Nexon,,${at(-1)}`,
  ]);
  const run = () => app.call("POST", "/api/dev/run-followups", { now: `${today}T06:00:00Z` });
  await run();
  await run();
  const sent = app.sql("SELECT c.chassis, m.template_name AS name FROM messages m JOIN customers c ON c.id = m.customer_id ORDER BY c.chassis").map((row) => `${row.chassis} ${row.name}`);
  assert.deepEqual(sent, ["LATE1 service_due_today", "MIS2 service_due_3_days", "MIS6 service_due_7_day"]);
});

test("a second reminder on one day needs a yes", async (t) => {
  const app = await desk(t);
  await app.import([`TWI1,,Twice,9876544441,Nexon,,${at(3)}`]);
  const { id } = await app.find("TWI1");
  const send = async (body) => (await app.call("POST", `/api/customers/${id}/remind`, body)).data.result;
  assert.equal((await send()).ok, true);
  assert.equal((await send()).reason, "sent-today");
  assert.equal((await send({ again: true })).ok, true);
});

test("team WhatsApp failures show to CRM staff, late failures included", async (t) => {
  const mock = await botspace(t);
  const app = await desk(t, mock.env);
  await app.call("POST", "/api/team-numbers", { name: "Floor", mobile: "9000000101" });
  await app.call("POST", "/api/users", { userId: "crm-one", password: "staff-pass", role: "user" });
  const { token } = (await app.call("POST", "/api/login", { userId: "crm-one", password: "staff-pass" })).data;
  const { id } = await booked(app, "TEA1", at(20));
  const seen = async () => (await app.call("GET", "/api/today", null, { token })).data.teamFailed.map((row) => row.id);
  assert.deepEqual(await seen(), []);
  const [alert] = app.sql("SELECT wa_id, template_name FROM staff_alert_log");
  assert.ok(alert.wa_id);
  assert.equal(alert.template_name, "service_booking_confirmed");
  await app.call("POST", "/webhooks/whatsapp", { event: "delivery-update", id: alert.wa_id, messageId: alert.wa_id, status: "failed", failedReason: "Not on WhatsApp" });
  assert.deepEqual(await seen(), [id]);
  assert.equal(app.sql("SELECT template_name FROM staff_alert_log")[0].template_name, "service_booking_confirmed");
});

test("mobile numbers are saved as 10 digits, old ones included", async (t) => {
  const app = await desk(t);
  await app.import([`MOB1,,Zero,098290 12345,Nexon,,${at(9)}`, `MOB2,,Plus,+91 98290-12346,Nexon,,${at(9)}`, `MOB3,,Two,"9829012347, 9829012348",Nexon,,${at(9)}`]);
  assert.deepEqual(app.sql("SELECT mobile FROM customers WHERE chassis LIKE 'MOB%' ORDER BY chassis").map((row) => row.mobile), ["9829012345", "9829012346", "9829012347"]);
  app.sql("UPDATE customers SET mobile = '09829012345' WHERE chassis = 'MOB1'");
  app.child.kill("SIGTERM");
  await desk(t, {}, app.dbPath);
  assert.equal(app.sql("SELECT mobile FROM customers WHERE chassis = 'MOB1'")[0].mobile, "9829012345");
});

test("old links stop working and a closed booking hides the number", async (t) => {
  const app = await desk(t);
  const { id, link } = await booked(app, "LNK1", at(20));
  const team = `/api/staff/contact/${app.sql("SELECT contact_token AS k FROM bookings WHERE customer_id = ?", id)[0].k}`;
  assert.equal((await app.call("GET", team)).data.customer.mobile, "9876511111");
  move(app, id, at(-3), ", status = 'cancelled', closed_at = 'x'");
  assert.equal((await app.call("GET", team)).data.customer.mobile, "");
  move(app, id, at(-31));
  assert.equal((await app.call("GET", team)).status, 404);
  const age = (days) => app.sql("UPDATE booking_tokens SET created_at = ? WHERE token = ?", new Date(Date.now() - days * 86400000).toISOString(), link);
  age(200);
  assert.equal((await app.call("GET", `/api/book/${link}`)).status, 200);
  assert.notEqual(await app.link(id), link, "a new message carries a fresh link");
  age(366);
  assert.equal((await app.call("GET", `/api/book/${link}`)).status, 404);
});

test("admin and CRM staff can delete a customer and the related desk records", async (t) => {
  const app = await desk(t);
  await app.call("DELETE", "/api/import/sample");
  await app.call("POST", "/api/team-numbers", { name: "Floor", mobile: "9000000101" });
  await app.call("POST", "/api/users", { userId: "crm-one", password: "staff-pass", role: "user" });
  const { token: staffToken } = (await app.call("POST", "/api/login", { userId: "crm-one", password: "staff-pass" })).data;

  const staffCustomer = await booked(app, "DEL1", at(20), "9876512201");
  await app.call("POST", `/api/customers/${staffCustomer.id}/remind`);
  await app.call("POST", "/api/dev/inbound", { customerId: staffCustomer.id, text: "Please call me" });
  await app.call("POST", `/api/customers/${staffCustomer.id}/call`, { result: "no_answer" });
  const staffLink = app.sql("SELECT contact_token AS k FROM bookings WHERE customer_id = ?", staffCustomer.id)[0].k;
  assert.ok(app.sql("SELECT id FROM messages WHERE customer_id = ?", staffCustomer.id).length);
  assert.ok(app.sql("SELECT id FROM bookings WHERE customer_id = ?", staffCustomer.id).length);
  assert.ok(app.sql("SELECT id FROM staff_alert_log WHERE customer_id = ?", staffCustomer.id).length);

  const unsigned = await app.call("DELETE", `/api/customers/${staffCustomer.id}`, null, { token: "" });
  assert.equal(unsigned.status, 401);

  const removed = await app.call("DELETE", `/api/customers/${staffCustomer.id}`, null, { token: staffToken });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.ok, true);
  assert.equal((await app.call("GET", `/api/customers/${staffCustomer.id}`)).status, 404);
  assert.equal((await app.call("GET", `/api/customers?q=DEL1`)).data.rows.length, 0);
  assert.equal((await app.call("GET", "/api/today?q=DEL1")).data.rows.length, 0);
  assert.equal((await app.call("GET", `/api/bookings?from=${at(20)}`)).data.days.some((day) => day.bookings.some((car) => car.customerId === staffCustomer.id)), false);
  assert.equal((await app.call("GET", "/api/chats?view=all&q=DEL1")).data.chats.length, 0);
  assert.equal((await app.call("GET", "/api/campaigns")).data.audiences.all.total, 0);
  assert.equal((await app.call("GET", `/api/book/${staffCustomer.link}`)).status, 404);
  assert.equal((await app.call("GET", `/api/staff/contact/${staffLink}`)).status, 404);
  for (const table of ["messages", "bookings", "booking_tokens", "staff_alert_log", "due_reminder_sends", "reminder_attempts", "call_logs", "thread_reads"]) {
    assert.equal(app.sql(`SELECT COUNT(*) AS n FROM ${table} WHERE customer_id = ?`, staffCustomer.id)[0].n, 0, table);
  }
  await app.call("POST", "/api/dev/run-followups", { now: `${today}T06:00:00Z` });
  assert.equal(app.sql("SELECT id FROM messages WHERE customer_id = ?", staffCustomer.id).length, 0);

  const adminCustomer = await booked(app, "DEL2", at(21), "9876512202");
  const adminRemoved = await app.call("DELETE", `/api/customers/${adminCustomer.id}`);
  assert.equal(adminRemoved.status, 200);
  assert.equal((await app.call("GET", `/api/customers/${adminCustomer.id}`)).status, 404);
  assert.equal((await app.find("DEL2")), undefined);
});
