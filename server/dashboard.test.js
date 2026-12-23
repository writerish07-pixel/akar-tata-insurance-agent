import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { addDaysIso, todayIso } from "./csv.js";
import { twoHourReminderAt } from "./templates.js";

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

test("admin dashboard shows reminder, confirmation, 2-hour, and read-only booking status", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "dashboard-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "dashboard-test-secret",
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
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    assert.equal(login.response.status, 200);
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

    const today = todayIso();
    const csv = csvFor([
      `MATDASH7,MH12DA0007,Seven Day,9876500207,Nexon,2028-01-01,2026-01-01,${addDaysIso(today, 7)}`,
      `MATDASH0,MH12DA0000,Due Today,9876500200,Altroz,2028-01-01,2026-01-01,${today}`,
      `MATDASHX,MH12DA00XX,Overdue One,9876500299,Punch,2028-01-01,2026-01-01,${addDaysIso(today, -3)}`,
    ]);
    const imported = await fetch(`${base}/api/import/csv`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "text/csv",
      },
      body: csv,
    });
    assert.equal(imported.status, 200);

    const before = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    assert.equal(before.response.status, 200);
    const byChassis = Object.fromEntries(before.data.customers.map((row) => [row.chassis, row]));
    const dueSoon = byChassis.MATDASH7;
    assert.ok(dueSoon);
    assert.equal(dueSoon.customerFollowUp, "on");
    assert.equal(dueSoon.nextDueTemplate, "service_due_7_day");
    assert.equal(byChassis.MATDASH0.nextDueTemplate, "service_due_today");
    assert.equal(before.data.stats.dueSoon >= 2, true);
    assert.equal(before.data.stats.overdue >= 1, true);
    assert.ok(Array.isArray(before.data.bookings));
    assert.ok(Array.isArray(before.data.reminderSends));
    assert.equal(before.data.stats.booked, 0);
    assert.equal(before.data.stats.followUpStopped, 0);

    const reminded = await json(base, `/api/customers/${dueSoon.id}/remind`, {
      method: "POST",
      token: adminToken,
    });
    assert.equal(reminded.response.status, 200);
    assert.equal(reminded.data.result.templateName, "service_due_7_day");

    const preview = await json(base, `/api/customers/${dueSoon.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const date = slots.data.slots.days[0];
    const time = slots.data.slots.times[0];
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date, time },
    });
    assert.equal(booked.response.status, 200);

    const afterBook = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    const bookedRow = afterBook.data.customers.find((row) => row.id === dueSoon.id);
    assert.equal(bookedRow.status, "booked");
    assert.equal(bookedRow.followUpStopped, true);
    assert.equal(bookedRow.customerFollowUp, "stopped");
    assert.equal(bookedRow.lastDueTemplate, "service_due_7_day");
    assert.equal(bookedRow.bookingConfirmation.sent, false);
    assert.equal(bookedRow.bookingConfirmation.templateName, "booking_confirmed_jaipur");
    assert.equal(bookedRow.twoHourReminder.sent, false);
    assert.equal(bookedRow.twoHourReminder.scheduledAt, twoHourReminderAt(date, time).toISOString());
    assert.equal(bookedRow.booking.arrival, "waiting");
    assert.equal(afterBook.data.stats.booked, 1);
    assert.equal(afterBook.data.stats.confirmed, 0);
    assert.equal(afterBook.data.stats.followUpStopped, 1);
    assert.equal(afterBook.data.stats.confirmationsSent, 0);
    assert.equal(afterBook.data.stats.twoHourScheduled, 1);
    assert.equal(afterBook.data.bookings.length, 1);
    assert.ok(afterBook.data.reminderSends.some((item) => item.templateName === "service_due_7_day"));
    assert.equal(afterBook.data.reminderSends.some((item) => item.templateName === "booking_confirmed_jaipur"), false);
    assert.equal(afterBook.data.reminderSends.some((item) => item.templateName === "service_booking_confirmed"), false);

    const staffDashboard = await json(base, "/api/dashboard", { token: staffToken });
    assert.equal(staffDashboard.response.status, 403);

    await json(base, "/api/dev/run-followups", {
      method: "POST",
      token: adminToken,
      body: { now: bookedRow.twoHourReminder.scheduledAt },
    });
    const afterTwoHour = await json(base, "/api/dashboard?filter=booked", { token: adminToken });
    const twoHourRow = afterTwoHour.data.bookings.find((row) => row.id === dueSoon.id);
    assert.equal(twoHourRow.twoHourReminder.sent, true);
    assert.equal(afterTwoHour.data.stats.twoHourSent, 1);
    assert.ok(afterTwoHour.data.reminderSends.some((item) => item.templateName === "service_booking_2_hour"));

    const bookedSlot = new DatabaseSync(join(dbDir, "test.sqlite"));
    const contactToken = bookedSlot.prepare("SELECT contact_token FROM bookings WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(dueSoon.id).contact_token;
    bookedSlot.close();
    const called = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(called.response.status, 200);
    const confirmed = await json(base, `/api/customers/${dueSoon.id}/confirm-booking`, {
      method: "POST",
      token: staffToken,
    });
    assert.equal(confirmed.response.status, 200);
    assert.equal(confirmed.data.templateName, "booking_confirmed_jaipur");
    const afterConfirmDash = await json(base, "/api/dashboard?filter=booked", { token: adminToken });
    assert.equal(afterConfirmDash.data.stats.confirmationsSent, 1);
    assert.ok(afterConfirmDash.data.reminderSends.some((item) => item.templateName === "booking_confirmed_jaipur"));
    const arrived = await json(base, `/api/customers/${dueSoon.id}/arrival`, {
      method: "POST",
      token: staffToken,
      body: { arrival: "arrived" },
    });
    assert.equal(arrived.response.status, 200);

    const afterArrive = await json(base, "/api/dashboard?filter=confirmed", { token: adminToken });
    const confirmedRow = afterArrive.data.customers.find((row) => row.id === dueSoon.id);
    assert.equal(confirmedRow.status, "confirmed");
    assert.equal(confirmedRow.booking.arrival, "arrived");
    assert.equal(afterArrive.data.stats.confirmed, 1);
    assert.equal(afterArrive.data.stats.arrived, 1);
    assert.equal(afterArrive.data.bookings[0].booking.arrival, "arrived");
    assert.ok(Array.isArray(afterArrive.data.staffAlertSends));
    assert.ok(Array.isArray(afterArrive.data.teamNumbers));
  } finally {
    child.kill("SIGTERM");
  }
});

function tokenFromUrl(url, prefix) {
  const match = String(url || "").match(new RegExp(`${prefix}/([a-f0-9]+)`));
  return match ? match[1] : "";
}

test("admin dashboard shows contact, staff alerts, team numbers, and follow-up restart", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "dashboard-staff-"));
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
      JWT_SECRET: "dashboard-staff-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      FOLLOWUP_TICK_MS: "600000",
      STAFF_ALERT_INTERVAL_MS: "600000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);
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

    const today = todayIso();
    const csv = csvFor([
      `MATDASHNS,MH12DANOSHOW,No Show,9876500211,Nexon,2028-01-01,2026-01-01,${addDaysIso(today, 7)}`,
    ]);
    const imported = await fetch(`${base}/api/import/csv`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "text/csv",
      },
      body: csv,
    });
    assert.equal(imported.status, 200);

    const saved = await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Desk lead", mobile: "9000000211" },
    });
    assert.equal(saved.response.status, 200);

    const before = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    const customer = before.data.customers.find((row) => row.chassis === "MATDASHNS");
    assert.ok(customer);
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date: slots.data.slots.days[0], time: slots.data.slots.times[0] },
    });
    assert.equal(booked.response.status, 200);

    const afterBook = await json(base, "/api/dashboard?filter=booked", { token: adminToken });
    assert.equal(afterBook.data.teamNumbers.length, 1);
    assert.equal(afterBook.data.teamNumbers[0].name, "Desk lead");
    assert.equal(afterBook.data.teamNumbers[0].mobile, "9000000211");
    assert.equal(afterBook.data.stats.teamNumbers, 1);
    assert.equal(afterBook.data.staffAlertSends.length, 1);
    assert.equal(afterBook.data.staffAlertSends[0].templateName, "service_booking_confirmed");
    assert.equal(afterBook.data.staffAlertSends[0].kind, "booking");
    assert.equal(afterBook.data.staffAlertSends[0].staffUrl, undefined);
    assert.equal(afterBook.data.bookings[0].booking.contactStatus, "");
    assert.equal(afterBook.data.stats.staffAlertsSent, 1);

    const db = new DatabaseSync(dbPath);
    const alert = db.prepare("SELECT staff_url FROM staff_alert_log WHERE kind = 'booking' ORDER BY id DESC LIMIT 1").get();
    db.close();
    const contactToken = tokenFromUrl(alert.staff_url, "/staff/contact");
    const contacted = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(contacted.response.status, 200);

    const afterContact = await json(base, "/api/dashboard?filter=booked", { token: adminToken });
    assert.equal(afterContact.data.bookings[0].booking.contactStatus, "contacted");
    assert.equal(afterContact.data.stats.contacted, 1);

    const staffDashboard = await json(base, "/api/dashboard", { token: staffToken });
    assert.equal(staffDashboard.response.status, 403);

    const noShow = await json(base, `/api/customers/${customer.id}/arrival`, {
      method: "POST",
      token: staffToken,
      body: { arrival: "not_arrived" },
    });
    assert.equal(noShow.response.status, 200);

    const afterNoShow = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    const noShowRow = afterNoShow.data.customers.find((row) => row.id === customer.id);
    assert.equal(noShowRow.booking, null);
    assert.equal(noShowRow.noShow.arrival, "not_arrived");
    assert.equal(noShowRow.followUpStopped, false);
    assert.equal(noShowRow.followUpRestarted, true);
    assert.equal(noShowRow.customerFollowUp, "restarted");
    assert.equal(noShowRow.twoHourReminder.cancelled, true);
    assert.equal(afterNoShow.data.stats.followUpRestarted, 1);
    assert.equal(afterNoShow.data.stats.noShows, 1);
    assert.equal(afterNoShow.data.stats.followUpStopped, 0);
    const followRow = afterNoShow.data.bookings.find((row) => row.id === customer.id);
    assert.equal(followRow.noShow.contactStatus, "contacted");
    assert.equal(followRow.twoHourReminder.cancelled, true);
  } finally {
    child.kill("SIGTERM");
  }
});
