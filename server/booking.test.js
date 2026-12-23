import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

test("staff confirm a booking, record a local confirmation, and mark arrival", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "booking-test-"));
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
      JWT_SECRET: "booking-test-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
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

    const created = await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    assert.equal(created.response.status, 200);

    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    assert.equal(staffLogin.response.status, 200);
    const staffToken = staffLogin.data.token;

    const dashboard = await json(base, "/api/dashboard", { token: adminToken });
    assert.equal(dashboard.response.status, 200);
    assert.equal(dashboard.data.connections.whatsapp.mode, "local");
    const customer = dashboard.data.customers.find((row) => row.mobile);
    assert.ok(customer, "sample customer with a mobile is required");

    const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
    assert.equal(preview.response.status, 200);
    const bookingToken = preview.data.token;

    const slots = await json(base, `/api/book/${bookingToken}`);
    assert.equal(slots.response.status, 200);
    const date = slots.data.slots.days[0];
    const time = slots.data.slots.times[0];

    const booked = await json(base, `/api/book/${bookingToken}`, {
      method: "POST",
      body: { date, time },
    });
    assert.equal(booked.response.status, 200);
    assert.equal(booked.data.status, "booked");

    const afterBook = await json(base, "/api/dashboard?filter=booked", { token: adminToken });
    const bookedRow = afterBook.data.customers.find((row) => row.id === customer.id);
    assert.ok(bookedRow);
    assert.equal(bookedRow.status, "booked");
    assert.equal(bookedRow.booking.status, "booked");
    assert.equal(bookedRow.booking.arrival, "waiting");
    assert.equal(afterBook.data.stats.booked, 1);
    assert.equal(afterBook.data.stats.confirmed, 0);
    assert.equal(afterBook.data.stats.waiting, 1);

    const crmBook = await json(base, "/api/crm", { token: staffToken });
    assert.equal(crmBook.response.status, 200);
    assert.equal(crmBook.data.stats.booked, 1);
    assert.equal(crmBook.data.bookings[0].id, customer.id);

    const thread = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(thread.response.status, 200);
    assert.ok(thread.data.messages.some((message) => /Please book/.test(message.body)));
    assert.equal(
      thread.data.messages.some((message) => message.templateName === "booking_confirmed_jaipur"),
      false,
      "customer confirmation should wait until staff reconfirm"
    );
    assert.equal(
      thread.data.messages.some((message) => message.templateName === "service_booking_confirmed"),
      false
    );
    assert.equal(thread.data.customer.booking.status, "booked");
    assert.ok(thread.data.customer.booking.followUpReminderAt);

    const beforeCall = await json(base, `/api/customers/${customer.id}/confirm-booking`, {
      method: "POST",
      token: staffToken,
    });
    assert.equal(beforeCall.response.status, 200);
    assert.equal(beforeCall.data.booking.status, "confirmed");
    const afterCrmConfirm = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    assert.equal(afterCrmConfirm.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);

    const db = new DatabaseSync(dbPath);
    const contactToken = db.prepare("SELECT contact_token FROM bookings WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(customer.id).contact_token;
    db.close();
    const called = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(called.response.status, 200);
    assert.equal(called.data.booking.contactStatus, "contacted");

    const confirmed = await json(base, `/api/customers/${customer.id}/confirm-booking`, {
      method: "POST",
      token: staffToken,
    });
    assert.equal(confirmed.response.status, 409);

    const afterConfirm = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
    const confirmation = afterConfirm.data.messages.find((message) => message.templateName === "booking_confirmed_jaipur");
    assert.ok(confirmation, "CRM Confirm booking should send booking_confirmed_jaipur when it was not sent yet");
    assert.equal(confirmation.direction, "out");
    assert.equal(confirmation.status, "recorded");
    assert.match(confirmation.body, /service is booked for/);
    assert.match(confirmation.body, /Akar Tata, Jaipur, Rajasthan$/);
    assert.equal(confirmation.body.includes("Pune"), false);
    assert.equal(afterConfirm.data.messages.some((message) => message.templateName === "booking_confirmed"), false);
    assert.equal(afterConfirm.data.messages.some((message) => /is confirmed for/.test(message.body)), false);
    assert.equal(afterConfirm.data.customer.booking.status, "confirmed");
    assert.equal(afterConfirm.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);
    assert.equal(beforeCall.data.templateName, "booking_confirmed_jaipur");
    assert.equal(beforeCall.data.alreadySent, false);

    const arrived = await json(base, `/api/customers/${customer.id}/arrival`, {
      method: "POST",
      token: staffToken,
      body: { arrival: "arrived" },
    });
    assert.equal(arrived.response.status, 200);
    assert.equal(arrived.data.booking.arrival, "arrived");

    const afterArrive = await json(base, "/api/dashboard?filter=confirmed", { token: adminToken });
    const confirmedRow = afterArrive.data.customers.find((row) => row.id === customer.id);
    assert.ok(confirmedRow);
    assert.equal(confirmedRow.status, "confirmed");
    assert.equal(confirmedRow.booking.arrival, "arrived");
    assert.equal(afterArrive.data.stats.booked, 1);
    assert.equal(afterArrive.data.stats.confirmed, 1);
    assert.equal(afterArrive.data.stats.arrived, 1);

    const crmArrive = await json(base, "/api/crm", { token: staffToken });
    assert.equal(crmArrive.data.stats.confirmed, 1);
    assert.equal(crmArrive.data.stats.arrived, 1);

    const notArrived = await json(base, `/api/customers/${customer.id}/arrival`, {
      method: "POST",
      token: staffToken,
      body: { arrival: "not_arrived" },
    });
    assert.equal(notArrived.response.status, 200);
    assert.equal(notArrived.data.booking.arrival, "not_arrived");
    assert.equal(notArrived.data.booking.closed, true);
    assert.equal(notArrived.data.customer.booking, null);
    assert.equal(notArrived.data.customer.noShow.arrival, "not_arrived");

    const rebookSlots = await json(base, `/api/book/${bookingToken}`);
    assert.equal(rebookSlots.response.status, 200);
    assert.equal(rebookSlots.data.booking, null);
    const rebooked = await json(base, `/api/book/${bookingToken}`, {
      method: "POST",
      body: { date: rebookSlots.data.slots.days[1] || date, time },
    });
    assert.equal(rebooked.response.status, 200);
    assert.equal(rebooked.data.status, "booked");
  } finally {
    child.kill("SIGTERM");
  }
});
