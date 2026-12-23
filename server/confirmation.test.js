import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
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

async function startDesk() {
  const dbDir = mkdtempSync(join(tmpdir(), "confirmation-test-"));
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
      JWT_SECRET: "confirmation-test-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      FOLLOWUP_TICK_MS: "600000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForHealth(base);
  return { child, base, dbPath };
}

function bookingRow(dbPath, customerId) {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare("SELECT * FROM bookings WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(customerId);
  } finally {
    db.close();
  }
}

test("staff send one booking_confirmed_jaipur after Contacted, and CRM Confirm booking does not send a second copy", async () => {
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
      body: { userId: "crm-staff", password: "staff-pass", role: "user" },
    });
    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffToken = staffLogin.data.token;

    await json(base, "/api/team-numbers", {
      method: "POST",
      token: adminToken,
      body: { name: "Desk lead", mobile: "9000000311" },
    });

    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customer = dashboard.data.customers.find((row) => row.mobile);
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const date = slots.data.slots.days[0];
    const time = slots.data.slots.times[0];
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date, time },
    });
    assert.equal(booked.response.status, 200);
    assert.equal(booked.data.confirmation.sent, false);
    assert.equal(booked.data.confirmation.templateName, "booking_confirmed_jaipur");
    assert.equal(booked.data.followUpReminderAt, twoHourReminderAt(date, time).toISOString());

    const afterBook = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(afterBook.data.messages.some((message) => message.templateName === "booking_confirmed_jaipur"), false);
    assert.equal(afterBook.data.messages.some((message) => message.templateName === "service_booking_confirmed"), false);
    assert.equal(afterBook.data.customer.booking.followUpReminderAt, booked.data.followUpReminderAt);
    assert.equal(afterBook.data.customer.booking.contactStatus, "");
    const chatsBefore = await json(base, "/api/chats?view=all", { token: staffToken });
    const chatBefore = chatsBefore.data.chats.find((row) => row.id === customer.id);
    assert.equal(chatBefore.booking.contactStatus, "");
    assert.equal(chatBefore.booking.status, "booked");
    const booking = bookingRow(dbPath, customer.id);
    assert.ok(booking.contact_token);
    const contactToken = booking.contact_token;

    const blankPage = await json(base, `/api/staff/contact/${contactToken}`);
    assert.equal(blankPage.data.confirmation.canSend, false);
    assert.equal(blankPage.data.confirmation.canConfirm, false);
    const blankSend = await json(base, `/api/staff/contact/${contactToken}/confirmation`, { method: "POST" });
    assert.equal(blankSend.response.status, 409);
    const blankConfirm = await json(base, `/api/staff/contact/${contactToken}/confirm`, { method: "POST" });
    assert.equal(blankConfirm.response.status, 409);
    assert.equal(blankConfirm.data.page.booking.status, "booked");

    const notContacted = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "not_contacted" },
    });
    assert.equal(notContacted.response.status, 200);
    assert.equal(notContacted.data.confirmation.canSend, false);
    assert.equal(notContacted.data.confirmation.canConfirm, false);
    assert.equal(notContacted.data.callback.open, true);
    const notContactedSend = await json(base, `/api/staff/contact/${contactToken}/confirmation`, { method: "POST" });
    assert.equal(notContactedSend.response.status, 409);
    const afterNotContacted = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(afterNotContacted.data.messages.some((message) => message.templateName === "booking_confirmed_jaipur"), false);
    assert.equal(afterNotContacted.data.customer.booking.callbackOpen, true);

    const contacted = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(contacted.response.status, 200);
    assert.equal(contacted.data.booking.status, "booked");
    assert.equal(contacted.data.confirmation.canConfirm, true);
    assert.equal(contacted.data.confirmation.canSend, false);
    const creConfirm = await json(base, `/api/staff/contact/${contactToken}/confirm`, { method: "POST" });
    assert.equal(creConfirm.response.status, 200);
    assert.equal(creConfirm.data.booking.status, "confirmed");
    assert.equal(creConfirm.data.confirmation.canSend, true);
    assert.equal(creConfirm.data.confirmation.canConfirm, false);
    const afterCreConfirm = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(afterCreConfirm.data.customer.booking.status, "confirmed");
    assert.equal(afterCreConfirm.data.messages.some((message) => message.templateName === "booking_confirmed_jaipur"), false);
    const afterCall = await json(base, `/api/customers/${customer.id}`, { token: staffToken });
    assert.equal(afterCall.data.customer.booking.contactStatus, "contacted");
    assert.ok(afterCall.data.customer.booking.contactedAt);
    assert.equal(afterCall.data.customer.booking.status, "confirmed");
    const chatsCalled = await json(base, "/api/chats?view=all", { token: staffToken });
    const chatCalled = chatsCalled.data.chats.find((row) => row.id === customer.id);
    assert.equal(chatCalled.booking.contactStatus, "contacted");
    assert.ok(chatCalled.booking.contactedAt);

    const sent = await json(base, `/api/staff/contact/${contactToken}/confirmation`, { method: "POST" });
    assert.equal(sent.response.status, 200);
    assert.equal(sent.data.confirmation.sent, true);
    assert.equal(sent.data.confirmation.canSend, false);
    assert.equal(sent.data.booking.status, "confirmed");

    const afterSend = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    const confirmations = afterSend.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur");
    assert.equal(confirmations.length, 1);
    assert.equal(confirmations[0].status, "recorded");
    assert.match(confirmations[0].body, /service is booked for/);
    assert.match(confirmations[0].body, /Akar Tata, Jaipur, Rajasthan$/);
    assert.equal(confirmations[0].body.includes("Pune"), false);
    assert.equal(afterSend.data.messages.some((message) => message.templateName === "booking_confirmed"), false);
    assert.match(confirmations[0].body, new RegExp(date));
    assert.match(confirmations[0].body, new RegExp(time));

    const secondSend = await json(base, `/api/staff/contact/${contactToken}/confirmation`, { method: "POST" });
    assert.equal(secondSend.response.status, 200);
    assert.equal(secondSend.data.confirmation.sent, true);
    const afterSecond = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(afterSecond.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);

    const afterStaffConfirm = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(afterStaffConfirm.data.customer.booking.status, "confirmed");
    assert.equal(afterStaffConfirm.data.customer.bookingConfirmation.sent, true);
    const chatsConfirmed = await json(base, "/api/chats?view=all", { token: staffToken });
    const chatConfirmed = chatsConfirmed.data.chats.find((row) => row.id === customer.id);
    assert.equal(chatConfirmed.booking.status, "confirmed");
    const confirmed = await json(base, `/api/customers/${customer.id}/confirm-booking`, {
      method: "POST",
      token: staffToken,
    });
    assert.equal(confirmed.response.status, 409);
    const afterConfirm = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(afterConfirm.data.customer.booking.status, "confirmed");
    assert.equal(afterConfirm.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);
    assert.equal(afterConfirm.data.messages.some((message) => /is confirmed for/.test(message.body)), false);

    await json(base, "/api/dev/run-followups", {
      method: "POST",
      token: adminToken,
      body: { now: booked.data.followUpReminderAt },
    });
    const afterReminder = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.ok(afterReminder.data.messages.some((message) => message.templateName === "service_booking_2_hour"));

    const csv = csvFor([
      `MATCONF2,MH12CF0002,Second Customer,9876500312,Punch,2028-01-01,2026-01-01,2027-01-01`,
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
    const afterImport = await json(base, "/api/dashboard", { token: adminToken });
    const second = afterImport.data.customers.find((row) => row.chassis === "MATCONF2");
    const secondPreview = await json(base, `/api/customers/${second.id}/preview`, { token: adminToken });
    const secondSlots = await json(base, `/api/book/${secondPreview.data.token}`);
    const secondBooked = await json(base, `/api/book/${secondPreview.data.token}`, {
      method: "POST",
      body: { date: secondSlots.data.slots.days[0], time: secondSlots.data.slots.times[1] || secondSlots.data.slots.times[0] },
    });
    assert.equal(secondBooked.response.status, 200);
    const secondBookingBefore = bookingRow(dbPath, second.id);
    await json(base, `/api/staff/contact/${secondBookingBefore.contact_token}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    const deskConfirm = await json(base, `/api/customers/${second.id}/confirm-booking`, {
      method: "POST",
      token: staffToken,
    });
    assert.equal(deskConfirm.response.status, 200);
    assert.equal(deskConfirm.data.alreadySent, false);
    assert.equal(deskConfirm.data.templateName, "booking_confirmed_jaipur");
    const secondThread = await json(base, `/api/threads/${second.id}`, { token: staffToken });
    assert.equal(secondThread.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);

    const secondBooking = bookingRow(dbPath, second.id);
    const lateSend = await json(base, `/api/staff/contact/${secondBooking.contact_token}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(lateSend.data.confirmation.sent, true);
    assert.equal(lateSend.data.confirmation.canSend, false);
    const lateTap = await json(base, `/api/staff/contact/${secondBooking.contact_token}/confirmation`, { method: "POST" });
    assert.equal(lateTap.response.status, 200);
    const secondAfterLate = await json(base, `/api/threads/${second.id}`, { token: staffToken });
    assert.equal(secondAfterLate.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);
  } finally {
    child.kill("SIGTERM");
  }
});

test("a failed confirmation send stays retryable", async () => {
  const { child, base, dbPath } = await startDesk();
  try {
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = login.data.token;
    const csv = csvFor([`MATNOMOB,,No Mobile Customer,,Nexon,2028-01-01,2026-01-01,2027-01-01`]);
    const imported = await fetch(`${base}/api/import/csv`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "text/csv",
      },
      body: csv,
    });
    assert.equal(imported.status, 200);
    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    const customer = dashboard.data.customers.find((row) => row.chassis === "MATNOMOB");
    assert.ok(customer);
    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date: slots.data.slots.days[0], time: slots.data.slots.times[0] },
    });
    assert.equal(booked.response.status, 200);
    const booking = bookingRow(dbPath, customer.id);
    await json(base, `/api/staff/contact/${booking.contact_token}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    const creConfirm = await json(base, `/api/staff/contact/${booking.contact_token}/confirm`, { method: "POST" });
    assert.equal(creConfirm.response.status, 200);
    const failed = await json(base, `/api/staff/contact/${booking.contact_token}/confirmation`, { method: "POST" });
    assert.equal(failed.response.status, 502);
    assert.equal(failed.data.page.confirmation.sent, false);
    assert.equal(failed.data.page.confirmation.canSend, true);
    assert.equal(failed.data.page.booking.status, "confirmed");
    const retryPage = await json(base, `/api/staff/contact/${booking.contact_token}`);
    assert.equal(retryPage.data.confirmation.canSend, true);
  } finally {
    child.kill("SIGTERM");
  }
});
