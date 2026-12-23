import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

function alertLog(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare("SELECT * FROM staff_alert_log ORDER BY id").all();
  } finally {
    db.close();
  }
}

// A live install starts empty, so live tests bring their own customer.
async function importCustomer(base, token) {
  const response = await fetch(`${base}/api/import/csv`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/csv" },
    body: `Chassis No,Registration No,Customer Name,Mobile No,Model,Next Service Date\nMATLIVE9,RJ14LV0009,Live Customer,9876500209,Nexon,${todayIso()}`,
  });
  assert.equal(response.status, 200);
}

function tokenFromUrl(url, prefix) {
  const match = String(url || "").match(new RegExp(`${prefix}/([a-f0-9]+)`));
  return match ? match[1] : "";
}

async function startDesk(extraEnv = {}) {
  const dbDir = mkdtempSync(join(tmpdir(), "staff-alert-test-"));
  const dbPath = join(dbDir, "test.sqlite");
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: dbPath,
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "staff-alert-secret",
      ALLOW_TEST_CLOCK: "1",
      STAFF_ALERT_INTERVAL_MS: "600000",
      FOLLOWUP_TICK_MS: "600000",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForHealth(base);
  return { child, base, dbPath };
}

async function startMockBotspace({ rejectStaff = false } = {}) {
  const received = [];
  const state = { rejectStaff };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : {};
    received.push({ url: req.url, body });
    if (req.url.includes("/delivery-status")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { status: "SENT" } }));
      return;
    }
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { _id: "msg-staff", failed: false } }));
      return;
    }
    const templateId = String(body.templateId || "");
    if (state.rejectStaff && (templateId === "service_booking_confirmed" || templateId.startsWith("staff_"))) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Template service_booking_confirmed is not approved", statusCode: 400 }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: { id: `msg-${received.length}`, status: "accepted" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, received, state, port: server.address().port };
}

test("admin saves team numbers, staff stay blocked, and booking sends staff alerts", async () => {
  const { child, base, dbPath } = await startDesk();
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;

    const createdStaff = await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "crm-staff", password: "staff-pass", role: "user" },
    });
    assert.equal(createdStaff.response.status, 200);
    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffToken = staffLogin.data.token;

    const createdAdmin = await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "desk-admin-2", password: "admin-pass", role: "admin" },
    });
    const secondAdminLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin-2", password: "admin-pass" },
    });
    const secondAdminToken = secondAdminLogin.data.token;
    assert.equal(createdAdmin.response.status, 200);

    const staffSettings = await json(base, "/api/settings", {
      method: "PATCH",
      token: staffToken,
      body: { dealership: "Should not save" },
    });
    assert.equal(staffSettings.response.status, 403);
    const staffNumbers = await json(base, "/api/team-numbers", { token: staffToken });
    assert.equal(staffNumbers.response.status, 403);

    const badMobile = await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Desk lead", mobile: "12345" },
    });
    assert.equal(badMobile.response.status, 400);

    const first = await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Desk lead", mobile: "9000000101" },
    });
    assert.equal(first.response.status, 200);
    assert.equal(first.data.number.mobile, "9000000101");

    const duplicate = await json(base, "/api/team-numbers", {
      method: "POST",
      token: secondAdminToken,
      body: { name: "Same number", mobile: "919000000101" },
    });
    assert.equal(duplicate.response.status, 409);

    const second = await json(base, "/api/team-numbers", {
      method: "POST",
      token: secondAdminToken,
      body: { name: "Floor lead", mobile: "919000000102" },
    });
    assert.equal(second.response.status, 200);

    const edited = await json(base, `/api/team-numbers/${second.data.number.id}`, {
      method: "PATCH",
      token: adminToken,
      body: { name: "Floor lead", mobile: "9000000103" },
    });
    assert.equal(edited.response.status, 200);
    assert.equal(edited.data.number.mobile, "9000000103");

    const listed = await json(base, "/api/team-numbers", { token: adminToken });
    assert.equal(listed.response.status, 200);
    assert.equal(listed.data.numbers.length, 2);

    const users = await json(base, "/api/users", { token: adminToken });
    assert.equal(users.data.users.some((row) => row.userId === "Desk lead"), false);

    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customer = dashboard.data.customers.find((row) => row.mobile);
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const bookingToken = preview.data.token;
    const slots = await json(base, `/api/book/${bookingToken}`);
    const date = slots.data.slots.days[0];
    const time = slots.data.slots.times[0];

    const booked = await json(base, `/api/book/${bookingToken}`, {
      method: "POST",
      body: { date, time },
    });
    assert.equal(booked.response.status, 200);
    assert.equal(booked.data.confirmation.sent, false);
    assert.equal(booked.data.confirmation.templateName, "booking_confirmed_jaipur");
    assert.ok(booked.data.followUpReminderAt);

    const customerBook = await json(base, `/api/book/${bookingToken}`);
    assert.equal(customerBook.data.booking.contact_token, undefined);
    assert.equal(customerBook.data.booking.arrival_token, undefined);

    let log = alertLog(dbPath);
    const bookingAlerts = log.filter((row) => row.kind === "booking");
    assert.equal(bookingAlerts.length, 1);
    assert.equal(bookingAlerts[0].template_name, "service_booking_confirmed");
    assert.equal(bookingAlerts[0].status, "recorded");
    assert.match(bookingAlerts[0].body, /Hello team, a customer booked a service slot/);
    assert.match(bookingAlerts[0].body, /\/staff\/contact\//);
    assert.equal(bookingAlerts.every((row) => row.status === "recorded"), true);
    const assigned = await json(base, `/api/customers/${customer.id}`, { token: staffToken });
    assert.ok(assigned.data.customer.booking.assignedName);
    assert.equal(assigned.data.customer.booking.assignedMobile, bookingAlerts[0].mobile);

    const contactToken = tokenFromUrl(bookingAlerts[0].staff_url, "/staff/contact");
    assert.ok(contactToken);
    const contactPage = await json(base, `/api/staff/contact/${contactToken}`);
    assert.equal(contactPage.response.status, 200);
    assert.equal(contactPage.data.customer.name, customer.name);
    assert.equal(contactPage.data.booking.status, "booked");
    assert.equal(contactPage.data.booking.contactStatus, "");
    assert.equal(contactPage.data.confirmation.canSend, false);
    assert.equal(contactPage.data.confirmation.canConfirm, false);
    assert.equal(contactPage.data.confirmation.sent, false);

    const contacted = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(contacted.response.status, 200);
    assert.equal(contacted.data.booking.contactStatus, "contacted");
    assert.equal(contacted.data.booking.status, "booked");
    assert.equal(contacted.data.confirmation.canConfirm, true);
    assert.equal(contacted.data.confirmation.canSend, false);
    assert.equal(contacted.data.confirmation.sent, false);

    const afterContact = await json(base, "/api/crm", { token: staffToken });
    const crmRow = afterContact.data.bookings.find((row) => row.id === customer.id);
    assert.equal(crmRow.booking.contactStatus, "contacted");
    assert.ok(crmRow.booking.contactedAt);
    assert.equal(crmRow.booking.status, "booked");

    const thread = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(thread.data.messages.some((message) => /is confirmed for/.test(message.body)), false);
    assert.equal(thread.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 0);
    assert.equal(thread.data.messages.filter((message) => message.templateName === "service_booking_confirmed").length, 0);

    const changed = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "not_contacted" },
    });
    assert.equal(changed.data.booking.contactStatus, "not_contacted");
    assert.equal(changed.data.confirmation.canSend, false);
    assert.equal(changed.data.confirmation.canConfirm, false);
    assert.equal(changed.data.callback.open, true);
    const blockedSend = await json(base, `/api/staff/contact/${contactToken}/confirmation`, { method: "POST" });
    assert.equal(blockedSend.response.status, 409);

    const calledAgain = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(calledAgain.data.booking.contactStatus, "contacted");
    assert.equal(calledAgain.data.confirmation.canConfirm, true);
    const confirmed = await json(base, `/api/customers/${customer.id}/confirm-booking`, {
      method: "POST",
      token: staffToken,
    });
    assert.equal(confirmed.response.status, 200);
    assert.equal(confirmed.data.booking.status, "confirmed");
    assert.equal(confirmed.data.templateName, "booking_confirmed_jaipur");
    const afterConfirm = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(afterConfirm.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);
    assert.equal(afterConfirm.data.messages.some((message) => /is confirmed for/.test(message.body)), false);

    await json(base, "/api/dev/clock", {
      method: "POST",
      body: { now: `${date}T07:59:00+05:30` },
    });
    await json(base, "/api/dev/staff-alerts", { method: "POST" });
    log = alertLog(dbPath);
    assert.equal(log.filter((row) => row.kind === "today").length, 0);

    await json(base, "/api/dev/clock", {
      method: "POST",
      body: { now: `${date}T08:00:00+05:30` },
    });
    await json(base, "/api/dev/staff-alerts", { method: "POST" });
    log = alertLog(dbPath);
    const todayAlerts = log.filter((row) => row.kind === "today");
    assert.equal(todayAlerts.length, 1);
    assert.equal(todayAlerts[0].mobile, bookingAlerts[0].mobile);
    assert.equal(todayAlerts[0].template_name, "staff_booking_today");
    assert.match(todayAlerts[0].body, /must arrive today/);
    assert.match(todayAlerts[0].body, /\/staff\/arrival\//);

    const arrivalToken = tokenFromUrl(todayAlerts[0].staff_url, "/staff/arrival");
    const arrivalPage = await json(base, `/api/staff/arrival/${arrivalToken}`);
    assert.equal(arrivalPage.response.status, 200);
    assert.equal(arrivalPage.data.booking.arrival, "waiting");

    const fourHour = time === "09:30" ? "13:30" : time === "11:00" ? "15:00" : "19:30";
    await json(base, "/api/dev/clock", {
      method: "POST",
      body: { now: `${date}T${fourHour}:00+05:30` },
    });
    await json(base, "/api/dev/staff-alerts", { method: "POST" });
    log = alertLog(dbPath);
    const showupAlerts = log.filter((row) => row.kind === "showup");
    assert.equal(showupAlerts.length, 1);
    assert.equal(showupAlerts[0].mobile, bookingAlerts[0].mobile);
    assert.equal(showupAlerts[0].template_name, "staff_booking_showup");
    assert.match(showupAlerts[0].body, /has passed/);

    const laterNumber = await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Late add", mobile: "9000000104" },
    });
    assert.equal(laterNumber.response.status, 200);
    await json(base, "/api/dev/staff-alerts", { method: "POST" });
    log = alertLog(dbPath);
    assert.equal(log.filter((row) => row.kind === "booking" && row.mobile.endsWith("9000000104")).length, 0);

    const noShow = await json(base, `/api/staff/arrival/${arrivalToken}`, {
      method: "POST",
      body: { arrival: "not_arrived" },
    });
    assert.equal(noShow.response.status, 200);
    assert.equal(noShow.data.booking.arrival, "not_arrived");
    assert.equal(noShow.data.closed, true);

    const afterNoShow = await json(base, "/api/dashboard?filter=booked", { token: adminToken });
    const noShowRow = afterNoShow.data.customers.find((row) => row.id === customer.id);
    assert.equal(noShowRow.booking, null);
    assert.equal(noShowRow.noShow.arrival, "not_arrived");
    assert.ok(["due", "overdue"].includes(noShowRow.status));

    const reminderThread = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(reminderThread.data.messages.some((message) => /due for service/.test(message.body)), true);
    assert.equal(
      reminderThread.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length,
      1
    );
    await json(base, "/api/dev/run-followups", {
      method: "POST",
      token: adminToken,
      body: { now: booked.data.followUpReminderAt },
    });
    const afterCancelledReminder = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(
      afterCancelledReminder.data.messages.some((message) => message.templateName === "service_booking_2_hour"),
      false
    );

    const reopen = await json(base, `/api/book/${bookingToken}`);
    assert.equal(reopen.data.booking, null);
    const rebooked = await json(base, `/api/book/${bookingToken}`, {
      method: "POST",
      body: { date: reopen.data.slots.days[1] || date, time: reopen.data.slots.times[1] || time },
    });
    assert.equal(rebooked.response.status, 200);

    const keptFirst = await json(base, `/api/staff/arrival/${arrivalToken}`, {
      method: "POST",
      body: { arrival: "arrived" },
    });
    assert.equal(keptFirst.data.booking.arrival, "not_arrived");

    const removed = await json(base, `/api/team-numbers/${first.data.number.id}`, {
      method: "DELETE",
      token: adminToken,
    });
    assert.equal(removed.response.status, 200);
    const afterRemove = await json(base, "/api/team-numbers", { token: adminToken });
    assert.equal(afterRemove.data.numbers.some((row) => row.id === first.data.number.id), false);
  } finally {
    child.kill("SIGTERM");
  }
});

test("arrived skips the four-hour alert and unanswered arrival stays waiting", async () => {
  const { child, base, dbPath } = await startDesk();
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;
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
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Desk lead", mobile: "9000000101" },
    });

    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customers = dashboard.data.customers.filter((row) => row.mobile);
    const first = customers[0];
    const second = customers[1];
    const firstPreview = await json(base, `/api/customers/${first.id}/preview`, { token: adminToken });
    const secondPreview = await json(base, `/api/customers/${second.id}/preview`, { token: adminToken });
    const firstSlots = await json(base, `/api/book/${firstPreview.data.token}`);
    const date = firstSlots.data.slots.days[0];
    const time = firstSlots.data.slots.times[0];
    await json(base, `/api/book/${firstPreview.data.token}`, { method: "POST", body: { date, time } });
    await json(base, `/api/book/${secondPreview.data.token}`, {
      method: "POST",
      body: { date, time },
    });

    const arrivalFromDb = new DatabaseSync(dbPath);
    const arrivalToken = arrivalFromDb.prepare("SELECT arrival_token FROM bookings WHERE customer_id = ?").get(first.id).arrival_token;
    arrivalFromDb.close();
    assert.ok(arrivalToken);

    const arrived = await json(base, `/api/staff/arrival/${arrivalToken}`, {
      method: "POST",
      body: { arrival: "arrived" },
    });
    assert.equal(arrived.response.status, 200);
    assert.equal(arrived.data.booking.arrival, "arrived");

    const fourHour = time === "09:30" ? "13:30" : "15:00";
    await json(base, "/api/dev/clock", { method: "POST", body: { now: `${date}T${fourHour}:00+05:30` } });
    await json(base, "/api/dev/staff-alerts", { method: "POST" });
    const log = alertLog(dbPath);
    assert.equal(log.filter((row) => row.kind === "showup" && row.customer_id === first.id).length, 0);
    assert.equal(log.filter((row) => row.kind === "showup" && row.customer_id === second.id).length, 1);

    const stillWaiting = await json(base, "/api/crm", { token: staffToken });
    const waitingRow = stillWaiting.data.bookings.find((row) => row.id === second.id);
    assert.equal(waitingRow.booking.arrival, "waiting");
    assert.ok(waitingRow.booking);

    const crmNoShow = await json(base, `/api/customers/${second.id}/arrival`, {
      method: "POST",
      token: staffToken,
      body: { arrival: "not_arrived" },
    });
    assert.equal(crmNoShow.response.status, 200);
    assert.equal(crmNoShow.data.customer.booking, null);
    assert.equal(crmNoShow.data.customer.noShow.arrival, "not_arrived");
  } finally {
    child.kill("SIGTERM");
  }
});

test("booking still succeeds when no team numbers are saved", async () => {
  const { child, base, dbPath } = await startDesk();
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;
    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customer = dashboard.data.customers.find((row) => row.mobile);
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date: slots.data.slots.days[0], time: slots.data.slots.times[0] },
    });
    assert.equal(booked.response.status, 200);
    assert.equal(alertLog(dbPath).length, 0);

    const saved = await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "cre", mobile: "8890589911" },
    });
    assert.equal(saved.response.status, 200);
    await json(base, "/api/dev/staff-alerts", { method: "POST" });
    const log = alertLog(dbPath);
    assert.equal(log.length, 1);
    assert.equal(log[0].kind, "booking");
    assert.equal(log[0].mobile, "918890589911");
    assert.equal(log[0].status, "recorded");
  } finally {
    child.kill("SIGTERM");
  }
});

test("live booking sends service_booking_confirmed to one saved team number", async () => {
  const mock = await startMockBotspace();
  const { child, base, dbPath } = await startDesk({
    BOTSPACE_API_KEY: "test-key",
    BOTSPACE_CHANNEL_ID: "test-channel",
    BOTSPACE_BASE_URL: `http://127.0.0.1:${mock.port}`,
    BOTSPACE_DELIVERY_WAIT_MS: "0",
    STAFF_ALERT_RETRY_MS: "0",
  });
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "cre", mobile: "8890589911" },
    });
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Floor lead", mobile: "9000000199" },
    });
    await importCustomer(base, adminToken);
    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customer = dashboard.data.customers.find((row) => row.mobile);
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date: slots.data.slots.days[0], time: slots.data.slots.times[0] },
    });
    assert.equal(booked.response.status, 200);

    const staffSends = mock.received.filter((item) => item.body && item.body.templateId === "service_booking_confirmed");
    assert.equal(staffSends.length, 1);
    assert.equal(mock.received.some((item) => item.body && item.body.templateId === "staff_booking_alert"), false);
    assert.equal(mock.received.some((item) => item.body && item.body.templateId === "booking_confirmed_jaipur"), false);
    assert.ok(["+918890589911", "+919000000199"].includes(staffSends[0].body.phone));
    assert.equal(staffSends[0].body.variables.length, 6);
    assert.match(staffSends[0].body.variables[5], /\/staff\/contact\//);

    const log = alertLog(dbPath).filter((row) => row.kind === "booking");
    assert.equal(log.length, 1);
    assert.equal(log.every((row) => row.template_name === "service_booking_confirmed"), true);
    assert.equal(log.every((row) => row.status === "sent"), true);

    const after = await json(base, "/api/dashboard", { token: adminToken });
    assert.equal(after.data.stats.staffAlertsSent, 1);
    assert.equal(after.data.stats.staffAlertsFailed, 0);
    assert.equal(after.data.staffAlertSends.every((item) => item.status === "sent"), true);
  } finally {
    child.kill("SIGTERM");
    mock.server.close();
  }
});

test("failed staff booking WhatsApp is recorded and retried", async () => {
  const mock = await startMockBotspace({ rejectStaff: true });
  const { child, base, dbPath } = await startDesk({
    BOTSPACE_API_KEY: "test-key",
    BOTSPACE_CHANNEL_ID: "test-channel",
    BOTSPACE_BASE_URL: `http://127.0.0.1:${mock.port}`,
    BOTSPACE_DELIVERY_WAIT_MS: "0",
    STAFF_ALERT_RETRY_MS: "0",
  });
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "cre", mobile: "8890589911" },
    });
    await importCustomer(base, adminToken);
    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customer = dashboard.data.customers.find((row) => row.mobile);
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date: slots.data.slots.days[0], time: slots.data.slots.times[0] },
    });
    assert.equal(booked.response.status, 200);

    const failedLog = alertLog(dbPath).filter((row) => row.kind === "booking");
    assert.equal(failedLog.length, 1);
    assert.equal(failedLog[0].template_name, "service_booking_confirmed");
    assert.equal(failedLog.every((row) => row.status === "failed"), true);
    assert.match(failedLog[0].error, /not approved/);
    assert.equal(mock.received.some((item) => item.body && item.body.templateId === "service_booking_confirmed"), true);
    assert.equal(mock.received.some((item) => item.body && item.body.templateId === "staff_booking_alert"), false);

    const afterFail = await json(base, "/api/dashboard", { token: adminToken });
    assert.equal(afterFail.data.stats.staffAlertsSent, 0);
    assert.equal(afterFail.data.stats.staffAlertsFailed, 1);
    assert.equal(afterFail.data.staffAlertSends[0].status, "failed");
    assert.equal(afterFail.data.staffAlertSends[0].templateName, "service_booking_confirmed");
    assert.match(afterFail.data.staffAlertSends[0].error, /not approved/);
    assert.equal(afterFail.data.staffAlertSends[0].teamName, "cre");

    mock.state.rejectStaff = false;
    await json(base, "/api/dev/staff-alerts", { method: "POST" });
    const retried = alertLog(dbPath).filter((row) => row.kind === "booking");
    assert.equal(retried.some((row) => row.status === "sent" && row.mobile === "918890589911" && row.template_name === "service_booking_confirmed"), true);

    const afterRetry = await json(base, "/api/dashboard", { token: adminToken });
    assert.equal(afterRetry.data.stats.staffAlertsSent, 1);
    assert.equal(afterRetry.data.stats.staffAlertsFailed, 0);
    assert.equal(afterRetry.data.staffAlertSends.some((item) => item.status === "sent" && item.templateName === "service_booking_confirmed"), true);

    const contactToken = tokenFromUrl(retried.find((row) => row.status === "sent").staff_url, "/staff/contact");
    const contacted = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(contacted.response.status, 200);
    assert.equal(contacted.data.confirmation.canConfirm, true);
    assert.equal(contacted.data.confirmation.canSend, false);
    const creConfirm = await json(base, `/api/staff/contact/${contactToken}/confirm`, { method: "POST" });
    assert.equal(creConfirm.response.status, 200);
    assert.equal(creConfirm.data.confirmation.canSend, true);
    const sent = await json(base, `/api/staff/contact/${contactToken}/confirmation`, { method: "POST" });
    assert.equal(sent.response.status, 200);
    assert.equal(sent.data.confirmation.sent, true);
    assert.equal(sent.data.booking.status, "confirmed");
    const confirmSends = mock.received.filter((item) => item.body && item.body.templateId === "booking_confirmed_jaipur");
    assert.equal(confirmSends.length, 1);
    assert.equal(mock.received.some((item) => item.body && item.body.templateId === "booking_confirmed"), false);
    assert.equal(confirmSends[0].body.variables.length, 4);
  } finally {
    child.kill("SIGTERM");
    mock.server.close();
  }
});

test("desk staff book sends service_booking_confirmed to one saved team number", async () => {
  const mock = await startMockBotspace();
  const { child, base, dbPath } = await startDesk({
    BOTSPACE_API_KEY: "test-key",
    BOTSPACE_CHANNEL_ID: "test-channel",
    BOTSPACE_BASE_URL: `http://127.0.0.1:${mock.port}`,
    BOTSPACE_DELIVERY_WAIT_MS: "0",
    STAFF_ALERT_RETRY_MS: "0",
  });
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "cre", mobile: "8890589911" },
    });
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Floor lead", mobile: "9000000199" },
    });
    await importCustomer(base, adminToken);
    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customer = dashboard.data.customers.find((row) => row.mobile);
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const booked = await json(base, `/api/customers/${customer.id}/book`, {
      method: "POST",
      token: adminToken,
      body: { date: slots.data.slots.days[0], time: slots.data.slots.times[0] },
    });
    assert.equal(booked.response.status, 200);

    const staffSends = mock.received.filter((item) => item.body && item.body.templateId === "service_booking_confirmed");
    assert.equal(staffSends.length, 1);
    assert.equal(mock.received.some((item) => item.body && item.body.templateId === "staff_booking_alert"), false);
    assert.ok(["+918890589911", "+919000000199"].includes(staffSends[0].body.phone));
    assert.equal(staffSends[0].body.variables.length, 6);
    assert.match(staffSends[0].body.variables[5], /\/staff\/contact\//);
    assert.equal(staffSends.some((item) => item.body.phone === `+91${String(customer.mobile).replace(/\D/g, "").slice(-10)}`), false);

    const customerConfirm = mock.received.filter((item) => item.body && item.body.templateId === "booking_confirmed_jaipur");
    assert.equal(customerConfirm.length, 1);
    assert.equal(customerConfirm[0].body.phone, `+91${customer.mobile}`);

    const log = alertLog(dbPath).filter((row) => row.kind === "booking");
    assert.equal(log.length, 1);
    assert.equal(log.every((row) => row.template_name === "service_booking_confirmed"), true);
    assert.equal(log.every((row) => row.status === "sent"), true);

    const thread = await json(base, `/api/threads/${customer.id}`, { token: adminToken });
    assert.equal(thread.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);
    assert.equal(thread.data.messages.some((message) => message.templateName === "service_booking_confirmed"), false);
  } finally {
    child.kill("SIGTERM");
    mock.server.close();
  }
});

test("each booking goes to one CRE, both saved numbers get used, and CRE stats include TAT", async () => {
  const { child, base, dbPath } = await startDesk();
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "cre", mobile: "8890589911" },
    });
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Floor lead", mobile: "9000000199" },
    });
    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customers = dashboard.data.customers.filter((row) => row.mobile).slice(0, 2);
    assert.equal(customers.length, 2);

    const booked = [];
    for (const [index, customer] of customers.entries()) {
      const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
      const slots = await json(base, `/api/book/${preview.data.token}`);
      const result = await json(base, `/api/book/${preview.data.token}`, {
        method: "POST",
        body: { date: slots.data.slots.days[0], time: slots.data.slots.times[index] || slots.data.slots.times[0] },
      });
      assert.equal(result.response.status, 200);
      const row = await json(base, `/api/customers/${customer.id}`, { token: adminToken });
      booked.push({ customer, booking: row.data.customer.booking });
    }

    const mobiles = booked.map((row) => row.booking.assignedMobile).sort();
    assert.deepEqual(mobiles, ["8890589911", "9000000199"].map((value) => `91${value}`).sort());
    assert.equal(new Set(booked.map((row) => row.booking.assignedName)).size, 2);
    const log = alertLog(dbPath).filter((row) => row.kind === "booking");
    assert.equal(log.length, 2);
    assert.equal(new Set(log.map((row) => row.mobile)).size, 2);

    const first = booked[0];
    const contactToken = tokenFromUrl(log.find((row) => row.customer_id === first.customer.id).staff_url, "/staff/contact");
    await json(base, `/api/staff/contact/${contactToken}`, { method: "POST", body: { mark: "contacted" } });
    const creConfirm = await json(base, `/api/staff/contact/${contactToken}/confirm`, { method: "POST" });
    assert.equal(creConfirm.response.status, 200);
    const confirmed = await json(base, `/api/staff/contact/${contactToken}/confirmation`, { method: "POST" });
    assert.equal(confirmed.response.status, 200);
    await json(base, `/api/customers/${first.customer.id}/arrival`, {
      method: "POST",
      token: adminToken,
      body: { arrival: "arrived" },
    });

    const reports = await json(base, "/api/reports?days=7", { token: adminToken });
    assert.equal(reports.response.status, 200);
    await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "crm-stats", password: "staff-pass", role: "user" },
    });
    const crmLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-stats", password: "staff-pass" },
    });
    const crmStats = await json(base, "/api/cre-stats?days=7", { token: crmLogin.data.token });
    assert.equal(crmStats.response.status, 200);
    assert.equal(crmStats.data.cre.length, 2);
    assert.equal((await json(base, "/api/reports?days=7", { token: crmLogin.data.token })).response.status, 403);
    assert.equal(reports.data.cre.length, 2);
    assert.equal(reports.data.cre.every((row) => row.assigned === 1), true);
    const firstCre = reports.data.cre.find((row) => row.mobile === first.booking.assignedMobile);
    assert.equal(firstCre.connected, 1);
    assert.equal(firstCre.confirmed, 1);
    assert.equal(firstCre.arrived, 1);
    assert.equal(firstCre.connectedRate, 100);
    assert.equal(firstCre.showUpRate, 100);
    assert.ok(firstCre.avgCallTatMs >= 0);
    assert.ok(firstCre.avgConfirmTatMs >= 0);
    const lead = reports.data.creLeads.find((row) => row.customerId === first.customer.id);
    assert.ok(lead.alertAt);
    assert.ok(lead.contactedAt);
    assert.ok(lead.confirmedAt);
    assert.ok(lead.callTatMs >= 0);
    assert.ok(lead.confirmTatMs >= 0);
  } finally {
    child.kill("SIGTERM");
  }
});

test("Could not reach starts a 15-minute desk callback until the slot, then follow-up restarts", async () => {
  const { child, base, dbPath } = await startDesk();
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;
    await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "crm-callback", password: "staff-pass", role: "user" },
    });
    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-callback", password: "staff-pass" },
    });
    const staffToken = staffLogin.data.token;
    await json(base, "/api/settings", {
      method: "PATCH",
      token: adminToken,
      body: { reminderFromHour: "0", reminderUntilHour: "24" },
    });
    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Callback CRE", mobile: "9000000411" },
    });
    const due = todayIso();
    const imported = await fetch(`${base}/api/import/csv`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "text/csv" },
      body: `Chassis No,Registration No,Customer Name,Mobile No,Model,Next Service Date\nMATCALL1,RJ14CB0001,Missed Call Customer,9876500411,Nexon,${due}`,
    });
    assert.equal(imported.status, 200);
    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customer = dashboard.data.customers.find((row) => row.chassis === "MATCALL1");
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const date = slots.data.slots.days[0];
    const time = slots.data.slots.times[slots.data.slots.times.length - 1];
    const slotAt = new Date(`${date}T${time}:00+05:30`);
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date, time },
    });
    assert.equal(booked.response.status, 200);
    await json(base, "/api/dev/clock", {
      method: "POST",
      body: { now: new Date(slotAt.getTime() - 40 * 60 * 1000).toISOString() },
    });
    const bookingAlerts = alertLog(dbPath).filter((row) => row.kind === "booking");
    assert.equal(bookingAlerts.length, 1);
    const contactToken = tokenFromUrl(bookingAlerts[0].staff_url, "/staff/contact");
    const beforeCall = await json(base, `/api/staff/contact/${contactToken}`);
    assert.equal(beforeCall.data.confirmation.canConfirm, false);
    assert.equal(beforeCall.data.confirmation.canSend, false);

    const missed = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "not_contacted" },
    });
    assert.equal(missed.response.status, 200);
    assert.equal(missed.data.booking.contactStatus, "not_contacted");
    assert.equal(missed.data.callback.open, true);
    assert.equal(missed.data.callback.due, false);
    assert.equal(missed.data.confirmation.canConfirm, false);
    assert.equal(missed.data.confirmation.canSend, false);
    const crmMissed = await json(base, "/api/crm", { token: staffToken });
    const crmRow = crmMissed.data.bookings.find((row) => row.id === customer.id);
    assert.equal(crmRow.booking.callbackOpen, true);
    const todayCall = await json(base, "/api/today?queue=call", { token: staffToken });
    assert.equal(todayCall.data.rows.some((row) => row.id === customer.id && row.booking?.callbackOpen), true);
    const savedDb = new DatabaseSync(dbPath);
    const saved = savedDb.prepare("SELECT contact_status, contacted_at, callback_open, status FROM bookings WHERE customer_id = ?").get(customer.id);
    savedDb.close();
    assert.equal(saved.contact_status, "not_contacted");
    assert.ok(saved.contacted_at);
    assert.equal(saved.callback_open, 1);
    assert.equal(saved.status, "booked");

    await json(base, "/api/dev/clock", {
      method: "POST",
      body: { now: new Date(slotAt.getTime() - 24 * 60 * 1000).toISOString() },
    });
    const tick = await json(base, "/api/dev/staff-alerts", { method: "POST" });
    assert.equal(tick.response.status, 200);
    assert.equal(tick.data.reminded, 1);
    const duePage = await json(base, `/api/staff/contact/${contactToken}`);
    assert.equal(duePage.data.callback.open, true);
    assert.equal(duePage.data.callback.due, true);
    const afterTick = alertLog(dbPath);
    assert.equal(afterTick.every((row) => ["booking", "today", "showup"].includes(row.kind)), true);
    assert.equal(afterTick.some((row) => /callback/i.test(row.template_name)), false);
    assert.equal(afterTick.some((row) => !["service_booking_confirmed", "staff_booking_today", "staff_booking_showup"].includes(row.template_name)), false);
    const beforeSlotFollowUp = await json(base, `/api/customers/${customer.id}/remind`, {
      method: "POST",
      token: adminToken,
    });
    assert.equal(beforeSlotFollowUp.data.result.reason, "booked");

    await json(base, "/api/dev/clock", {
      method: "POST",
      body: { now: slotAt.toISOString() },
    });
    const afterSlot = await json(base, "/api/dev/staff-alerts", { method: "POST" });
    assert.equal(afterSlot.data.restartIds.includes(customer.id), true);
    const closedDb = new DatabaseSync(dbPath);
    const closed = closedDb.prepare("SELECT status, closed_at, callback_open FROM bookings WHERE customer_id = ?").get(customer.id);
    closedDb.close();
    assert.equal(closed.status, "cancelled");
    assert.ok(closed.closed_at);
    assert.equal(closed.callback_open, 0);
    const afterClose = await json(base, `/api/customers/${customer.id}`, { token: staffToken });
    assert.equal(afterClose.data.customer.booking, null);
    assert.equal(afterClose.data.customer.followUpStopped, false);
    await json(base, "/api/dev/run-followups", {
      method: "POST",
      token: adminToken,
      body: { now: slotAt.toISOString() },
    });
    const thread = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(
      thread.data.messages.some((message) => ["service_due_7_day", "service_due_3_days", "service_due_1_day", "service_due_today"].includes(message.templateName)),
      true
    );
  } finally {
    child.kill("SIGTERM");
  }
});

